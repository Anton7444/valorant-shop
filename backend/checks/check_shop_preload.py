"""Offline regression checks for authenticated Google daily previews."""

import asyncio
import os
import time
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from cryptography.fernet import Fernet
from fastapi import FastAPI

os.environ.update(ACCOUNT_DB=":memory:", ACCOUNT_KEY=Fernet.generate_key().decode())

from app import wishlist
from app.accounts import accounts
from app.routers import account, store
from app.services import account_session, asset_cache, shop_preload, store_cache, storefront


def linked(sub, player):
    accounts.upsert(sub, f"{sub}@example.invalid", sub)
    accounts.set_riot(
        sub,
        {
            "puuid": player,
            "shard": "ap",
            "region": "ap",
            "access_token": "fixture",
            "entitlements": "fixture",
            "expires_at": time.time() + 3600,
        },
    )
    return {"Authorization": "Bearer " + accounts.new_device(sub)}


async def run():
    app = FastAPI()
    app.include_router(store.router)
    app.include_router(account.router)
    wishlist.install(app)
    auth = linked("a", "player")
    session = await account_session.session_for("a")
    asset_cache._skins["skin"] = {"uuid": "skin", "displayName": "Example"}
    raw = {
        "SkinsPanelLayout": {
            "SingleItemStoreOffers": [{"OfferID": "skin"}],
            "SingleItemOffersRemainingDurationInSeconds": 1200,
        },
    }
    now = 10
    clock = SimpleNamespace(monotonic=lambda: now)
    fetch = AsyncMock(return_value=raw)
    owned = AsyncMock(return_value=frozenset({"skin"}))
    with (
        patch.object(shop_preload, "time", clock),
        patch.object(store_cache, "time", clock),
        patch.multiple(
            storefront,
            fetch_storefront=fetch,
            fetch_owned_skin_level_ids=owned,
            fetch_price_index=AsyncMock(),
        ),
    ):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            path = "/daily?preview=true"
            assert (await client.get(path)).status_code == 401
            # Existing opt-in checks can prepare the store before a visit.
            with patch.object(wishlist, "read", return_value={"enabled": True, "ids": ["other"]}):
                await wishlist.check("a")
            fetch.assert_awaited_once()
            now += 600
            response = (await client.get(path, headers=auth)).raise_for_status().json()
            assert response["preview"] and response["seconds_remaining"] == 600
            assert response["offers"][0]["name"] == "Example"
            fetch.assert_awaited_once()
            owned.assert_not_awaited()
            for other in [
                replace(session, account_sub=None),
                replace(session, account_sub="b"),
                replace(session, shard="eu"),
                replace(session, puuid="other"),
            ]:
                assert shop_preload.preview(other) is None

            fresh = (await client.get("/daily", headers=auth)).raise_for_status().json()
            assert not fresh["preview"] and fresh["offers"][0]["owned"]
            assert fetch.await_count == 2
            assert (await client.get(path, headers=auth)).json() == fresh
            owned.assert_awaited_once()

            now += 1199
            assert shop_preload.preview(session) is None
            assert not (await client.get(path, headers=auth)).json()["preview"]
            assert fetch.await_count == 3
            assert shop_preload.preview(session)
            (await client.post("/account/riot/unlink", headers=auth)).raise_for_status()
            shop_preload.remember("a", session, raw)  # a late reply cannot undo unlink
            assert shop_preload.preview(session) is None
            assert (await client.get(path, headers=auth)).status_code == 409

            with patch.object(store_cache, "MAX_PLAYERS", 2):
                for sub in "abc":
                    linked(sub, sub)
                    player = await account_session.session_for(sub)
                    shop_preload.remember(sub, player, raw)
                assert list(shop_preload._rotations) == ["b", "c"]
                accounts.clear_riot("a", expired=True)
                assert (await client.get(path, headers=auth)).status_code == 409
                accounts.delete_account("a")
                assert (await client.get(path, headers=auth)).status_code == 401
    print("PASS authorized daily previews, refresh, rotation, unlink, isolation and eviction")


asyncio.run(run())
