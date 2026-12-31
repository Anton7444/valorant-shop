"""Tencent's China servers (the companion app). The HTTP client and parsing live in services/cn_store."""

import asyncio
import hashlib
from contextlib import asynccontextmanager
from weakref import WeakValueDictionary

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
from app.services import cn_store, storefront
from app.services.platforms.base import Platform, name_linked_account
from app.session_store import store

# What a call to Tencent can raise besides the role problems (whose messages are safe to show).
_FAILURES = (cn_store.CNStoreError, httpx.HTTPError, ValueError)

_locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()


@asynccontextmanager
async def _errors(message: str | None = None):
    """Role problems are shown as they are; any other failure becomes `message`.
    Without a `message`, only role problems are handled."""
    try:
        yield
    except cn_store.CNRoleError as exc:
        raise HTTPException(502, str(exc)) from exc
    except _FAILURES as exc:
        if message is None:
            raise
        raise HTTPException(502, message) from exc


async def _sections(session: SessionData, token: str) -> list[dict]:
    """The store sections; saves the login again when Tencent handed out new tickets."""
    key = session.link_id or hashlib.sha256(token.encode()).hexdigest()
    # Daily, night market and accessories can race a one-time Tencent ticket refresh.
    async with _locks.setdefault(key, asyncio.Lock()):
        try:
            sections, cookies = await cn_store.fetch_store_sections(session.cn_cookies or {}, cache_key=key)
        except _FAILURES as exc:
            raise HTTPException(502, "國服商店暫時無法讀取，請重試或重新掃碼登入。") from exc
        if session.cn_cookies != cookies:
            session.cn_cookies = cookies
            _save_cookies(session, token)
        return sections


def _save_cookies(session: SessionData, token: str) -> None:
    if session.account_sub and session.link_id and session.link_version:  # linked to a Google account
        saved = accounts.get_login(session.account_sub, session.link_id)
        if saved and saved[1] == session.link_version:
            login, version = saved
            login["cn_cookies"] = session.cn_cookies
            accounts.update_login(session.account_sub, version, login)
    elif store.get_valid(token) is session:
        store.update(token, session)


async def warm(session: SessionData) -> None:
    """Fetch a linked player's store ahead of their visit (called by the background keepalive)."""
    await cn_store.warm_names()
    await _sections(session, "")


class TencentPlatform(Platform):
    async def daily(self, session: SessionData, token: str, preview: bool) -> DailyStoreResponse:
        sections = await _sections(session, token)
        section = next((s for s in sections if s.get("key") == "dailystore"), {})
        daily = await cn_store.to_daily_store_response(section.get("list") or [], 0)
        if not daily.offers:
            raise HTTPException(502, "國服商店未傳回今日商品，請重試或重新掃碼登入。")
        daily.seconds_remaining = cn_store.remaining_seconds(section)
        daily.link_id = session.link_id
        return daily

    async def night_market(self, session: SessionData, token: str) -> NightMarketResponse:
        return await cn_store.sections_to_night_market(await _sections(session, token))

    async def accessories(self, session: SessionData, token: str) -> AccessoryStoreResponse:
        return await cn_store.sections_to_accessories(await _sections(session, token))

    async def featured_bundle(self, session: SessionData) -> BundleResponse:
        # Tencent has no bundle section, so show the last featured bundle seen.
        return storefront.get_public_bundle()

    async def bundle_store(self, session: SessionData, game: str) -> CnBundleStoreResponse:
        async with _errors("Could not load the bundle store. Try again."):
            return await cn_store.get_bundle_store(session.cn_cookies or {}, game)

    async def wallet(self, session: SessionData) -> Wallet:
        raise HTTPException(404, "Tencent did not provide wallet balances.")

    async def inventory(self, session: SessionData, game: str) -> InventoryResponse:
        async with _errors("Could not load your skins. Try again."):
            return await cn_store.get_inventory(session.cn_cookies or {}, game)

    async def profile(self, session: SessionData, game: str) -> ProfileResponse:
        async with _errors():
            return await cn_store.get_cn_profile(session.cn_cookies or {}, session.puuid, game)

    async def identity(self, session: SessionData) -> IdentityResponse:
        identity = await cn_store.get_cn_identity(session.cn_cookies or {})
        if identity.game_name:
            session.nickname = identity.game_name
        name_linked_account(session, picture=identity.card_icon or "")
        return identity

    async def matches(self, session: SessionData, start: int, game: str) -> MatchesResponse:
        async with _errors("Could not load PC match history. Try again."):
            return await cn_store.get_cn_matches(
                session.cn_cookies or {}, page_no=start // 20 + 1, page_size=20, game=game
            )

    async def scoreboard(self, session: SessionData, battle: str, page: int, game: str) -> list[CNPlayer]:
        try:
            return await cn_store.get_cn_scoreboard(session.cn_cookies or {}, battle, page, game)
        except _FAILURES as exc:
            raise HTTPException(502, "Scoreboard unavailable") from exc

    async def battlepass(self, session: SessionData) -> BattlePassResponse:
        raise HTTPException(status_code=404, detail="Battle pass data is not yet available for CN accounts.")
