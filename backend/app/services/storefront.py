import json
import logging
import time
from pathlib import Path

import httpx

from app.models.store import (
    SkinChroma,
    AccessoryOffer,
    AccessoryStoreResponse,
    BundleDetailResponse,
    BundleItem,
    BundleResponse,
    Bundle,
    DailyStoreResponse,
    NightMarketOffer,
    NightMarketResponse,
    CatalogResponse,
    CatalogSkin,
    InventoryResponse,
    OwnedSkin,
    SkinLevel,
    SkinOffer,
    Wallet,
)
from app.services import asset_cache
from app.services.knife_prices import knife_price
from app.services.asset_cache import (
    CLIENT_PLATFORM,
    get_bundle_info_ensured,
    get_client_version,
    get_content_tier,
    get_item_ensured,
    get_skin_ensured,
    get_skin_video,
    ITEM_TYPE_BUDDY,
    ITEM_TYPE_PLAYER_CARD,
    ITEM_TYPE_SKIN,
    ITEM_TYPE_SPRAY,
    ITEM_TYPE_TITLE,
    ITEM_TYPE_SKIN_VARIANT,
)

SKIN_ITEM_TYPES = {ITEM_TYPE_SKIN, ITEM_TYPE_SKIN_VARIANT}

logger = logging.getLogger(__name__)

VP_CURRENCY_ID = "85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741"
RADIANITE_CURRENCY_ID = "e59aa87c-4cbf-517a-5983-6e81511be9b7"
KINGDOM_CREDITS_CURRENCY_ID = "85ca954a-41f2-ce94-9b45-8ca3dd39a00d"


def _riot_headers(access_token: str, entitlements_token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {access_token}",
        "X-Riot-Entitlements-JWT": entitlements_token,
        "X-Riot-ClientPlatform": CLIENT_PLATFORM,
        "X-Riot-ClientVersion": get_client_version(),
        "Content-Type": "application/json",
    }


async def fetch_storefront(
    access_token: str, entitlements_token: str, puuid: str, shard: str
) -> dict:
    """Fetch raw storefront JSON from Riot's API."""
    url = f"https://pd.{shard}.a.pvp.net/store/v3/storefront/{puuid}"
    logger.info("Fetching storefront: %s (version=%s)", url, get_client_version())
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(
            url, headers=_riot_headers(access_token, entitlements_token), json={},
        )
        if not resp.is_success:
            logger.error(
                "Storefront request failed: %s %s — body: %s",
                resp.status_code, resp.reason_phrase, resp.text[:500],
            )
            resp.raise_for_status()
        return resp.json()


def _build_chromas(skin: dict | None) -> list[SkinChroma]:
    return [
        SkinChroma(
            uuid=c["uuid"],
            name=c["name"],
            display_icon=c["icon"],
            swatch=c["swatch"],
            video_url=c["video"],
        )
        for c in (skin or {}).get("chromas", [])
    ]


def _build_levels(skin: dict, *lookup_uuids: str) -> list[SkinLevel]:
    """Build a skin's selectable levels (with demo videos where Riot has them)."""
    raw_levels = skin.get("levels")
    if raw_levels:
        return [
            SkinLevel(
                uuid=level["uuid"],
                level_number=index,
                display_icon=level.get("displayIcon") or skin.get("displayIcon", "") or "",
                video_url=level.get("streamedVideo") or None,
            )
            for index, level in enumerate(raw_levels, start=1)
        ]
    # Chroma (color variant) rather than a skin with nested levels -- treat it
    # as a single "level" using its own video.
    return [
        SkinLevel(
            uuid=skin["uuid"],
            level_number=1,
            display_icon=skin.get("displayIcon", "") or "",
            video_url=get_skin_video(*lookup_uuids, skin["uuid"]),
        )
    ]


