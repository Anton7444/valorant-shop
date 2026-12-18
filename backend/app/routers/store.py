import asyncio
import logging

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request

from app.models.auth import SessionData
from app.models.store import AccessoryStoreResponse, BundleDetailResponse, BundleHistoryResponse, BundleResponse, CatalogResponse, DailyStoreResponse, InventoryResponse, NightMarketResponse, Wallet
from app.services import asset_cache, storefront, store_swap
from app.accounts import accounts
from app.services import account_session
from app.session_store import store

logger = logging.getLogger(__name__)

router = APIRouter()


async def get_session(request: Request) -> SessionData:
    """Dependency: extract and validate the session from the Authorization header."""
    auth = request.headers.get("Authorization", "")
    session_token = auth[7:] if auth.startswith("Bearer ") else None

    if not session_token:
        raise HTTPException(status_code=401, detail="Not authenticated")

    sub = accounts.sub_for_token(session_token)
    if sub:
        return await account_session.session_for(sub)

    session = store.get_valid(session_token)
    if session:
        return session

    store.delete(session_token)
    raise HTTPException(status_code=401, detail="Session expired. Please log in again.")


def _handle_riot_error(exc: Exception) -> HTTPException:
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


@router.get("/daily", response_model=DailyStoreResponse)
async def daily_store(session: SessionData = Depends(get_session)) -> DailyStoreResponse:
    try:
        raw = await storefront.fetch_storefront(
            session.access_token, session.entitlements_token, session.puuid, session.shard
        )
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)
    try:
        owned_ids = await storefront.fetch_owned_skin_level_ids(
            session.access_token, session.entitlements_token, session.puuid, session.shard
        )
    except (httpx.HTTPStatusError, httpx.RequestError):
        # Ownership is a nice-to-have overlay; never fail the store over it.
        logger.warning("Could not fetch entitlements; skipping owned markers")
        owned_ids = frozenset()
    # keep the store price list fresh for the bundle pages (cached for hours, so this is almost always free)
    asyncio.create_task(storefront.fetch_price_index(session.access_token, session.entitlements_token, session.shard))
    daily = await storefront.get_daily_store(raw, owned_ids)
    if accounts.flag(store_swap.FLAG):
        daily = await store_swap.apply(daily, session.puuid, owned_ids)
    return daily


@router.get("/nightmarket", response_model=NightMarketResponse)
async def night_market(session: SessionData = Depends(get_session)) -> NightMarketResponse:
    try:
        raw = await storefront.fetch_storefront(
            session.access_token, session.entitlements_token, session.puuid, session.shard
        )
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)
    if not raw.get("BonusStore"):
        return NightMarketResponse(offers=[], seconds_remaining=0)
    try:
        owned_ids = await storefront.fetch_owned_skin_level_ids(
            session.access_token, session.entitlements_token, session.puuid, session.shard
        )
    except (httpx.HTTPStatusError, httpx.RequestError):
        owned_ids = frozenset()
    return await storefront.get_night_market(raw, owned_ids)


@router.get("/accessories", response_model=AccessoryStoreResponse)
async def accessory_store(session: SessionData = Depends(get_session)) -> AccessoryStoreResponse:
    try:
        raw = await storefront.fetch_storefront(
            session.access_token, session.entitlements_token, session.puuid, session.shard
        )
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)
    return await storefront.get_accessory_store(raw)


@router.get("/bundle", response_model=BundleResponse)
async def featured_bundle(session: SessionData = Depends(get_session)) -> BundleResponse:
    try:
        raw = await storefront.fetch_storefront(
            session.access_token, session.entitlements_token, session.puuid, session.shard
        )
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)
    return await storefront.get_featured_bundle(raw)


@router.get("/bundle/public", response_model=BundleResponse)
async def public_featured_bundle() -> BundleResponse:
    # No login needed: serves the last featured bundle a signed-in player loaded.
    return storefront.get_public_bundle()


@router.get("/wallet", response_model=Wallet)
async def wallet(session: SessionData = Depends(get_session)) -> Wallet:
    try:
        return await storefront.get_wallet(
            session.access_token, session.entitlements_token, session.puuid, session.shard
        )
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)


@router.get("/inventory", response_model=InventoryResponse)
async def inventory(session: SessionData = Depends(get_session)) -> InventoryResponse:
    try:
        owned_ids = await storefront.fetch_owned_skin_level_ids(
            session.access_token, session.entitlements_token, session.puuid, session.shard
        )
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)
    prices = await storefront.fetch_price_index(session.access_token, session.entitlements_token, session.shard)
    variants: frozenset[str] = frozenset()
    if prices is not None:  # colour variants are paid for with RP too
        try:
            variants = await storefront.fetch_owned_skin_level_ids(
                session.access_token, session.entitlements_token, session.puuid, session.shard,
                item_type=storefront.ITEM_TYPE_SKIN_VARIANT,
            )
        except (httpx.HTTPStatusError, httpx.RequestError):
            pass
    return await storefront.get_inventory(owned_ids, prices, variants)


_warmed = False


async def _warm_bundle_thumbnails(urls: list[str]) -> None:
    """Make the resized bundle pictures in the background, once, so the page is fast for everyone."""
    global _warmed
    if _warmed:
        return
    _warmed = True
    from app.routers.media import make_thumb

    for u in urls:
        await make_thumb(u, 480)
        await asyncio.sleep(0.2)


@router.get("/bundles/all", response_model=BundleHistoryResponse)
async def all_bundles() -> BundleHistoryResponse:
    # Static game data; no login needed.
    bundles = [
        {k: v for k, v in b.items() if k not in ("items", "item_data", "description", "promo")} | {"items": b["item_data"]}
        for b in asset_cache.all_bundles()
    ]
    asyncio.create_task(_warm_bundle_thumbnails([b["image"] for b in bundles if b["image"]]))
    return BundleHistoryResponse(bundles=bundles)


@router.get("/bundles/{uuid}", response_model=BundleDetailResponse)
async def bundle_detail(uuid: str) -> BundleDetailResponse:
    # Static game data; no login needed.
    found = storefront.get_bundle_detail(uuid)
    if found is None:
        raise HTTPException(status_code=404, detail="Bundle not found")
    return found


@router.get("/catalog", response_model=CatalogResponse)
async def catalog() -> CatalogResponse:
    # Static game data; no login needed.
    return storefront.get_catalog()
