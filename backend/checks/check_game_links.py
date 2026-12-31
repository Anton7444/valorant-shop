"""Offline integration checks for Google game linking, shared selection and CN data."""

import asyncio
import json
import os
import tempfile
import time
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from cryptography.fernet import Fernet
from fastapi import FastAPI

os.environ.update(ACCOUNT_DB=":memory:", ACCOUNT_KEY=Fernet.generate_key().decode())

from app.accounts import AccountStore, accounts
from app.config import settings
from app.models.auth import SessionData
from app.models.profile import IdentityResponse
from app.routers import account, auth, profile, store
from app.services import account_session, cn_qr, cn_store, google_auth
from app.services import profile as profile_service
from app.session_store import store as sessions


def riot(player):
    return {
        "puuid": player,
        "shard": "ap",
        "region": "ap",
        "cookies": {"ssid": "fixture"},
        "expires_at": time.time() + 3600,
        "access_token": "fixture",
        "entitlements": "fixture",
    }


def migration():
    with (
        tempfile.TemporaryDirectory() as folder,
        patch.object(settings, "ACCOUNT_DB", str(Path(folder) / "accounts.db")),
    ):
        original = AccountStore()
        original.upsert("owner", "owner@example.invalid", "")
        original.upsert("expired", "expired@example.invalid", "")
        blob = original._f.encrypt(json.dumps(riot("legacy")).encode())
        with original._db as db:
            db.execute(
                "UPDATE accounts SET riot_state='linked',riot_puuid='legacy',riot=?,seen=? "
                "WHERE sub='owner'",
                (blob, '{"store":"old"}'),
            )
            db.execute(
                "UPDATE accounts SET riot_state='expired',riot_puuid='old' WHERE sub='expired'"
            )
        original._db.close()
        for _ in range(2):
            restored = AccountStore()
            a = restored.get("owner")
            assert a["seen"]["store"] == "old" and len(a["links"]) == 1
            assert restored.get_login("owner", a["active_id"])[0]["puuid"] == "legacy"
            assert restored.get("expired")["riot_state"] == "expired"
            assert restored._db.execute("SELECT COUNT(riot) FROM accounts").fetchone()[0] == 0
            restored._db.close()