async def _resolve_skin_offer(offer: dict, owned_ids: frozenset[str] = frozenset()) -> SkinOffer | None:
    """Resolve a single store offer dict into a SkinOffer model."""
    offer_id = offer.get("OfferID", "")
    cost = offer.get("Cost", {}).get(VP_CURRENCY_ID, 0)

    # The offer ID itself may be a skin level UUID
    item_uuid = offer_id
    # Also check Rewards for the actual item ID
    rewards = offer.get("Rewards", [])
    if rewards:
        item_uuid = rewards[0].get("ItemID", offer_id)

    skin = await get_skin_ensured(item_uuid) or await get_skin_ensured(offer_id)
    if not skin:
        logger.warning("Unknown skin UUID: %s (offer %s)", item_uuid, offer_id)
        return SkinOffer(
            uuid=offer_id,
            name="Unknown Skin",
            display_icon="",
            content_tier_uuid="",
            content_tier_name="Unknown",
            content_tier_color="",
            cost=cost,
        )

    tier_uuid = skin.get("contentTierUuid", "")
    tier = get_content_tier(tier_uuid)
    tier_name = tier["name"] if tier else "Unknown"
    tier_color = tier["highlight_color"] if tier else ""

    levels = _build_levels(skin, item_uuid, offer_id)

    candidate_ids = {offer_id.lower(), item_uuid.lower(), skin["uuid"].lower()}
    candidate_ids.update(level.uuid.lower() for level in levels)

    return SkinOffer(
        owned=bool(candidate_ids & owned_ids),
        uuid=skin["uuid"],
        name=skin.get("displayName", "Unknown"),
        display_icon=skin.get("displayIcon", "") or "",
        alt_icons=skin.get("altIcons", []),
        chromas=_build_chromas(skin),
        content_tier_uuid=tier_uuid,
        content_tier_name=tier_name,
        content_tier_color=tier_color,
        cost=cost,
        levels=levels,
        background=asset_cache.get_skin_background(skin),
    )


async def get_daily_store(raw_storefront: dict, owned_ids: frozenset[str] = frozenset()) -> DailyStoreResponse:
    """Parse the daily store from raw storefront data."""
    panel = raw_storefront.get("SkinsPanelLayout", {})
    raw_offers = panel.get("SingleItemStoreOffers", [])
    seconds_remaining = panel.get("SingleItemOffersRemainingDurationInSeconds", 0)

    offers: list[SkinOffer] = []
    for raw_offer in raw_offers:
        skin_offer = await _resolve_skin_offer(raw_offer, owned_ids)
        if skin_offer:
            offers.append(skin_offer)

    return DailyStoreResponse(offers=offers, seconds_remaining=seconds_remaining)


async def get_night_market(raw_storefront: dict, owned_ids: frozenset[str] = frozenset()) -> NightMarketResponse:
    """Parse the Night Market (BonusStore): six skins with a personal discount. Empty when it is not open."""
    bonus = raw_storefront.get("BonusStore") or {}
    seconds_remaining = bonus.get("BonusStoreRemainingDurationInSeconds", 0)

    offers: list[NightMarketOffer] = []
    for raw in bonus.get("BonusStoreOffers", []):
        offer = raw.get("Offer", {})
        skin_offer = await _resolve_skin_offer(offer, owned_ids)
        if not skin_offer:
            continue
        offers.append(NightMarketOffer(
            **skin_offer.model_dump(),
            discounted_cost=(raw.get("DiscountCosts") or {}).get(VP_CURRENCY_ID, 0),
            discount_percent=int(raw.get("DiscountPercent", 0) or 0),
        ))

    return NightMarketResponse(offers=offers, seconds_remaining=seconds_remaining if offers else 0)


ACCESSORY_TYPE_NAMES = {
    ITEM_TYPE_SPRAY: "spray",
    ITEM_TYPE_BUDDY: "buddy",
    ITEM_TYPE_PLAYER_CARD: "card",
    ITEM_TYPE_TITLE: "title",
}


