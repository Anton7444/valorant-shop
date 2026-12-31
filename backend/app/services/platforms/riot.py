"""Riot's international servers."""

import asyncio
import logging
from collections.abc import Awaitable
from contextlib import asynccontextmanager

import httpx
from fastapi import HTTPException

from app.accounts import accounts
from app.models.auth import SessionData
from app.models.battlepass import BattlePassResponse
from app.models.profile import CNPlayer, IdentityResponse, MatchesResponse, ProfileResponse
from app.models.store import (
    AccessoryStoreResponse,
    BundleResponse,
    DailyStoreResponse,
    InventoryResponse,
    CnBundleStoreResponse,
    NightMarketResponse,
    Wallet,
)
from app.services import battlepass, profile, shop_preload, store_cache, store_swap, storefront
from app.services.platforms.base import Platform, name_linked_account

logger = logging.getLogger(__name__)


def http_error(exc: Exception) -> HTTPException:
    """Convert Riot API errors to appropriate HTTP responses."""
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        if status == 400:
            return HTTPException(status_code=502, detail="Riot API rejected the request")
        if status == 403:
            # Riot returns 403 + SCHEDULED_DOWNTIME during maintenance windows.
            if "SCHEDULED_DOWNTIME" in exc.response.text:
                return HTTPException(
                    status_code=503,
                    detail="Riot's servers are down for scheduled maintenance. Try again later.",
                )
            return HTTPException(status_code=502, detail="Access denied by Riot API")
        if status == 404:
            return HTTPException(status_code=502, detail="Store data not found. Is Valorant active on this account?")
        if status == 429:
            return HTTPException(status_code=429, detail="Rate limited by Riot servers. Try again shortly.")
        return HTTPException(status_code=502, detail=f"Riot API error: {status}")
    if isinstance(exc, httpx.RequestError):
        return HTTPException(status_code=502, detail="Could not reach Riot servers")
    return HTTPException(status_code=500, detail="Unexpected error fetching store data")


@asynccontextmanager
async def riot_errors():
    try:
        yield
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise http_error(exc) from exc


async def _riot[T](call: Awaitable[T]) -> T:
    async with riot_errors():
        return await call


async def _owned_markers(session: SessionData) -> frozenset[str]:
    # The shared fetch can finish and warm the cache even if this optional overlay times out.
    try:
        return await asyncio.wait_for(store_cache.owned(session), timeout=1.0)
    except (httpx.HTTPError, TimeoutError):
        logger.warning("Could not fetch entitlements; skipping owned markers")
        return frozenset()


class RiotPlatform(Platform):
    async def daily(self, session: SessionData, token: str, preview: bool) -> DailyStoreResponse:
        raw = shop_preload.preview(session) if preview else None
        if raw is not None and not store_cache.daily_ready(session):
            is_preview = True
            owned_ids = frozenset()
        else:
            is_preview = False
            raw, owned_ids = await _riot(asyncio.gather(store_cache.shop(session), _owned_markers(session)))
            shop_preload.remember(session.account_sub, session, raw)
            # Keep the price list fresh for the bundle pages.
            asyncio.create_task(
                storefront.fetch_price_index(session.access_token, session.entitlements_token, session.shard)
            )
        daily = await storefront.get_daily_store(raw, owned_ids)
        if accounts.flag(store_swap.FLAG):
            daily = await store_swap.apply(daily, session.puuid, owned_ids)
        daily.link_id = session.link_id
        daily.preview = is_preview
        return daily

    async def night_market(self, session: SessionData, token: str) -> NightMarketResponse:
        raw = await _riot(store_cache.shop(session))
        if not raw.get("BonusStore"):
            return NightMarketResponse(offers=[], seconds_remaining=0)
        return await storefront.get_night_market(raw, await _owned_markers(session))

    async def accessories(self, session: SessionData, token: str) -> AccessoryStoreResponse:
        return await storefront.get_accessory_store(await _riot(store_cache.shop(session)))

    async def featured_bundle(self, session: SessionData) -> BundleResponse:
        return await storefront.get_featured_bundle(await _riot(store_cache.shop(session)))

    async def bundle_store(self, session: SessionData, game: str) -> CnBundleStoreResponse:
        raise HTTPException(404, "Only Tencent accounts have this bundle store.")

    async def wallet(self, session: SessionData) -> Wallet:
        return await _riot(store_cache.wallet(session))

    async def inventory(self, session: SessionData, game: str) -> InventoryResponse:
        login = (session.access_token, session.entitlements_token)
        owned_ids = await _riot(storefront.fetch_owned_skin_level_ids(*login, session.puuid, session.shard))
        prices = await storefront.fetch_price_index(*login, session.shard)
        variants: frozenset[str] = frozenset()
        if prices is not None:  # colour variants are paid for with RP too
            try:
                variants = await storefront.fetch_owned_skin_level_ids(
                    *login, session.puuid, session.shard, item_type=storefront.ITEM_TYPE_SKIN_VARIANT
                )
            except (httpx.HTTPStatusError, httpx.RequestError):
                pass
        return await storefront.get_inventory(owned_ids, prices, variants)

    async def profile(self, session: SessionData, game: str) -> ProfileResponse:
        return await _riot(profile.get_profile(session))

    async def identity(self, session: SessionData) -> IdentityResponse:
        identity = await profile.get_identity(session)
        tag = f"#{identity.tag_line}" if identity.tag_line else ""
        label = (identity.game_name + tag) if identity.game_name else ""
        name_linked_account(session, label, identity.card_icon or "")
        return identity

    async def matches(self, session: SessionData, start: int, game: str) -> MatchesResponse:
        return await _riot(profile.get_matches(session, start))

    async def scoreboard(self, session: SessionData, battle: str, page: int, game: str) -> list[CNPlayer]:
        # Riot's match list already carries every player, so there is nothing to load later.
        raise HTTPException(404, "Scoreboard unavailable")

    async def battlepass(self, session: SessionData) -> BattlePassResponse:
        result = await _riot(battlepass.get_battlepass(session))
        if result is None:
            raise HTTPException(status_code=404, detail="No battle pass found for this account.")
        return result