async def run():
    app = FastAPI()
    for module, prefix in [
        (auth, "/auth"),
        (account, ""),
        (store, "/store"),
        (profile, "/profile"),
    ]:
        app.include_router(module.router, prefix=prefix)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:

        async def device(sub):
            claims = {"sub": sub, "email": f"{sub}@example.invalid"}
            with patch.object(google_auth, "verify", return_value=claims):
                response = await client.post("/auth/google", json={"access_token": "fixture"})
            return {"Authorization": "Bearer " + response.json()["session_token"]}

        first, second, other = [await device(s) for s in ("a", "a", "b")]

        async def read(headers):
            info = (await client.get("/auth/session", headers=headers)).json()["account"]
            assert not any(k in json.dumps(info) for k in ("fixture", "cookies", "access_token"))
            return info

        async def change(action, target, headers=first):
            return await client.post(
                "/account/links/" + action, headers=headers, json={"link_id": target}
            )

        assert (
            await client.post("/account/links", json={"session_token": "fixture"})
        ).status_code == 401
        with patch.object(account_session, "link", side_effect=[riot("r1"), riot("r2")]):
            for player in ("r1", "r2"):
                response = await client.post(
                    "/account/riot",
                    headers=first,
                    json={"cookies": "ssid=fixture", "label": player},
                )
                assert response.json()["status"] == "success"
        r2, r1 = (await read(second))["links"]
        assert r2["label"] == "r2" and r1["label"] == "r1"
        assert len(accounts.renewable_links()) == 2
        assert (await change("select", r1["id"], other)).status_code == 409
        assert (await change("unlink", r1["id"], other)).status_code == 404
        assert (await change("select", r1["id"], second)).is_success
        assert (await read(first))["active_id"] == r1["id"]
        await client.put("/account/seen", json={"store": "one"}, headers=first)
        stale = accounts.get_login("a", r1["id"])

        async def scan(player, provider):
            result = {
                "status": "success",
                "puuid": "cn:" + player,
                "nickname": player,
                "access_token": "fixture",
                "cookies": {"ct": "fixture", "userId": player, "acctype": provider},
            }
            with patch.object(cn_qr, "poll_qr_login", return_value=result):
                login = await client.get("/auth/cn/qr/poll", params={"qr_id": "fixture"})
            return {"session_token": login.json()["session_token"]}

        for player, method in (("cn1", "qc"), ("cn2", "wx"), ("cn2", "wx")):
            body = await scan(player, method)
            assert (await client.post("/account/links", headers=second, json=body)).json()[
                "status"
            ] == "success"
        assert (await client.post("/account/links", headers=other, json=body)).json()[
            "status"
        ] == "error"
        assert not (await read(other))["links"]
        info = await read(first)
        assert len(info["links"]) == 4 and info["riot"]["puuid"] == "cn:cn2"
        assert not info["seen"] and not accounts.linked_subs()
        assert len(accounts.renewable_links()) == 4  # both Riot cookie links and both Tencent links
        assert all(l["expires_at"] is None for l in info["links"] if l["provider"] == "tencent")
        cn2, cn1 = info["links"][:2]
        assert cn2["provider"] == "tencent"
        old = {**first, "X-Game-Link": r1["id"]}
        assert (await client.get("/store/daily", headers=old)).status_code == 409
        await client.put("/account/seen", headers=old, json={"store": "wrong"})
        assert not (await read(second))["seen"]
        assert all(
            b"fixture" not in r[0] for r in accounts._db.execute("SELECT payload FROM game_links")
        )
        sections = [
            {"key": "dailystore", "remaining_seconds": 600, "list": [{"goods_name": "Test"}]},
            {"key": "accessory", "list": [{"goods_name": "Card", "type": "card", "kc_price": 50}]},
            {"key": "nightmarket", "list": [{"goods_name": "Sale", "discount_price": 80}]},
        ]
        updated = {"userId": "cn2", "ct": "refreshed"}
        with (
            patch.object(cn_store, "fetch_store_sections", return_value=(sections, updated)),
            patch.object(cn_store, "_ensure_zh_cn_index", return_value={}),
        ):
            daily = (await client.get("/store/daily?preview=true", headers=first)).json()
            assert not daily["preview"] and daily["seconds_remaining"] == 600
            assert daily["link_id"] == cn2["id"] and daily["offers"][0]["name"] == "Test"
            assert (await client.get("/store/accessories", headers=first)).json()["offers"][0][
                "cost"
            ] == 50
            assert (await client.get("/store/nightmarket", headers=first)).json()["offers"][0][
                "discounted_cost"
            ] == 80
        assert (await account_session.session_for("a")).cn_cookies == updated
        assert sessions.get_valid(first["Authorization"][7:]) is None
        assert accounts.get_login("a", cn1["id"])[0]["cn_cookies"]["ct"] == "fixture"

        role = {"scene": "test", "game_role_id": "role", "tier_text": "Gold", "role_level": 22}
        matches = {"result": 0, "data": {"battle_list": [{"kda": "14/7/1", "game_result": "win"}]}}
        skins = [{"name": "Demo", "gun_name": "Classic", "lock_status": "0"}, {"name": "Locked", "lock_status": "1"}]
        broken = []

        async def answer(client, path, body=None, params=None):
            posts.append((path, body))
            if path.endswith("/record/list"):
                return matches
            if path.endswith("/asset/skin"):
                return {"result": 1} if broken else {"result": 0, "data": {"skin_list": skins}}
            return {"result": 0, "data": []}

        posts: list = []
        with (
            patch.object(cn_store, "_fetch_main_role", return_value=role),
            patch.object(cn_store, "_api_post", side_effect=answer),
            patch.object(cn_store, "_ensure_zh_cn_index", return_value={}),
        ):
            user = (await client.get("/profile", headers=second)).json()
            assert user["rank"] == "Gold" and user["matches"][0]["kills"] == 14
            await client.get("/profile/matches?start=40", headers=second)
            assert posts[-1][1]["page_no"] == 3
            items = (await client.get("/store/inventory", headers=first)).json()
            assert [s["name"] for s in items["skins"]] == ["Demo"] and items["weapons"] == ["Classic"]
            broken.append(True)
            cn_store.clear_caches()  # otherwise the list just read is served again
            assert (await client.get("/store/inventory", headers=first)).status_code == 502

        assert (await change("unlink", cn2["id"])).is_success
        assert (await read(second))["active_id"] == cn1["id"]
        assert (await change("select", r1["id"])).is_success
        assert (await read(second))["seen"] == {"store": "one"}
        with patch.object(
            profile_service,
            "get_identity",
            new=AsyncMock(
                return_value=IdentityResponse(
                    game_name="PlayerOne",
                    tag_line="0001",
                    card_icon="https://media.valorant-api.com/playercards/test/smallart.png",
                )
            ),
        ):
            ident = (await client.get("/profile/identity", headers=first)).json()
            assert ident["card_icon"] == "https://media.valorant-api.com/playercards/test/smallart.png"
        assert next(l for l in (await read(second))["links"] if l["id"] == r1["id"])["picture"] == (
            "https://media.valorant-api.com/playercards/test/smallart.png"
        )
        with (
            patch.object(
                account_session.riot_refresh,
                "reauth",
                new=AsyncMock(return_value=("new", "", 3600, {"ssid": "rotated"})),
            ),
            patch.object(account_session.riot_auth, "get_entitlements", return_value="fixture"),
        ):
            await account_session.session_for("a", r2["id"], force=True)
        assert (await read(second))["active_id"] == r1["id"]
        assert (await change("unlink", r1["id"])).is_success
        assert not accounts.update_login("a", stale[1], stale[0])
        assert accounts.get_login("a", r1["id"]) is None
        short = sessions.create(SessionData("fixture", "fixture", "short", "ap", "ap"))
        before = await read(second)
        denied = await client.post(
            "/account/links", headers=first, json={"session_token": short, "label": "Other#1234"}
        )
        assert denied.status_code == 400
        assert sessions.get_valid(short).puuid == "short"
        for endpoint in ("/account/links", "/account/riot"):
            response = await client.post(endpoint, headers=first, json={"label": "Other#1234"})
            assert response.status_code == 422
        assert (await read(second)) == before
        assert (await change("select", cn1["id"])).is_success
        # A Tencent link renews itself and only expires once renewing has failed for 30 days.
        later = time.time() + 31 * 86400
        with patch("time.time", return_value=later), patch.object(cn_store, "renew_cookies", return_value=None):
            assert (await client.get("/store/daily", headers=first)).status_code == 409
            assert (await read(second))["riot"]["state"] == "expired"
        await client.post("/account/delete", headers=first)
        assert not (await client.get("/auth/session", headers=second)).json()["valid"]
        assert not accounts._db.execute("SELECT 1 FROM game_links WHERE sub='a'").fetchone()


if __name__ == "__main__":
    migration()
    asyncio.run(run())
    print(
        "PASS migration, Google sync, ownership, rotations, QR links, CN data, expiry and cleanup"
    )