async def get_accessory_store(raw_storefront: dict) -> AccessoryStoreResponse:
    """Parse the weekly accessory store (sprays, buddies, cards, titles; paid in Kingdom Credits)."""
    panel = raw_storefront.get("AccessoryStore", {})
    seconds_remaining = panel.get("AccessoryStoreRemainingDurationInSeconds", 0)

    offers: list[AccessoryOffer] = []
    for raw in panel.get("AccessoryStoreOffers", []):
        offer = raw.get("Offer", {})
        reward = (offer.get("Rewards") or [{}])[0]
        item_type_id = reward.get("ItemTypeID", "")
        item_uuid = reward.get("ItemID", "")
        item = await get_item_ensured(item_type_id, item_uuid) if item_uuid else None
        if not item:
            logger.warning("Unknown accessory: uuid=%s item_type=%s", item_uuid, item_type_id)
        cost = next(iter((offer.get("Cost") or {}).values()), 0)
        offers.append(AccessoryOffer(
            uuid=item_uuid,
            item_type=ACCESSORY_TYPE_NAMES.get(item_type_id.lower(), "other"),
            name=item["displayName"] if item else "Unknown",
            display_icon=(item.get("displayIcon", "") if item else "") or "",
            animation=(item.get("animation", "") if item else "") or "",
            cost=cost,
        ))

    return AccessoryStoreResponse(offers=offers, seconds_remaining=seconds_remaining)


# The featured bundle is the same for every player but Riot only serves it to a
# signed-in player, so remember the last one a signed-in player loaded and let
# anyone view it. Kept in memory and mirrored to a file so it survives a restart.
_BUNDLE_CACHE_FILE = Path("/tmp/featured_bundle.json")
_bundle_cache: list[dict] | None = None  # [{"expires_at": epoch seconds, "bundle": {...}}]


def _remember_bundles(response: BundleResponse) -> None:
    global _bundle_cache
    now = time.time()
    # Each bundle has its own countdown, so keep each one's own expiry.
    entries = [
        {"expires_at": now + b.duration_remaining_secs, "bundle": b.model_dump()}
        for b in response.bundles
        if b.duration_remaining_secs > 0
    ]
    if not entries:
        return
    _bundle_cache = entries
    try:
        _BUNDLE_CACHE_FILE.write_text(json.dumps(entries))
    except OSError:
        logger.warning("Could not persist featured bundle cache", exc_info=True)


def get_public_bundle() -> BundleResponse:
    """Last known featured bundles that haven't expired yet."""
    global _bundle_cache
    if _bundle_cache is None:
        try:
            _bundle_cache = json.loads(_BUNDLE_CACHE_FILE.read_text())
        except (OSError, ValueError):
            return BundleResponse(bundles=[])
    now = time.time()
    bundles: list[Bundle] = []
    try:
        for entry in _bundle_cache:
            remaining = int(entry["expires_at"] - now)
            if remaining <= 0:
                continue
            bundle = Bundle(**entry["bundle"])
            bundle.duration_remaining_secs = remaining
            bundles.append(bundle)
    except (KeyError, TypeError, ValueError):
        # Cache written in an older format; ignore it.
        _bundle_cache = []
        return BundleResponse(bundles=[])
    return BundleResponse(bundles=bundles)


