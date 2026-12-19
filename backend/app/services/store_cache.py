"""Short-lived shop data, looked up only after get_session has validated the player."""

import asyncio
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable

from app.models.auth import SessionData
from app.models.store import Wallet
from app.services import storefront

type Player = tuple[str, str]  # shard, PUUID. Never retain tokens in the cache.
MAX_PLAYERS = 256


class PlayerCache[T]:
    """Share concurrent reads, including when the first HTTP caller disconnects."""

    def __init__(self, ttl: Callable[[T], float]) -> None:
        self.ttl = ttl
        self.entries: OrderedDict[Player, tuple[float, float, T]] = OrderedDict()
        self.pending: dict[Player, asyncio.Task[T]] = {}

    def cached(self, session: SessionData) -> tuple[T, int] | None:
        key = (session.shard, session.puuid)
        cached = self.entries.get(key)
        if cached:
            created, expires, value = cached
            now = time.monotonic()
            if now < expires:
                self.entries.move_to_end(key)
                return value, int(now - created)
            del self.entries[key]
        return None

    async def read(
        self, session: SessionData, fetch: Callable[[str, str, str, str], Awaitable[T]]
    ) -> tuple[T, int]:
        if cached := self.cached(session):
            return cached
        key = (session.shard, session.puuid)

        async def load() -> T:
            try:
                value = await fetch(
                    session.access_token, session.entitlements_token, session.puuid, session.shard
                )
                ttl = self.ttl(value)
                if ttl > 0:
                    now = time.monotonic()
                    self.entries[key] = (now, now + ttl, value)
                    if len(self.entries) > MAX_PLAYERS:
                        self.entries.popitem(last=False)
                return value
            finally:
                self.pending.pop(key, None)

        # No await between checking and publishing the task on the app's event loop.
        task = self.pending.get(key)
        if task is None:
            task = asyncio.create_task(load())
            self.pending[key] = task
            # An optional caller may time out before an upstream error arrives.
            task.add_done_callback(lambda t: None if t.cancelled() else t.exception())
        return await asyncio.shield(task), 0


_PANEL_TIMERS = {
    "SkinsPanelLayout": "SingleItemOffersRemainingDurationInSeconds",
    "BonusStore": "BonusStoreRemainingDurationInSeconds",
    "AccessoryStore": "AccessoryStoreRemainingDurationInSeconds",
}
_BUNDLE_TIMER = "DurationRemainingInSeconds"


def _lifetime(raw: dict) -> float:
    if not raw.get("SkinsPanelLayout"):
        return 0
    # Leave a second for rounding around a rotation. Missing timers are not reusable.
    timers = [raw[k].get(name) for k, name in _PANEL_TIMERS.items() if raw.get(k)]
    bundles = (raw.get("FeaturedBundle") or {}).get("Bundles") or []
    timers.extend(bundle.get(_BUNDLE_TIMER) for bundle in bundles)
    if not all(isinstance(t, (int, float)) and t > 1 for t in timers):
        return 0
    return min(300, min(timers) - 1)


_store = PlayerCache[dict](_lifetime)
_owned = PlayerCache[frozenset[str]](lambda _: 30)
_wallet = PlayerCache[Wallet](lambda _: 10)


async def shop(session: SessionData) -> dict:
    raw, age = await _store.read(session, storefront.fetch_storefront)
    if not age:
        return raw

    # Only copy the objects containing timers. The offer and item lists are
    # read-only and can be large. Never decrement the shared snapshot itself.
    result = raw.copy()
    for key, name in _PANEL_TIMERS.items():
        if panel := raw.get(key):
            result[key] = {**panel, name: panel[name] - age}
    featured = raw.get("FeaturedBundle") or {}
    if bundles := featured.get("Bundles"):
        result["FeaturedBundle"] = {
            **featured,
            "Bundles": [{**b, _BUNDLE_TIMER: b[_BUNDLE_TIMER] - age} for b in bundles],
        }
    return result


def daily_ready(session: SessionData) -> bool:
    """If both are warm, the regular daily request is already fast and includes ownership."""
    return _store.cached(session) is not None and _owned.cached(session) is not None


async def owned(session: SessionData) -> frozenset[str]:
    ids, _ = await _owned.read(session, storefront.fetch_owned_skin_level_ids)
    return ids


async def wallet(session: SessionData) -> Wallet:
    balance, _ = await _wallet.read(session, storefront.get_wallet)
    return balance
