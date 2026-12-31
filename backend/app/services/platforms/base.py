"""What a signed-in player's game backend has to answer.

`token` is the browser's session token: Tencent needs it to save the refreshed login cookies.
A feature a platform does not have raises the HTTPException the browser expects.
`game` is "pc" or "mobile"; only Tencent has both.
"""

from abc import ABC, abstractmethod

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


def name_linked_account(session: SessionData, label: str = "", picture: str = "") -> None:
    """Keep the account switcher's name and picture for a linked game account up to date."""
    if session.account_sub and session.link_id and (label or picture):
        accounts.name_link(session.account_sub, session.link_id, label, picture)


class Platform(ABC):
    # -- store ---------------------------------------------------------------------------
    @abstractmethod
    async def daily(self, session: SessionData, token: str, preview: bool) -> DailyStoreResponse: ...

    @abstractmethod
    async def night_market(self, session: SessionData, token: str) -> NightMarketResponse: ...

    @abstractmethod
    async def accessories(self, session: SessionData, token: str) -> AccessoryStoreResponse: ...

    @abstractmethod
    async def featured_bundle(self, session: SessionData) -> BundleResponse: ...

    @abstractmethod
    async def bundle_store(self, session: SessionData, game: str) -> CnBundleStoreResponse: ...

    @abstractmethod
    async def wallet(self, session: SessionData) -> Wallet: ...

    @abstractmethod
    async def inventory(self, session: SessionData, game: str) -> InventoryResponse: ...

    # -- profile -------------------------------------------------------------------------
    @abstractmethod
    async def profile(self, session: SessionData, game: str) -> ProfileResponse: ...

    @abstractmethod
    async def identity(self, session: SessionData) -> IdentityResponse: ...

    @abstractmethod
    async def matches(self, session: SessionData, start: int, game: str) -> MatchesResponse: ...

    @abstractmethod
    async def scoreboard(self, session: SessionData, battle: str, page: int, game: str) -> list[CNPlayer]: ...

    @abstractmethod
    async def battlepass(self, session: SessionData) -> BattlePassResponse: ...