async def get_featured_bundle(raw_storefront: dict) -> BundleResponse:
    """Parse featured bundles from raw storefront data."""
    featured = raw_storefront.get("FeaturedBundle", {})
    raw_bundles = featured.get("Bundles", [])

    bundles: list[Bundle] = []
    for raw_bundle in raw_bundles:
        bundle_uuid = raw_bundle.get("DataAssetID", "")
        bundle_info = await get_bundle_info_ensured(bundle_uuid)
        if not bundle_info:
            logger.warning("Unknown bundle UUID: %s", bundle_uuid)
        bundle_name = bundle_info["displayName"] if bundle_info else "Unknown Bundle"
        bundle_icon = (bundle_info.get("displayIcon", "") if bundle_info else "") or None

        duration = raw_bundle.get("DurationRemainingInSeconds", 0)

        items: list[BundleItem] = []
        total_base = 0
        total_discounted = 0

        for raw_item in raw_bundle.get("Items", []):
            raw_item_ref = raw_item.get("Item", {})
            item_uuid = raw_item_ref.get("ItemID", "")
            item_type_id = raw_item_ref.get("ItemTypeID", "")
            base_price = raw_item.get("BasePrice", 0)
            discounted_price = raw_item.get("DiscountedPrice", base_price)
            discount_pct = raw_item.get("DiscountPercent", 0.0)

            item = await get_item_ensured(item_type_id, item_uuid)
            if not item:
                logger.warning(
                    "Unknown bundle item: uuid=%s item_type=%s (bundle %s)",
                    item_uuid, item_type_id, bundle_uuid,
                )
            item_name = item["displayName"] if item else "Unknown"
            item_icon = (item.get("displayIcon", "") if item else "") or ""

            items.append(BundleItem(
                uuid=item_uuid,
                name=item_name,
                display_icon=item_icon,
                animation=(item.get("animation", "") if item else "") or "",
                alt_icons=(item.get("altIcons", []) if item else []),
                chromas=_build_chromas(item),
                base_price=base_price,
                discounted_price=discounted_price,
                discount_percent=discount_pct,
                levels=_build_levels(item, item_uuid) if item and item_type_id.lower() in SKIN_ITEM_TYPES else [],
            ))

            total_base += base_price
            total_discounted += discounted_price

        bundles.append(Bundle(
            uuid=bundle_uuid,
            name=bundle_name,
            display_icon=bundle_icon,
            items=items,
            total_base_price=total_base,
            total_discounted_price=total_discounted,
            duration_remaining_secs=duration,
        ))

    response = BundleResponse(bundles=bundles)
    _remember_bundles(response)
    return response


async def fetch_owned_skin_level_ids(
    access_token: str, entitlements_token: str, puuid: str, shard: str, item_type: str = ITEM_TYPE_SKIN
) -> frozenset[str]:
    """Fetch the UUIDs of every skin level (or, with `item_type`, colour variant) the player owns (lowercased)."""
    url = f"https://pd.{shard}.a.pvp.net/store/v1/entitlements/{puuid}/{item_type}"
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.get(url, headers=_riot_headers(access_token, entitlements_token))
        if not resp.is_success:
            logger.error(
                "Entitlements request failed: %s %s — body: %s",
                resp.status_code, resp.reason_phrase, resp.text[:500],
            )
            resp.raise_for_status()
        data = resp.json()
    return frozenset(e.get("ItemID", "").lower() for e in data.get("Entitlements", []))


class PriceIndex:
    """Store prices from Riot's offers list: item id (skin level / variant) -> VP or RP."""

    def __init__(self, vp: dict[str, int], rp: dict[str, int]) -> None:
        self.vp = vp
        self.rp = rp


_PRICE_TTL = 6 * 3600
_prices: dict[str, tuple[float, PriceIndex]] = {}


async def fetch_price_index(access_token: str, entitlements_token: str, shard: str) -> PriceIndex | None:
    """Riot's list of everything sold in the store with its price (knives included). Cached for hours."""
    cached = _prices.get(shard)
    if cached and time.monotonic() - cached[0] < _PRICE_TTL:
        return cached[1]
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.get(
                f"https://pd.{shard}.a.pvp.net/store/v1/offers/", headers=_riot_headers(access_token, entitlements_token)
            )
            resp.raise_for_status()
            offers = resp.json().get("Offers", [])
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("Store price list unavailable: %s", exc)
        return cached[1] if cached else None
    vp: dict[str, int] = {}
    rp: dict[str, int] = {}
    for offer in offers:
        cost = offer.get("Cost") or {}
        for reward in offer.get("Rewards") or []:
            item = str(reward.get("ItemID", "")).lower()
            if not item:
                continue
            if cost.get(VP_CURRENCY_ID):
                vp[item] = int(cost[VP_CURRENCY_ID])
            if cost.get(RADIANITE_CURRENCY_ID):
                rp[item] = int(cost[RADIANITE_CURRENCY_ID])
    logger.info("store price list: %d offers, %d VP prices, %d RP prices", len(offers), len(vp), len(rp))
    index = PriceIndex(vp, rp)
    _prices[shard] = (time.monotonic(), index)
    return index


