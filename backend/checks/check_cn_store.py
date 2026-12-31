"""Offline CN (掌上无畏契约) daily store regression checks.

Run from backend with: python checks/check_cn_store.py
"""

import asyncio
import json
import os
import sys
from pathlib import Path
from unittest.mock import patch

import httpx
from cryptography.fernet import Fernet
from fastapi import FastAPI

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.update(ACCOUNT_DB=":memory:", ACCOUNT_KEY=Fernet.generate_key().decode())

from app.routers import auth as auth_router
from app.routers import profile as profile_router
from app.routers import store as store_router
from app.services import cn_store
from app.session_store import store


def _fake_cn_transport(calls: list[tuple[str, dict, dict]], *, expire_first_store: bool = False):
    state = {"store_calls": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8")) if request.content else {}
        headers = dict(request.headers)
        calls.append((request.url.path, body, headers))

        if request.url.path == "/go/auth/refresh_client_ticket":
            return httpx.Response(
                200,
                json={
                    "result": 0,
                    "data": {
                        "ct_info": {
                            "ct": "new_ct_value",
                            "wt": "new_wt_tid",
                            "refresh_wt_span": 3600,
                        }
                    },
                },
            )
        if request.url.path == "/go/auth/get_client_tmp_ticket":
            return httpx.Response(200, json={"result": 0, "data": {"ctt": "tmp"}})
        if request.url.path == "/go/auth/refresh_third_token":
            return httpx.Response(200, json={"result": 0, "data": {"access_token": "new_at"}})
        if request.url.path == "/go/account/get_main_role_raw":
            return httpx.Response(
                200,
                json={
                    "result": 0,
                    "data": {
                        "list": [
                            {
                                "gameId": "codev",
                                "role_name": "Mobile",
                                "role_level": 131,
                                "tier_text": "Mobile IV",
                                "game_role_id": "phone",
                                "scene": "phone-scene",
                            },
                            {
                                "gameId": "agame",
                                "tier_text": "PC II",
                                "role_name": "测试玩家#1234",
                                "role_level": 88,
                                "game_role_id": "role-1",
                                "scene": "scene-1",
                            }
                        ]
                    },
                },
            )
        if request.url.path.startswith("/go/agame/asset/"):
            assert body == {"scene": "scene-1"}
            assert request.url.params["game_zone"] == "agame"
            if request.url.path.endswith("/skin"):
                return httpx.Response(200, json={"result": 0, "data": {"skin_list": [
                    {"id": "pc-item", "name": "Demo", "icon": "https://example.org/demo.png", "lock_status": "0"},
                    {"id": "pc-item", "name": "Demo", "lock_status": "0"},
                    {"id": "locked", "name": "Locked", "lock_status": "1"}, {},
                ]}})
            return httpx.Response(200, json={"result": 0, "data": []})
        if request.url.path == "/go/agame/career/record/list":
            assert body["game_role_id"] == "role-1" and body["scene"] == "scene-1"
            return httpx.Response(
                200,
                json={
                    "result": 0,
                    "data": {
                        "battle_list": [
                            {
                                "battle_id": "m-1",
                                "match_id": "match-1",
                                "hero_name": "贤者",
                                "image_url": "https://example.org/agent.png",
                                "score": "4900",
                                "map_name": "亚海悬城",
                                "game_mode": "竞技模式",
                                "kda": "18/12/5",
                                "score_avg": 245,
                                "game_result": "win",
                            }
                        ],
                        "next_baton": "",
                    },
                },
            )
        if request.url.path == "/go/agame/career/record/scoreboard":
            assert body["battle_id"] == "m-1" and body["match_id"] == "match-1"
            assert body["scene"] == "scene-1" and request.url.params["game_zone"] == "agame"
            return httpx.Response(200, json={"result": 0, "data": {"scoreboard": [
                {
                    "user_name": "Demo", "role_id": "role-1", "scene": "private",
                    "used_agent": {"name": "贤者"}, "team": "Blue", "score_avg": "245",
                    "kda": "18/12/5", "head_shots_rate": "27.14%", "first_kill_count": 0,
                    "total_head_shots": "19", "total_body_shots": 46, "total_leg_shots": 5,
                },
                {"user_name": "Other", "team": "Red", "kill": 3, "death": 4, "assist": 0},
            ]}})
        if request.url.path == "/go/mlol_store/agame/user_store":
            state["store_calls"] += 1
            if expire_first_store and state["store_calls"] == 1:
                return httpx.Response(200, json={"result": -1, "msg": "ticket expired"})
            # Duplicate JSON payload to verify _decode_json tolerance.
            payload = json.dumps({
                "result": 0,
                "data": [
                    {"key": "other", "list": []},
                    {
                        "key": "dailystore",
                        "end_ts": 2000,
                        "list": [
                            {
                                "goods_id": "g-1",
                                "goods_name": "掠影 狂徒",
                                "rmb_price": "1290",
                                "quality": "purple",
                                "goods_pic": "https://example.com/reaver.png",
                                "bg_image": "https://example.com/bg.png",
                            },
                            {
                                "goods_id": "g-2",
                                "goods_name": "混沌序曲 狂徒",
                                "rmb_price": 1590,
                                "quality": "orange",
                                "goods_pic": "https://example.com/chaos.png",
                                "bg_image": "",
                            },
                        ],
                    },
                ],
            })
            return httpx.Response(200, text=payload + payload)
        return httpx.Response(404, json={"result": 404})

    return httpx.MockTransport(handler)


def _patch_client(transport: httpx.MockTransport):
    real_build = cn_store._build_client

    def fake_build(cookies: dict[str, str]) -> httpx.AsyncClient:
        client = real_build(cookies)
        return httpx.AsyncClient(
            base_url=client.base_url,
            timeout=client.timeout,
            headers=client.headers,
            cookies=client.cookies,
            transport=transport,
        )

    return patch.object(cn_store, "_build_client", side_effect=fake_build)


async def test_unit_helpers() -> None:
    pc = {"game_id": "agame", "role_name": "Desktop", "is_main": 1}
    assert (
        cn_store._pc_role({"list": [{"gameId": "agame", "role_name": "Second"}, pc]})["role_name"]
        == "Desktop"
    )
    assert (
        cn_store._pc_role(
            {
                "list": [
                    {"gameName": "无畏契约：源能行动", "role_name": "Phone"},
                    {"gameName": "无畏契约", "role_name": "Desktop"},
                ]
            }
        )["role_name"]
        == "Desktop"
    )
    assert cn_store._pc_role({"role_info": pc})["role_name"] == "Desktop"

    parsed = cn_store.parse_cookie("userId=u123; openid=o456; acctype=qc; ct=old_ct; tid=old_tid")
    assert parsed["userId"] == "u123"
    assert parsed["ct"] == "old_ct"
    decoded = cn_store._decode_json('{"result":0}{"result":0}')
    assert decoded == {"result": 0}

    try:
        await cn_store.authenticate_cn_cookies("userId=u123; openid=o456")
    except cn_store.CNAuthError:
        pass
    else:
        raise AssertionError("Expected CNAuthError when ct is missing")

    with patch.object(cn_store, "_ensure_zh_cn_index", return_value={}):
        resp = await cn_store.to_daily_store_response(
            [
                {
                    "goods_id": "g-1",
                    "goods_name": "掠影 狂徒",
                    "rmb_price": "1290",
                    "quality": "purple",
                    "goods_pic": "https://example.com/reaver.png",
                    "bg_image": "https://example.com/bg.png",
                }
            ],
            end_ts=2000,
            now=1000,
        )
    assert resp.seconds_remaining == 1000
    assert len(resp.offers) == 1
    assert resp.offers[0].name == "掠影 狂徒"
    assert resp.offers[0].cost == 1290
    assert resp.offers[0].content_tier_name == "Premium"
    assert resp.offers[0].content_tier_color == "d1548d"


async def test_auth_and_daily_route() -> None:
    app = FastAPI()
    app.include_router(auth_router.router, prefix="/api/auth")
    app.include_router(store_router.router, prefix="/api/store")

    app.include_router(profile_router.router, prefix="/api/profile")
    calls: list[tuple[str, dict, dict]] = []
    transport = _fake_cn_transport(calls, expire_first_store=True)

    with _patch_client(transport):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            login = await client.post(
                "/api/auth/cn",
                json={"cookie": "userId=u123; openid=o456; acctype=qc; ct=old_ct; tid=old_tid"},
            )
            assert login.status_code == 200, login.text
            data = login.json()
            assert data["status"] == "success", data
            assert data["region"] == "cn"
            assert data["nickname"] == "测试玩家#1234"
            assert data["puuid"] == "cn:u123"
            token = data["session_token"]

            # Verify exact auth call ordering
            paths = [c[0] for c in calls]
            assert paths == [
                "/go/auth/refresh_client_ticket",
                "/go/auth/get_client_tmp_ticket",
                "/go/auth/refresh_third_token",
                "/go/account/get_main_role_raw",
            ], paths
            assert calls[1][1]["ct"] == "new_ct_value"

            headers = {"Authorization": f"Bearer {token}"}
            sess = await client.get("/api/auth/session", headers=headers)
            assert sess.status_code == 200
            assert sess.json()["valid"] is True
            assert sess.json()["region"] == "cn"
            assert sess.json()["nickname"] == "测试玩家#1234"

            # The same authenticated PC role drives every page, even after a mobile-first login.
            assert calls[3][1]["game_id"] == "agame"
            session = store.get_valid(token)
            assert session is not None
            session.nickname = "Legacy mobile nickname"
            user = (await client.get("/api/profile", headers=headers)).json()
            assert user["level"] == 88 and user["rank"] == "PC II"
            assert user["game_name"] == "测试玩家" and user["tag_line"] == "1234"
            assert user["matches"][0]["kills"] == 18 and "matches" not in user["unavailable"]
            identity = (await client.get("/api/profile/identity", headers=headers)).json()
            assert identity["game_name"] == user["game_name"]
            older = (await client.get("/api/profile/matches?start=20", headers=headers)).json()
            assert older["matches"][0]["match_id"] == "m-1" and calls[-1][1]["page_no"] == 2
            summary = older["matches"][0]
            assert summary["cn_page"] == 2 and summary["agent_icon"].endswith("/agent.png")
            assert summary["acs"] == 245 and summary["score"] == 4900
            assert not any(path.endswith("/scoreboard") for path, _, _ in calls)
            board = "/api/profile/matches/scoreboard?page=2&battle="
            assert (await client.get(board + "m-1")).status_code == 401
            assert (await client.get(board + "other", headers=headers)).status_code == 502
            assert not any(path.endswith("/scoreboard") for path, _, _ in calls)
            detail = await client.get(board + "m-1", headers=headers)
            assert detail.status_code == 200 and calls[-2][1]["page_no"] == 2
            assert "scene" not in detail.text and "role_id" not in detail.text
            me, other = detail.json()
            assert me["is_me"] and me["agent"] == "贤者" and me["hs_pct"] == 27.14
            assert (me["head_hits"], me["body_hits"], me["leg_hits"]) == (19, 46, 5)
            assert me["first_kills"] == 0 and me["kills"] == 18 and me["acs"] == 245
            assert not other["is_me"] and other["deaths"] == 4 and other["hs_pct"] is None
            assert other["assists"] == 0 and other["team"] == "Red"
            with patch.object(cn_store, "_ensure_zh_cn_index", return_value={}):
                inventory = (await client.get("/api/store/inventory", headers=headers)).json()
            assert len(inventory["skins"]) == 1
            assert inventory["skins"][0]["uuid"] == "pc-item"
            assert inventory["skins"][0]["display_icon"] == "https://example.org/demo.png"

            mobile = {"game_id": "codev", "role_name": "Mobile", "scene": "m", "role_level": 131}
            pc = {"game_id": "agame", "role_name": "PC", "scene": "desktop", "game_role_id": "p"}
            for roles in ([mobile], [], [{"role_name": "Unknown"}], [pc, {**pc, "scene": "other"}]):
                cn_store.clear_caches()
                with patch.object(
                    cn_store, "_api_post", return_value={"result": 0, "data": {"list": roles}}
                ) as post:
                    for path in ("profile", "profile/matches", "store/inventory"):
                        response = await client.get("/api/" + path, headers=headers)
                        assert response.status_code == 502 and "Mobile" not in response.text
                    assert (await client.get("/api/profile/identity", headers=headers)).json()[
                        "game_name"
                    ] is None
                    assert all(
                        call.args[1].endswith("/get_main_role_raw") for call in post.await_args_list
                    )

            cn_store.clear_caches()
            with patch.object(cn_store, "_fetch_main_role", return_value=pc):
                with patch.object(cn_store, "_api_post", return_value={"result": 1003}):
                    user = (await client.get("/api/profile", headers=headers)).json()
                    assert user["game_name"] == "PC" and user["tag_line"] is None
                    assert "matches" in user["unavailable"] and not user["matches"]
                    for path in ("profile/matches", "store/inventory"):
                        assert (
                            await client.get("/api/" + path, headers=headers)
                        ).status_code == 502
                cn_store.clear_caches()
                with patch.object(
                    cn_store,
                    "_api_post",
                    return_value={"result": 0, "data": {"battle_list": [], "skin_list": []}},
                ):
                    user = (await client.get("/api/profile", headers=headers)).json()
                    assert not user["matches"] and "matches" not in user["unavailable"]
                    assert (await client.get("/api/store/inventory", headers=headers)).json()["skins"] == []

            calls.clear()
            cn_store._store_cache.clear()
            with (
                patch.object(cn_store.time, "time", return_value=1500),
                patch.object(cn_store, "_ensure_zh_cn_index", return_value={}),
            ):
                daily = await client.get("/api/store/daily", headers=headers)
            assert daily.status_code == 200, daily.text
            body = daily.json()
            assert body["seconds_remaining"] == 500
            assert [o["name"] for o in body["offers"]] == ["掠影 狂徒", "混沌序曲 狂徒"]
            assert [o["cost"] for o in body["offers"]] == [1290, 1590]
            assert [o["content_tier_color"] for o in body["offers"]] == ["d1548d", "f5955b"]

            # Confirm automatic refresh retry fired after expired ticket response.
            assert [c[0] for c in calls] == [
                "/go/mlol_store/agame/user_store",
                "/go/auth/refresh_client_ticket",
                "/go/auth/get_client_tmp_ticket",
                "/go/auth/refresh_third_token",
                "/go/mlol_store/agame/user_store",
            ]
            # Confirm refreshed cookie persisted on the session.
            saved = store.get_valid(token)
            assert saved is not None and saved.cn_cookies is not None
            assert saved.cn_cookies["ct"] == "new_ct_value"
            assert saved.cn_cookies["tid"] == "new_wt_tid"
            assert saved.cn_cookies["access_token"] == "new_at"


async def main() -> None:
    await test_unit_helpers()
    await test_auth_and_daily_route()
    print("OK: check_cn_store passed")


if __name__ == "__main__":
    asyncio.run(main())
