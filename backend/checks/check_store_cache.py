"""Offline shop regression checks. Run from backend with python checks/check_store_cache.py."""

import asyncio
import os
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from cryptography.fernet import Fernet
from fastapi import FastAPI

os.environ.update(ACCOUNT_DB=":memory:", ACCOUNT_KEY=Fernet.generate_key().decode())

from app.models.auth import SessionData
from app.models.store import Wallet
from app.routers.store import router
from app.services import asset_cache, store_cache, storefront
from app.session_store import store


def player(uid="a", shard="ap"):
    return SessionData("access", "entitlement", uid, shard, shard)


def fixture():
    offer = {"OfferID": "skin"}
    return {
        "SkinsPanelLayout": {
            "SingleItemStoreOffers": [offer],
            "SingleItemOffersRemainingDurationInSeconds": 900,
        },
        "BonusStore": {
            "BonusStoreOffers": [{"Offer": offer}],
            "BonusStoreRemainingDurationInSeconds": 120,
        },
        "AccessoryStore": {"AccessoryStoreRemainingDurationInSeconds": 400},
        "FeaturedBundle": {
            "Bundles": [{"DataAssetID": "bundle", "DurationRemainingInSeconds": 60}]
        },
    }


async def routes():
    app = FastAPI()
    app.include_router(router)
    session = player()
    token = store.create(session)
    asset_cache._skins["skin"] = {"uuid": "skin", "displayName": "Example"}
    asset_cache._bundles["bundle"] = {"uuid": "bundle", "displayName": "Bundle"}
    clock = SimpleNamespace(monotonic=lambda: now)
    now = 1000
    started = asyncio.Event()
    release = asyncio.Event()

    async def upstream(*args):
        started.set()
        await release.wait()
        return fixture()

    fetch = AsyncMock(side_effect=upstream)
    owned = AsyncMock(return_value=frozenset({"skin"}))
    wallet = AsyncMock(return_value=Wallet(valorant_points=100, radianite_points=20))
    with (
        patch.object(store_cache, "time", clock),
        patch.multiple(
            storefront,
            fetch_storefront=fetch,
            fetch_owned_skin_level_ids=owned,
            get_wallet=wallet,
            fetch_price_index=AsyncMock(),
            _remember_bundles=lambda _: None,
        ),
    ):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
            headers={"Authorization": f"Bearer {token}"},
        ) as client:
            paths = ["/daily", "/bundle", "/nightmarket", "/accessories", "/wallet"]

            async def load():
                responses = await asyncio.gather(*(client.get(path) for path in paths))
                return [r.raise_for_status().json() for r in responses]

            first = asyncio.create_task(load())
            await asyncio.wait_for(started.wait(), 2)
            # Ownership must already be in flight before the storefront responds.
            await asyncio.wait_for(wait_for_call(owned), 0.5)
            release.set()
            daily, _, night, _, _ = await first
            assert daily["offers"][0]["owned"] and night["offers"][0]["owned"]
            assert (fetch.await_count, owned.await_count, wallet.await_count) == (1, 1, 1)

            for elapsed in (4, 9):
                now = 1000 + elapsed
                daily, bundle, night, accessories, _ = await load()
                assert daily["seconds_remaining"] == 900 - elapsed
                assert night["seconds_remaining"] == 120 - elapsed
                assert accessories["seconds_remaining"] == 400 - elapsed
                assert bundle["bundles"][0]["duration_remaining_secs"] == 60 - elapsed
            assert (fetch.await_count, owned.await_count, wallet.await_count) == (1, 1, 1)

            now = 1010
            await load()
            assert (fetch.await_count, owned.await_count, wallet.await_count) == (1, 1, 2)
            now = 1030
            await load()
            assert (fetch.await_count, owned.await_count) == (1, 2)
            now = 1060
            await load()
            assert fetch.await_count == 2  # shortest rotation wins
            store.delete(token)
            assert (await client.get("/daily")).status_code == 401

            await store_cache.shop(player("b"))
            await store_cache.shop(player("a", "eu"))
            assert fetch.await_count == 4  # neither another player nor another shard hits
            fetch.side_effect = [httpx.ReadTimeout("offline"), fixture()]
            owned.side_effect = httpx.ReadTimeout("offline")
            client.headers["Authorization"] = "Bearer " + store.create(player("retry"))
            assert (await client.get("/daily")).status_code == 502
            retry = (await client.get("/daily")).raise_for_status().json()
            assert not retry["offers"][0]["owned"]
            assert fetch.await_count == 6


async def wait_for_call(fetch):
    while not fetch.await_count:
        await asyncio.sleep(0)


async def cancellation():
    cache = store_cache.PlayerCache[str](lambda _: 30)
    gate = asyncio.Event()

    async def slow(*args):
        await gate.wait()
        return "result"

    fetch = AsyncMock(side_effect=slow)
    first = asyncio.create_task(cache.read(player(), fetch))
    await asyncio.wait_for(wait_for_call(fetch), 2)
    first.cancel()
    await asyncio.gather(first, return_exceptions=True)
    gate.set()
    assert await cache.read(player(), fetch) == ("result", 0)
    fetch.assert_awaited_once()


async def run():
    await routes()
    await cancellation()
    with patch.object(storefront, "_load_price_index", new_callable=AsyncMock) as prices:
        await asyncio.gather(
            *(storefront.fetch_price_index("token", "ent", "ap") for _ in range(10))
        )
        prices.assert_awaited_once()
    client = storefront._store_client()
    request = client.build_request("GET", "https://example.org/store")
    client.cookies.extract_cookies(
        httpx.Response(200, headers={"Set-Cookie": "example=private"}, request=request)
    )
    assert "cookie" not in client.build_request("GET", request.url).headers
    await storefront.close_client()
    assert client.is_closed
    print("PASS concurrent shop reads, countdowns, expiry, isolation, retry and disconnect")


asyncio.run(run())