# Typical VP price of a non-melee skin by edition, for skins that are no longer sold (so have no offer).
_EDITION_VP = {"select": 875, "deluxe": 1275, "premium": 1775, "exclusive": 2175, "ultra": 2475}
# Knives cost more than guns of the same edition, and Riot's data tags every knife "Exclusive", so a knife
# is priced from the wiki list (knife_prices.py). A knife missing there is guessed at the usual Exclusive knife price.
_USUAL_KNIFE_VP = 4350


def edition_price(tier_name: str, weapon: str, name: str = "") -> int:
    """A skin's price when the shop price list has none: the wiki price for knives, otherwise the edition's usual price."""
    if weapon == "Melee":
        return knife_price(name) or _USUAL_KNIFE_VP
    return _EDITION_VP.get(tier_name.lower().split()[0], 0) if tier_name else 0


async def get_inventory(
    owned_ids: frozenset[str], prices: PriceIndex | None = None, owned_variant_ids: frozenset[str] = frozenset()
) -> InventoryResponse:
    """Resolve owned skin level UUIDs into unique owned skins."""
    skins: dict[str, OwnedSkin] = {}
    for level_id in owned_ids:
        skin = await get_skin_ensured(level_id)
        if not skin or skin["uuid"] in skins:
            continue
        tier_uuid = skin.get("contentTierUuid", "")
        # Standard / default weapon skins have no content tier; hide them.
        if not tier_uuid:
            continue
        tier = get_content_tier(tier_uuid)
        skins[skin["uuid"]] = OwnedSkin(
            uuid=skin["uuid"],
            name=skin.get("displayName", "Unknown"),
            display_icon=skin.get("displayIcon", "") or "",
            alt_icons=skin.get("altIcons", []),
            chromas=_build_chromas(skin),
            content_tier_uuid=tier_uuid,
            content_tier_name=tier["name"] if tier else "Unknown",
            content_tier_color=tier["highlight_color"] if tier else "",
            weapon=asset_cache.get_skin_weapon(skin["uuid"]),
            levels=[
                SkinLevel(
                    uuid=level["uuid"],
                    level_number=index,
                    display_icon=level.get("displayIcon") or skin.get("displayIcon", "") or "",
                    video_url=level.get("streamedVideo") or None,
                )
                for index, level in enumerate(skin.get("levels") or [], start=1)
            ],
        )
    owned = sorted(skins.values(), key=lambda s: s.name.lower())
    weapons = sorted({s.weapon for s in owned if s.weapon}, key=weapon_rank)
    value_vp = rp_used = None
    estimated = unpriced = 0
    if prices is not None:
        value_vp = 0
        for skin in owned:
            ids = [lv.uuid.lower() for lv in skin.levels] + [skin.uuid.lower()]
            price = next((prices.vp[i] for i in ids if i in prices.vp), 0)
            if not price:
                price = edition_price(skin.content_tier_name, skin.weapon, skin.name)
                listed = skin.weapon == "Melee" and knife_price(skin.name) is not None
                estimated += 1 if price and not listed else 0
            if not price:
                unpriced += 1
            value_vp += price
        rp_used = sum(prices.rp.get(i, 0) for i in owned_ids) + sum(prices.rp.get(i, 0) for i in owned_variant_ids)
    return InventoryResponse(
        skins=owned, weapons=weapons, value_vp=value_vp, rp_used=rp_used,
        estimated_count=estimated, unpriced_count=unpriced,
    )


def weapon_rank(name: str) -> tuple[int, int, str]:
    """Cheapest weapon first (the free Classic leads); melee has no shop price
    and goes last."""
    return (1 if name == "Melee" else 0, asset_cache.get_weapon_cost(name), name)


