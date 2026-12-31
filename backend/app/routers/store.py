import asyncio
from typing import Annotated, Literal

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
    CnBundleStoreResponse,
    NightMarketResponse,
    Wallet,
)
from app.services import account_session, asset_cache, platforms, storefront
from app.session_store import store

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


def _token(request: Request) -> str:
    return request.headers["Authorization"][7:]


@router.get("/daily", response_model=DailyStoreResponse)
async def daily_store(request: Request, session: StoreSession, preview: bool = False) -> DailyStoreResponse:
    return await platforms.for_session(session).daily(session, _token(request), preview)


@router.get("/nightmarket", response_model=NightMarketResponse)
async def night_market(request: Request, session: StoreSession) -> NightMarketResponse:
    return await platforms.for_session(session).night_market(session, _token(request))


@router.get("/accessories", response_model=AccessoryStoreResponse)
async def accessory_store(request: Request, session: StoreSession) -> AccessoryStoreResponse:
    return await platforms.for_session(session).accessories(session, _token(request))


@router.get("/bundle", response_model=BundleResponse)
async def featured_bundle(session: StoreSession) -> BundleResponse:
    return await platforms.for_session(session).featured_bundle(session)


@router.get("/bundle/public", response_model=BundleResponse)
async def public_featured_bundle() -> BundleResponse:
    # No login needed: serves the last featured bundle a signed-in player loaded.
    return storefront.get_public_bundle()


@router.get("/cn-bundles", response_model=CnBundleStoreResponse)
async def cn_bundles(session: StoreSession, game: Literal["pc", "mobile"] = "pc") -> CnBundleStoreResponse:
    return await platforms.for_session(session).bundle_store(session, game)


@router.get("/wallet", response_model=Wallet)
async def wallet(session: StoreSession) -> Wallet:
    return await platforms.for_session(session).wallet(session)


@router.get("/inventory", response_model=InventoryResponse)
async def inventory(session: StoreSession, game: Literal["pc", "mobile"] = "pc") -> InventoryResponse:
    return await platforms.for_session(session).inventory(session, game)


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
