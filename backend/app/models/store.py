from pydantic import BaseModel


class SkinLevel(BaseModel):
    uuid: str
    level_number: int
    display_icon: str
    video_url: str | None = None


class SkinChroma(BaseModel):
    uuid: str
    name: str
    display_icon: str  # full render of this colour
    swatch: str = ""  # small colour chip
    video_url: str | None = None


class SkinOffer(BaseModel):
    uuid: str
    name: str
    display_icon: str
    content_tier_uuid: str
    content_tier_name: str
    content_tier_color: str
    cost: int
    levels: list[SkinLevel] = []
    owned: bool = False
    alt_icons: list[str] = []
    chromas: list[SkinChroma] = []
    background: str = ""  # wallpaper / collection art for the card backdrop


class OwnedSkin(BaseModel):
    uuid: str
    name: str
    display_icon: str
    content_tier_uuid: str
    content_tier_name: str
    content_tier_color: str
    levels: list[SkinLevel] = []
    weapon: str = ""
    alt_icons: list[str] = []
    chromas: list[SkinChroma] = []


class CatalogSkin(OwnedSkin):
    price: int | None = None  # VP, only filled in on a bundle's page; None when it is not known
    price_estimated: bool = False  # True when `price` is the usual price of its edition, not a store price


class CatalogResponse(BaseModel):
    skins: list[CatalogSkin]
    weapons: list[str]


class Fund(BaseModel):
    title: str  # as Tencent names the currency
    value: int


class CollectionItem(BaseModel):
    name: str
    icon: str


class Collection(BaseModel):
    key: str  # card | spray | charm | totem | title
    items: list[CollectionItem]


class CnBundle(BaseModel):
    id: str
    name: str
    image: str
    price: int | None = None
    tag: str = ""
    owned: bool = False
    items: list[CollectionItem] = []


class CnBundleStoreResponse(BaseModel):
    bundles: list[CnBundle]


class InventoryResponse(BaseModel):
    skins: list[OwnedSkin]
    weapons: list[str] = []
    # What the collection cost in the store. None when Riot's price list could not be read.
    value_vp: int | None = None
    rp_used: int | None = None
    estimated_count: int = 0  # skins priced from their edition (no store price any more)
    unpriced_count: int = 0  # skins with no price at all (e.g. knives no longer sold)
    collections: list[Collection] = []  # Tencent mobile only: everything owned besides skins


class BundleItem(BaseModel):
    uuid: str
    name: str
    display_icon: str
    animation: str = ""  # animated GIF version (some sprays)
    base_price: int
    discounted_price: int
    discount_percent: float
    levels: list[SkinLevel] = []
    alt_icons: list[str] = []
    chromas: list[SkinChroma] = []


class Bundle(BaseModel):
    uuid: str
    name: str
    display_icon: str | None = None
    items: list[BundleItem]
    total_base_price: int
    total_discounted_price: int
    duration_remaining_secs: int


class Wallet(BaseModel):
    valorant_points: int
    radianite_points: int
    kingdom_credits: int = 0


class DailyStoreResponse(BaseModel):
    link_id: str | None = None
    preview: bool = False
    offers: list[SkinOffer]
    seconds_remaining: int


class NightMarketOffer(SkinOffer):
    # `cost` is the regular price; the Night Market sells it for `discounted_cost`.
    discounted_cost: int = 0
    discount_percent: int = 0


class NightMarketResponse(BaseModel):
    offers: list[NightMarketOffer]
    seconds_remaining: int


class BundleResponse(BaseModel):
    bundles: list[Bundle]


class AccessoryOffer(BaseModel):
    uuid: str
    item_type: str  # "spray" | "buddy" | "card" | "title" | "other"
    name: str
    display_icon: str = ""
    animation: str = ""  # animated GIF version (some sprays)
    cost: int


class AccessoryStoreResponse(BaseModel):
    offers: list[AccessoryOffer]
    seconds_remaining: int


class BundleHistoryItem(BaseModel):
    uuid: str
    name: str
    display_icon: str = ""
    weapon: str = ""


class BundleAccessory(BaseModel):
    uuid: str
    name: str
    kind: str  # spray | buddy | card | title
    display_icon: str = ""
    animation: str = ""


class BundleHistoryEntry(BaseModel):
    uuid: str
    name: str
    sub_text: str = ""
    image: str = ""
    capsule: bool = False  # VCT team capsules and similar: many, and less interesting
    items: list[BundleHistoryItem] = []
    accessories: list[BundleAccessory] = []


class BundleHistoryResponse(BaseModel):
    bundles: list[BundleHistoryEntry]


class BundleDetailResponse(BaseModel):
    uuid: str
    name: str
    sub_text: str = ""
    description: str = ""
    image: str = ""
    promo: str = ""
    skins: list[CatalogSkin] = []
    accessories: list[BundleAccessory] = []
    total_price: int | None = None  # sum of the known skin prices
    all_priced: bool = False  # whether every skin has a price (so the total is complete)
    total_estimated: bool = False  # whether some of the prices in the total are estimates