def get_bundle_detail(uuid: str) -> BundleDetailResponse | None:
    """One bundle with the full data of its skins (levels, colours, videos), like the catalog."""
    entry = next((b for b in asset_cache.all_bundles() if b["uuid"] == uuid.lower()), None)
    if entry is None:
        return None
    wanted = set(entry["items"])
    skins = [s for s in get_catalog().skins if s.uuid in wanted]
    # Prices: the store price list (what anyone signed in loaded in the last hours) where it has the skin,
    # otherwise the usual price of its edition: fixed for Select / Deluxe / Premium (Riot's own price-tier
    # page), and the usual 2,175 / 2,475 for Exclusive / Ultra weapons, which Riot lists as "varies" (an estimate).
    # Knives are priced from the wiki list by name (an estimate only for a knife missing from it).
    known: dict[str, int] = {}
    for _, index in _prices.values():
        known.update(index.vp)
    fixed = {"select": 875, "deluxe": 1275, "premium": 1775}
    usual = {"exclusive": 2175, "ultra": 2475}
    for skin in skins:
        ids = [lv.uuid.lower() for lv in skin.levels] + [skin.uuid.lower()]
        price = next((known[i] for i in ids if i in known), None)
        edition = skin.content_tier_name.lower().split()[0] if skin.content_tier_name else ""
        if price is None and skin.weapon:
            if skin.weapon == "Melee":
                price = knife_price(skin.name)
                if price is None:
                    price = _USUAL_KNIFE_VP
                    skin.price_estimated = True
            else:
                price = fixed.get(edition)
                if price is None:
                    price = usual.get(edition)
                    skin.price_estimated = price is not None
        skin.price = price
    prices = [s.price for s in skins if s.price is not None]
    return BundleDetailResponse(
        total_price=sum(prices) if prices else None,
        all_priced=bool(skins) and len(prices) == len(skins),
        total_estimated=any(s.price_estimated for s in skins),
        uuid=entry["uuid"], name=entry["name"], sub_text=entry["sub_text"], description=entry["description"],
        image=entry["image"], promo=entry["promo"], skins=skins, accessories=entry["accessories"],
    )


def get_catalog() -> CatalogResponse:
    """Every skin that has a content tier, whether or not the player owns it."""
    skins: list[CatalogSkin] = []
    for skin in asset_cache.all_skins():
        tier_uuid = skin.get("contentTierUuid", "")
        if not tier_uuid:
            continue
        tier = get_content_tier(tier_uuid)
        skins.append(
            CatalogSkin(
                uuid=skin["uuid"],
                name=skin.get("displayName", "Unknown"),
                display_icon=skin.get("displayIcon", "") or "",
                alt_icons=skin.get("altIcons", []),
                chromas=_build_chromas(skin),
                content_tier_uuid=tier_uuid,
                content_tier_name=tier["name"] if tier else "Unknown",
                content_tier_color=tier["highlight_color"] if tier else "",
                weapon=asset_cache.get_skin_weapon(skin["uuid"]),
                levels=[
                    SkinLevel(
                        uuid=level["uuid"],
                        level_number=index,
                        display_icon=level.get("displayIcon") or skin.get("displayIcon", "") or "",
                        video_url=level.get("streamedVideo") or None,
                    )
                    for index, level in enumerate(skin.get("levels") or [], start=1)
                ],
            )
        )
    skins.sort(key=lambda s: (weapon_rank(s.weapon), s.name.lower()))
    weapons = sorted({s.weapon for s in skins if s.weapon}, key=weapon_rank)
    return CatalogResponse(skins=skins, weapons=weapons)


async def get_wallet(
    access_token: str, entitlements_token: str, puuid: str, shard: str
) -> Wallet:
    """Fetch VP and Radianite balance."""
    url = f"https://pd.{shard}.a.pvp.net/store/v1/wallet/{puuid}"
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.get(url, headers=_riot_headers(access_token, entitlements_token))
        if not resp.is_success:
            logger.error(
                "Wallet request failed: %s %s — body: %s",
                resp.status_code, resp.reason_phrase, resp.text[:500],
            )
            resp.raise_for_status()
        data = resp.json()

    balances = data.get("Balances", {})
    return Wallet(
        valorant_points=balances.get(VP_CURRENCY_ID, 0),
        radianite_points=balances.get(RADIANITE_CURRENCY_ID, 0),
        kingdom_credits=balances.get(KINGDOM_CREDITS_CURRENCY_ID, 0),
    )
