"""Optional store tweak, switched on and off site-wide by the owner (site flag "swap"): the skins of the
daily store are replaced by picks from a fixed pool, a different pick per player and store rotation."""

import random

from app.models.store import DailyStoreResponse
from app.services import asset_cache, storefront

FLAG = "swap"

# Collections (English name prefixes) named by players and outlets as the weakest, and single skins.
_COLLECTIONS = (
    "Smite", "Elderflame", "Winterwunderland", "Rupture",
    # widely named in "worst skins" lists (GameRiv, EarlyGame, DOT Esports, pro players)
    "Minima", "Spline", "Undercity", "Horizon", "Silvanus", "Sensation", "Avalanche", "Nebula", "Aristocrat", "Galleria",
    # whole collections that players call weak across the board
    "Schema", "Prism", "Infinity", "POLYfrog",
)
_SINGLES: set[str] = set()
# "Prism II" / "Prism III" are other collections
_EXCLUDED_PREFIXES = ("prism ii",)

_pool_cache: tuple[int, list[dict]] | None = None


def _pool() -> list[dict]:
    global _pool_cache
    skins = asset_cache.all_skins()
    if _pool_cache and _pool_cache[0] == len(skins):
        return _pool_cache[1]
    picks = []
    for skin in skins:
        name = (skin.get("displayName") or "").strip()
        lower = name.lower()
        if not skin.get("contentTierUuid") or not skin.get("displayIcon"):
            continue
        if asset_cache.get_skin_weapon(skin["uuid"]) in ("", "Melee"):
            continue
        if lower.startswith(_EXCLUDED_PREFIXES):
            continue
        if lower in _SINGLES or any(lower.startswith(c.lower() + " ") for c in _COLLECTIONS):
            picks.append(skin)
    picks.sort(key=lambda s: s["uuid"])
    _pool_cache = (len(skins), picks)
    return picks


def _cost(offer, known: dict[str, int]) -> int:
    ids = [lv.uuid.lower() for lv in offer.levels] + [offer.uuid.lower()]
    store = next((known[i] for i in ids if i in known), None)
    edition = offer.content_tier_name.lower().split()[0] if offer.content_tier_name else ""
    return store or storefront._FIXED_EDITION_VP.get(edition) or storefront._USUAL_EDITION_VP.get(edition) or 0


async def apply(resp: DailyStoreResponse, puuid: str, owned_ids: frozenset[str]) -> DailyStoreResponse:
    """The same response with every offer replaced; unchanged when the pool is empty."""
    pool = _pool()
    if not pool or not resp.offers:
        return resp
    rng = random.Random(f"{puuid}|{'|'.join(sorted(o.uuid for o in resp.offers))}")
    chosen = rng.sample(pool, min(len(resp.offers), len(pool)))
    while len(chosen) < len(resp.offers):
        chosen.append(rng.choice(pool))
    known = storefront.known_store_prices()
    offers = []
    for skin in chosen:
        offer = await storefront._resolve_skin_offer({"OfferID": skin["uuid"], "Cost": {}}, owned_ids)
        if offer is None:
            continue
        offers.append(offer.model_copy(update={"cost": _cost(offer, known)}))
    return resp.model_copy(update={"offers": offers}) if offers else resp
