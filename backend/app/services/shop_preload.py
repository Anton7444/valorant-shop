"""Reuse daily offers from authorized shop and wishlist reads on this worker."""

import time
from collections import OrderedDict
from dataclasses import dataclass

from app.accounts import accounts
from app.models.auth import SessionData
from app.services import store_cache

_DURATION = "SingleItemOffersRemainingDurationInSeconds"
_OFFERS = "SingleItemStoreOffers"


@dataclass
class Rotation:
    puuid: str
    shard: str
    expires: float
    offers: list[dict]


# A snapshot contains only the four raw offers, never credentials, wallet or inventory.
_rotations: OrderedDict[str, Rotation] = OrderedDict()


def forget(sub: str) -> None:
    _rotations.pop(sub, None)


def remember(sub: str | None, session: SessionData, raw: dict) -> None:
    if not sub:
        return
    panel = raw.get("SkinsPanelLayout") or {}
    seconds = panel.get(_DURATION)
    offers = panel.get(_OFFERS)
    if not isinstance(seconds, int) or not 1 < seconds <= 86400:
        return
    if not isinstance(offers, list) or not 1 <= len(offers) <= 4:
        return
    # A link can change while the upstream read is pending.
    account = accounts.get(sub)
    if not account or account["riot_state"] != "linked" or account["puuid"] != session.puuid:
        return
    _rotations[sub] = Rotation(session.puuid, session.shard, time.monotonic() + seconds, offers)
    _rotations.move_to_end(sub)
    if len(_rotations) > store_cache.MAX_PLAYERS:
        _rotations.popitem(last=False)


def preview(session: SessionData) -> dict | None:
    """Only used after normal session validation. Apply the current site flags at read time."""
    if not session.account_sub:
        return None
    rotation = _rotations.get(session.account_sub)
    if not rotation or rotation.puuid != session.puuid or rotation.shard != session.shard:
        return None
    seconds = int(rotation.expires - time.monotonic())
    if seconds <= 1:
        forget(session.account_sub)
        return None
    return {"SkinsPanelLayout": {_OFFERS: rotation.offers, _DURATION: seconds}}
