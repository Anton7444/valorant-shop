import asyncio
import hashlib
import logging
from typing import Annotated
from weakref import WeakValueDictionary

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request

from app.accounts import accounts
from app.models.auth import SessionData
from app.models.store import (
    AccessoryStoreResponse,
    BundleDetailResponse,
    BundleHistoryResponse,
    BundleResponse,
    CatalogResponse,
    DailyStoreResponse,
    InventoryResponse,
    NightMarketResponse,
    Wallet,
)
from app.services import (
    account_session,
    asset_cache,
    cn_store,
    shop_preload,
    store_cache,
    store_swap,
    storefront,
)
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
        session = await account_session.session_for(sub)
        expected = request.headers.get("X-Game-Link")
        if expected and expected != session.link_id:
            raise HTTPException(409, "game_changed")
        return session

    session = store.get_valid(session_token)
    if session:
        return session

    store.delete(session_token)
    raise HTTPException(status_code=401, detail="Session expired. Please log in again.")


StoreSession = Annotated[SessionData, Depends(get_session)]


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


async def _owned_markers(session: SessionData) -> frozenset[str]:
    # The shared fetch can finish and warm the cache even if this optional overlay times out.
    try:
        return await asyncio.wait_for(store_cache.owned(session), timeout=1.0)
    except (httpx.HTTPError, TimeoutError):
        logger.warning("Could not fetch entitlements; skipping owned markers")
        return frozenset()


_cn_locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()


async def _cn_sections(request: Request, session: SessionData) -> list[dict]:
    # Daily, night market and accessories can race a one-time Tencent ticket refresh.
    token = request.headers["Authorization"][7:]
    key = session.link_id or hashlib.sha256(token.encode()).hexdigest()
    async with _cn_locks.setdefault(key, asyncio.Lock()):
        try:
            sections, cookies = await cn_store.fetch_store_sections(session.cn_cookies or {}, cache_key=key)
        except (cn_store.CNStoreError, httpx.HTTPError, ValueError):
            raise HTTPException(502, "國服商店暫時無法讀取，請重試或重新掃碼登入。")
        if session.cn_cookies != cookies:
            session.cn_cookies = cookies
            if session.account_sub and session.link_id and session.link_version:
                saved = accounts.get_login(session.account_sub, session.link_id)
                if saved and saved[1] == session.link_version:
                    login, version = saved
                    login["cn_cookies"] = cookies
                    accounts.update_login(session.account_sub, version, login)
            elif store.get_valid(token) is session:
                store.update(token, session)
        return sections


@router.get("/daily", response_model=DailyStoreResponse)
async def daily_store(request: Request, session: StoreSession, preview: bool = False) -> DailyStoreResponse:
    if session.shard == "cn":
        sections = await _cn_sections(request, session)
        section = next((s for s in sections if s.get("key") == "dailystore"), {})
        daily = await cn_store.to_daily_store_response(section.get("list") or [], 0)
        if not daily.offers:
            raise HTTPException(502, "國服商店未傳回今日商品，請重試或重新掃碼登入。")
        daily.seconds_remaining = cn_store.remaining_seconds(section)
        daily.link_id = session.link_id
        return daily

    raw = shop_preload.preview(session) if preview else None
    if raw is not None and not store_cache.daily_ready(session):
        is_preview = True
        owned_ids = frozenset()
    else:
        is_preview = False
        try:
            raw, owned_ids = await asyncio.gather(store_cache.shop(session), _owned_markers(session))
        except (httpx.HTTPStatusError, httpx.RequestError) as exc:
            raise _handle_riot_error(exc)
        shop_preload.remember(session.account_sub, session, raw)
        # Keep the price list fresh for the bundle pages.
        asyncio.create_task(storefront.fetch_price_index(session.access_token, session.entitlements_token, session.shard))
    daily = await storefront.get_daily_store(raw, owned_ids)
    if accounts.flag(store_swap.FLAG):
        daily = await store_swap.apply(daily, session.puuid, owned_ids)
    daily.link_id = session.link_id
    daily.preview = is_preview
    return daily


@router.get("/nightmarket", response_model=NightMarketResponse)
async def night_market(request: Request, session: StoreSession) -> NightMarketResponse:
    if session.shard == "cn":
        return await cn_store.sections_to_night_market(await _cn_sections(request, session))
    try:
        raw = await store_cache.shop(session)
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)
    if not raw.get("BonusStore"):
        return NightMarketResponse(offers=[], seconds_remaining=0)
    owned_ids = await _owned_markers(session)
    return await storefront.get_night_market(raw, owned_ids)


@router.get("/accessories", response_model=AccessoryStoreResponse)
async def accessory_store(request: Request, session: StoreSession) -> AccessoryStoreResponse:
    if session.shard == "cn":
        return await cn_store.sections_to_accessories(await _cn_sections(request, session))
    try:
        raw = await store_cache.shop(session)
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)
    return await storefront.get_accessory_store(raw)


@router.get("/bundle", response_model=BundleResponse)
async def featured_bundle(session: StoreSession) -> BundleResponse:
    if session.shard == "cn":
        return cn_store.get_public_bundle_fallback()
    try:
        raw = await store_cache.shop(session)
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)
    return await storefront.get_featured_bundle(raw)


@router.get("/bundle/public", response_model=BundleResponse)
async def public_featured_bundle() -> BundleResponse:
    # No login needed: serves the last featured bundle a signed-in player loaded.
    return storefront.get_public_bundle()


@router.get("/wallet", response_model=Wallet)
async def wallet(session: StoreSession) -> Wallet:
    if session.shard == "cn":
        raise HTTPException(404, "Tencent did not provide wallet balances.")
    try:
        return await store_cache.wallet(session)
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)


@router.get("/inventory", response_model=InventoryResponse)
async def inventory(session: StoreSession) -> InventoryResponse:
    if session.shard == "cn":
        try:
            return await cn_store.get_showcase(session.cn_cookies or {})
        except cn_store.CNRoleError as exc:
            raise HTTPException(502, str(exc)) from exc
        except (cn_store.CNStoreError, httpx.HTTPError, ValueError) as exc:
            raise HTTPException(502, "Could not load the PC skin showcase. Try again.") from exc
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
