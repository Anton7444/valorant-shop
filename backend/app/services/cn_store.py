"""China (Tencent / 掌上无畏契约) store client.

Ports the daily shop and account flows used by Tencent's official Palm
Valorant app (`app.mval.qq.com`):

1. Refresh client ticket (`ct`) and web ticket (`wt` -> `tid` cookie) via
   `POST /go/auth/refresh_client_ticket`.
2. Request temporary client ticket via `POST /go/auth/get_client_tmp_ticket`.
3. Refresh third-party `access_token` via `POST /go/auth/refresh_third_token`.
4. Read bound role info via `POST /go/auth/bind_relation_list` and
   `POST /go/account/get_main_role_raw`.
5. Fetch store sections via `POST /go/mlol_store/agame/user_store` and
   enrich offers through `asset_cache` so CN cards share the exact same
   chromas, preview videos, backgrounds, tiers, and localization as
   International accounts.
"""

import asyncio
import json
import logging
import re
import time
from dataclasses import dataclass

import httpx

from app.models.profile import IdentityResponse, MatchesResponse, MatchSummary, ProfileResponse
from app.models.store import (
    AccessoryOffer,
    AccessoryStoreResponse,
    BundleResponse,
    DailyStoreResponse,
    InventoryResponse,
    NightMarketOffer,
    NightMarketResponse,
    OwnedSkin,
    SkinOffer,
)
from app.services import asset_cache, storefront

logger = logging.getLogger(__name__)

CN_API_BASE = "https://app.mval.qq.com"
CN_COOKIE_DOMAIN = "app.mval.qq.com"
CN_COMMON_PARAMS = {"source_game_zone": "agame", "game_zone": "agame"}
CN_USER_AGENT = (
    "mval/2.6.0.10062 Channel/5 Mozilla/5.0 "
    "(Linux; Android 16; wv) AppleWebKit/537.36"
)

# Match standard Riot UUIDs if embedded in Tencent item IDs or image URLs.
_UUID_RE = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE
)

# Fallback Tencent quality keys -> standard Valorant content tier name & hex color
# (matches valorant-api.com content tier names without " Edition" suffix).
CN_QUALITY_MAP: dict[str, tuple[str, str]] = {
    "blue": ("Select", "5a9fe2"),
    "green": ("Deluxe", "009587"),
    "purple": ("Premium", "d1548d"),
    "orange": ("Exclusive", "f5955b"),
    "yellow": ("Ultra", "fad663"),
}

# Short-lived per-player cache for raw `user_store` sections so /daily,
# /accessories, /nightmarket, and /bundle share one upstream request.
_STORE_CACHE_TTL = 60.0
_store_cache: dict[str, tuple[float, list[dict]]] = {}

# Lazily loaded Simplified Chinese skin name -> parent skin UUID map.
_zh_cn_lock = asyncio.Lock()
_zh_cn_name_to_uuid: dict[str, str] | None = None


class CNAuthError(Exception):
    """Raised when CN cookies are missing required fields or rejected."""


class CNStoreError(Exception):
    """Raised when the CN store API returns an error or unexpected payload."""


@dataclass
class CNAuthResult:
    puuid: str
    nickname: str
    cookies: dict[str, str]
    access_token: str


def parse_cookie(cookie: str) -> dict[str, str]:
    """Parse a raw Cookie header string into a dict."""
    result: dict[str, str] = {}
    for item in cookie.split(";"):
        item = item.strip()
        if "=" in item:
            key, value = item.split("=", 1)
            key = key.strip()
            value = value.strip()
            if key:
                result[key] = value
    return result


def _decode_json(text: str) -> dict:
    """Decode JSON, tolerating duplicate concatenated JSON objects from Tencent APIs."""
    text = text.strip()
    if not text:
        return {}
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        decoder = json.JSONDecoder()
        parsed, _ = decoder.raw_decode(text)
    return parsed if isinstance(parsed, dict) else {}


def _build_client(cookies: dict[str, str]) -> httpx.AsyncClient:
    """Create an async client configured with 掌上无畏契约 headers and cookies."""
    # `ct` is passed in request JSON bodies, not as an HTTP cookie.
    jar = httpx.Cookies()
    for name, value in cookies.items():
        if name == "ct" or not value:
            continue
        jar.set(name, value, domain=CN_COOKIE_DOMAIN, path="/")
    return httpx.AsyncClient(
        base_url=CN_API_BASE,
        timeout=20.0,
        headers={
            "User-Agent": CN_USER_AGENT,
            "Accept-Encoding": "gzip",
            "Content-Type": "application/json; charset=utf-8",
        },
        cookies=jar,
    )


def _export_cookies(client: httpx.AsyncClient, original: dict[str, str], ct: str) -> dict[str, str]:
    """Merge updated client cookies back with preserved keys (including `ct`)."""
    merged = dict(original)
    for cookie in client.cookies.jar:
        if cookie.value:
            merged[cookie.name] = cookie.value
    if ct:
        merged["ct"] = ct
    return merged


async def _api_post(client: httpx.AsyncClient, path: str, body: dict | None = None) -> dict:
    resp = await client.post(path, params=CN_COMMON_PARAMS, json=body or {})
    resp.raise_for_status()
    return _decode_json(resp.text)


async def _refresh_web_ticket(
    client: httpx.AsyncClient, ct: str, user_id: str
) -> tuple[str, bool, str]:
    """Exchange old `ct` for a fresh `ct` + `wt` (stored as `tid` cookie)."""
    rct_result = await _api_post(
        client,
        "/go/auth/refresh_client_ticket",
        {
            "config_params": {"lang_type": 0},
            "ct": ct,
            "local_is_new_user": 0,
            "user_id": user_id,
            **CN_COMMON_PARAMS,
        },
    )
    if rct_result.get("result") != 0:
        msg = str(rct_result.get("msg") or rct_result.get("err_msg") or "refresh_client_ticket failed")
        return ct, False, msg

    rct_data = rct_result.get("data") or {}
    ct_info = rct_data.get("ct_info") if isinstance(rct_data.get("ct_info"), dict) else rct_data
    new_ct = str(ct_info.get("ct") or "").strip()
    wt = str(ct_info.get("wt") or "").strip()

    if wt:
        client.cookies.set("tid", wt, domain=CN_COOKIE_DOMAIN, path="/")

    if not new_ct:
        detail = str(
            ct_info.get("errmsg")
            or rct_result.get("msg")
            or rct_result.get("err_msg")
            or "Missing ct in refresh response"
        ).strip()
        return ct, False, detail

    await _api_post(
        client,
        "/go/auth/get_client_tmp_ticket",
        {
            "config_params": {"lang_type": 0},
            "ct": new_ct,
        },
    )
    return new_ct, bool(wt), ""


async def _refresh_third_token(client: httpx.AsyncClient, cookies: dict[str, str]) -> str:
    """Refresh third-party `access_token` using `acctype`/`userId`/`openid`."""
    result = await _api_post(
        client,
        "/go/auth/refresh_third_token",
        {
            "type": cookies.get("acctype", "qc"),
            "uuid": cookies.get("userId", ""),
            "openid": cookies.get("openid", ""),
            **CN_COMMON_PARAMS,
        },
    )
    if result.get("result") == 0:
        token = str((result.get("data") or {}).get("access_token") or "").strip()
        if token:
            client.cookies.set("access_token", token, domain=CN_COOKIE_DOMAIN, path="/")
            return token
    logger.warning(
        "CN refresh_third_token failed: %s",
        result.get("msg") or result.get("err_msg") or "unknown",
    )
    return cookies.get("access_token", "")


def _split_role_name(raw: str) -> tuple[str, str]:
    """Split 'Name#1234' into ('Name', '1234'), or ('Name', '') if no tag."""
    text = (raw or "").strip()
    if "#" in text:
        name, tag = text.split("#", 1)
        return name.strip(), tag.strip()
    return text, ""


def _pick_role_name(obj: object) -> str:
    """Search a Tencent Valorant role dict for the in-game role name (not social nickname)."""
    if not isinstance(obj, dict):
        return ""
    for key in ("role_name", "roleName", "game_name", "gameName", "display_name", "name"):
        val = obj.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return ""


async def _fetch_main_role(client: httpx.AsyncClient) -> dict:
    """Fetch primary bound Valorant CN role from /go/account/get_main_role_raw.

    The API returns `data.list[0]` containing `role_name`, `role_level`,
    `tier_text`, `game_role_id`, `scene`, and optionally `avatar_url`.
    """
    try:
        result = await _api_post(
            client, "/go/account/get_main_role_raw", {"_t": int(time.time())}
        )
        if result.get("result") == 0:
            data = result.get("data") or {}
            roles = data.get("list") or []
            if isinstance(roles, list) and roles and isinstance(roles[0], dict):
                return roles[0]
            for candidate in (
                data.get("role_info"),
                data.get("role"),
                data.get("main_role"),
                data,
            ):
                if isinstance(candidate, dict) and _pick_role_name(candidate):
                    return candidate
        else:
            logger.warning(
                "CN get_main_role_raw returned result=%s msg=%s",
                result.get("result"),
                result.get("msg") or result.get("err_msg"),
            )
    except (httpx.HTTPError, ValueError):
        logger.warning("CN get_main_role_raw failed", exc_info=True)
    return {}


async def _fetch_bind_nickname(client: httpx.AsyncClient) -> str:
    """Fetch the bound Valorant CN in-game role name."""
    role = await _fetch_main_role(client)
    return _pick_role_name(role)


async def authenticate_cn_cookies(cookie_input: str | dict[str, str]) -> CNAuthResult:
    """Validate and refresh CN cookies following the 掌上无畏契约 login flow."""
    cookies = parse_cookie(cookie_input) if isinstance(cookie_input, str) else dict(cookie_input)
    ct = cookies.get("ct", "").strip()
    if not ct:
        raise CNAuthError(
            "Missing required 'ct' field in cookies. Copy the full 掌上无畏契约 cookie including ct."
        )

    user_id = cookies.get("userId", "").strip()
    async with _build_client(cookies) as client:
        new_ct, ok, reason = await _refresh_web_ticket(client, ct, user_id)
        if not ok:
            raise CNAuthError(f"CN ticket refresh failed: {reason}")

        access_token = await _refresh_third_token(client, cookies)
        nickname = await _fetch_bind_nickname(client)
        updated_cookies = _export_cookies(client, cookies, new_ct)

    puuid_seed = user_id or updated_cookies.get("openid") or nickname or "player"
    return CNAuthResult(
        puuid=f"cn:{puuid_seed}",
        nickname=nickname,
        cookies=updated_cookies,
        access_token=access_token or new_ct,
    )


def _section_seconds_remaining(section: dict, now: float) -> int:
    """Extract remaining countdown seconds from a CN store section."""
    for rel_key in ("remaining_seconds", "left_time", "duration_remaining_secs", "remain_time"):
        val = section.get(rel_key)
        if val is not None:
            try:
                return max(0, int(float(val)))
            except (TypeError, ValueError):
                pass
    for ts_key in ("end_ts", "end_time", "expire_ts", "expire_time"):
        val = section.get(ts_key)
        if val is not None:
            try:
                ts = float(val)
                if ts > 1e12:  # milliseconds -> seconds
                    ts /= 1000.0
                if ts > 0:
                    return max(0, int(ts - now))
            except (TypeError, ValueError):
                pass
    return 0


def remaining_seconds(section: dict) -> int:
    return _section_seconds_remaining(section, time.time())


def _extract_sections(result: dict) -> list[dict]:
    if result.get("result") != 0:
        msg = str(result.get("msg") or result.get("err_msg") or "user_store failed")
        raise CNStoreError(msg)
    sections = result.get("data") or []
    if not isinstance(sections, list):
        raise CNStoreError("Unexpected user_store response format")
    return [s for s in sections if isinstance(s, dict)]


def _extract_dailystore(result: dict) -> tuple[list[dict], int]:
    for section in _extract_sections(result):
        if section.get("key") == "dailystore":
            items = section.get("list") or []
            try:
                end_ts = int(section.get("end_ts") or 0)
            except (TypeError, ValueError):
                end_ts = 0
            return list(items), end_ts
    return [], 0


async def fetch_store_sections(
    cookies: dict[str, str], cache_key: str = ""
) -> tuple[list[dict], dict[str, str]]:
    """Fetch all `user_store` sections (cached briefly per player)."""
    now = time.monotonic()
    if cache_key:
        cached = _store_cache.get(cache_key)
        if cached and now < cached[0]:
            return cached[1], dict(cookies)

    current_cookies = dict(cookies)
    async with _build_client(current_cookies) as client:
        result = await _api_post(
            client,
            "/go/mlol_store/agame/user_store",
            {
                "scene": "",
                **CN_COMMON_PARAMS,
            },
        )
        # If the ticket expired, refresh once and retry.
        if result.get("result") != 0 and current_cookies.get("ct"):
            new_ct, ok, _ = await _refresh_web_ticket(
                client, current_cookies["ct"], current_cookies.get("userId", "")
            )
            if ok:
                await _refresh_third_token(client, current_cookies)
                current_cookies = _export_cookies(client, current_cookies, new_ct)
                result = await _api_post(
                    client,
                    "/go/mlol_store/agame/user_store",
                    {
                        "scene": "",
                        **CN_COMMON_PARAMS,
                    },
                )
        else:
            current_cookies = _export_cookies(client, current_cookies, current_cookies.get("ct", ""))

    sections = _extract_sections(result)
    if cache_key and sections:
        _store_cache[cache_key] = (now + _STORE_CACHE_TTL, sections)
        if len(_store_cache) > 256:
            oldest = next(iter(_store_cache))
            _store_cache.pop(oldest, None)
    return sections, current_cookies


async def fetch_daily_store(cookies: dict[str, str]) -> tuple[list[dict], int, dict[str, str]]:
    """Fetch raw CN daily store items, refreshing expired tickets once if needed.

    Returns `(items, end_ts, updated_cookies)`.
    """
    sections, updated_cookies = await fetch_store_sections(cookies)
    for section in sections:
        if section.get("key") == "dailystore":
            items = section.get("list") or []
            try:
                end_ts = int(section.get("end_ts") or 0)
            except (TypeError, ValueError):
                end_ts = 0
            return list(items), end_ts, updated_cookies
    return [], 0, updated_cookies


def _parse_price(raw_price: object) -> int:
    try:
        return int(float(str(raw_price).strip()))
    except (TypeError, ValueError):
        return 0


def _norm_name(name: str) -> str:
    return re.sub(r"\s+", "", name).lower()


async def _ensure_zh_cn_index() -> dict[str, str]:
    global _zh_cn_name_to_uuid
    if _zh_cn_name_to_uuid is not None:
        return _zh_cn_name_to_uuid
    async with _zh_cn_lock:
        if _zh_cn_name_to_uuid is not None:
            return _zh_cn_name_to_uuid
        mapping: dict[str, str] = {}
        try:
            async with httpx.AsyncClient(timeout=20.0) as client:
                resp = await client.get(f"{asset_cache.BASE_URL}/weapons/skins?language=zh-CN")
                resp.raise_for_status()
                for skin in resp.json().get("data", []):
                    uid = str(skin.get("uuid") or "").lower()
                    name = _norm_name(str(skin.get("displayName") or ""))
                    if uid and name:
                        mapping[name] = uid
        except (httpx.HTTPError, ValueError):
            logger.warning("Could not load zh-CN skin index from valorant-api.com", exc_info=True)
        _zh_cn_name_to_uuid = mapping
        return mapping


def _candidate_uuids(item: dict) -> list[str]:
    """Collect any UUIDs embedded in a CN store item's ID or image URL fields."""
    found: list[str] = []
    for key in ("goods_id", "item_id", "skin_id", "level_id", "asset_id", "uuid", "id"):
        val = item.get(key)
        if isinstance(val, str):
            for match in _UUID_RE.findall(val):
                lower = match.lower()
                if lower not in found:
                    found.append(lower)
    for key in ("goods_pic", "bg_image"):
        val = item.get(key)
        if isinstance(val, str):
            for match in _UUID_RE.findall(val):
                lower = match.lower()
                if lower not in found:
                    found.append(lower)
    return found


async def _resolve_cn_skin(item: dict, idx: int) -> SkinOffer:
    """Resolve a raw CN store item into a full `SkinOffer` enriched via `asset_cache`."""
    raw_name = str(item.get("goods_name") or "Unknown Skin")
    goods_pic = str(item.get("goods_pic") or "")
    bg_image = str(item.get("bg_image") or "")
    cost = _parse_price(item.get("rmb_price") or item.get("price") or item.get("cost"))
    quality = str(item.get("quality") or "").lower()

    uuids = _candidate_uuids(item)
    skin: dict | None = None
    matched_uuid = ""

    # 1. Direct UUID match against asset_cache
    for uid in uuids:
        skin = await asset_cache.get_skin_ensured(uid)
        if skin:
            matched_uuid = uid
            break

    # 2. Fallback: match by Simplified Chinese skin name from valorant-api.com
    if not skin and raw_name:
        zh_index = await _ensure_zh_cn_index()
        uid = zh_index.get(_norm_name(raw_name))
        if uid:
            skin = await asset_cache.get_skin_ensured(uid)
            if skin:
                matched_uuid = uid

    if skin:
        tier_uuid = skin.get("contentTierUuid", "")
        tier = asset_cache.get_content_tier(tier_uuid)
        tier_name = tier["name"] if tier else "Unknown"
        tier_color = tier["highlight_color"] if tier else ""
        return SkinOffer(
            uuid=skin["uuid"],
            name=skin.get("displayName", "Unknown"),
            display_icon=skin.get("displayIcon", "") or goods_pic,
            alt_icons=skin.get("altIcons", []),
            chromas=storefront._build_chromas(skin),
            content_tier_uuid=tier_uuid,
            content_tier_name=tier_name,
            content_tier_color=tier_color,
            cost=cost,
            levels=storefront._build_levels(skin, matched_uuid, *uuids),
            background=asset_cache.get_skin_background(skin),
        )

    # Fallback when skin cannot be matched in asset_cache
    tier_name, tier_color = CN_QUALITY_MAP.get(quality, ("Unknown", ""))
    item_id = str(
        item.get("goods_id")
        or item.get("item_id")
        or item.get("id")
        or item.get("uuid")
        or f"cn:{idx}:{raw_name}"
    )
    return SkinOffer(
        uuid=item_id,
        name=raw_name,
        display_icon=goods_pic,
        content_tier_uuid=quality,
        content_tier_name=tier_name,
        content_tier_color=tier_color,
        cost=cost,
        background=bg_image,
    )


async def to_daily_store_response(
    items: list[dict], end_ts: int, now: float | None = None
) -> DailyStoreResponse:
    """Convert raw 掌上无畏契约 `dailystore` items into `DailyStoreResponse`."""
    current_time = time.time() if now is None else now
    seconds_remaining = _section_seconds_remaining({"end_ts": end_ts}, current_time) if end_ts else 0

    offers: list[SkinOffer] = []
    for idx, item in enumerate(items):
        if isinstance(item, dict):
            offers.append(await _resolve_cn_skin(item, idx))

    return DailyStoreResponse(offers=offers, seconds_remaining=seconds_remaining)


def _guess_accessory_type(item: dict) -> str:
    raw = str(item.get("goods_type") or item.get("item_type") or item.get("type") or "").lower()
    if any(k in raw for k in ("spray", "喷漆")):
        return "spray"
    if any(k in raw for k in ("buddy", "charm", "挂坠")):
        return "buddy"
    if any(k in raw for k in ("card", "卡面")):
        return "card"
    if any(k in raw for k in ("title", "称号")):
        return "title"
    return "other"


async def sections_to_accessories(
    sections: list[dict], now: float | None = None
) -> AccessoryStoreResponse:
    """Parse CN accessory store section (sprays, buddies, cards, titles) if present."""
    current_time = time.time() if now is None else now
    for section in sections:
        key = str(section.get("key") or "").lower()
        if any(k in key for k in ("accessory", "kcstore", "kingdom", "ornament")):
            offers: list[AccessoryOffer] = []
            for idx, item in enumerate(section.get("list") or []):
                if not isinstance(item, dict):
                    continue
                uid = str(
                    item.get("goods_id")
                    or item.get("item_id")
                    or item.get("id")
                    or item.get("uuid")
                    or f"cn-acc:{idx}"
                )
                offers.append(
                    AccessoryOffer(
                        uuid=uid,
                        item_type=_guess_accessory_type(item),
                        name=str(item.get("goods_name") or item.get("name") or "Unknown"),
                        display_icon=str(item.get("goods_pic") or item.get("icon") or ""),
                        cost=_parse_price(item.get("kc_price") or item.get("rmb_price") or item.get("price")),
                    )
                )
            return AccessoryStoreResponse(
                offers=offers,
                seconds_remaining=_section_seconds_remaining(section, current_time),
            )
    return AccessoryStoreResponse(offers=[], seconds_remaining=0)


async def sections_to_night_market(
    sections: list[dict], now: float | None = None
) -> NightMarketResponse:
    """Parse CN Night Market section if open."""
    current_time = time.time() if now is None else now
    for section in sections:
        key = str(section.get("key") or "").lower()
        if any(k in key for k in ("nightmarket", "bonusstore", "night_market")):
            offers: list[NightMarketOffer] = []
            for idx, item in enumerate(section.get("list") or []):
                if not isinstance(item, dict):
                    continue
                base = await _resolve_cn_skin(item, idx)
                discounted = _parse_price(
                    item.get("discount_price") or item.get("sale_price") or base.cost
                )
                pct = _parse_price(item.get("discount_percent") or item.get("discount") or 0)
                offers.append(
                    NightMarketOffer(
                        **base.model_dump(),
                        discounted_cost=discounted,
                        discount_percent=pct,
                    )
                )
            return NightMarketResponse(
                offers=offers,
                seconds_remaining=_section_seconds_remaining(section, current_time) if offers else 0,
            )
    return NightMarketResponse(offers=[], seconds_remaining=0)


async def get_cn_identity(cookies: dict[str, str], cached_nickname: str | None = None) -> IdentityResponse:
    """Return CN player identity (real Valorant in-game role name + tag)."""
    raw_name = (cached_nickname or "").strip()
    card_icon: str | None = None
    if cookies:
        async with _build_client(cookies) as client:
            role = await _fetch_main_role(client)
            if role:
                fetched_name = _pick_role_name(role)
                if fetched_name:
                    raw_name = fetched_name
                raw_icon = role.get("avatar_url") or role.get("card_icon")
                if isinstance(raw_icon, str) and raw_icon.strip():
                    card_icon = raw_icon.strip()
    if raw_name:
        game_name, tag = _split_role_name(raw_name)
        return IdentityResponse(game_name=game_name, tag_line=tag or "CN", card_icon=card_icon)
    return IdentityResponse(game_name="Valorant (CN)", tag_line="CN", card_icon=card_icon)


def _parse_cn_match(rec: dict, idx: int) -> MatchSummary:
    kda_str = str(rec.get("kda") or "")
    parts = kda_str.split("/")
    kills = deaths = assists = 0
    if len(parts) >= 3:
        try:
            kills, deaths, assists = int(parts[0]), int(parts[1]), int(parts[2])
        except ValueError:
            pass
    try:
        score = int(rec.get("score_avg") or rec.get("score") or 0)
    except (TypeError, ValueError):
        score = 0

    # Map name: prefer used_map.name, fallback to content ("...|MapName") or map_name
    used_map = rec.get("used_map") if isinstance(rec.get("used_map"), dict) else {}
    map_name = str(used_map.get("name") or rec.get("map_name") or rec.get("map") or "").strip()
    content = str(rec.get("content") or "")
    if not map_name and "|" in content:
        map_name = content.split("|")[-1].strip()
    if not map_name:
        map_name = "Unknown"

    # Match timestamp: prefer `ts` (epoch seconds or ms)
    raw_start = (
        rec.get("ts")
        or rec.get("match_time")
        or rec.get("start_time")
        or rec.get("game_start_time")
        or rec.get("battle_time")
        or 0
    )
    try:
        started_at = int(float(raw_start))
        if 0 < started_at < 1e12:
            started_at *= 1000
    except (TypeError, ValueError):
        started_at = 0

    try:
        length_secs = int(float(rec.get("duration") or rec.get("game_time") or 0))
    except (TypeError, ValueError):
        length_secs = 0

    rounds_won: int | None = None
    rounds_lost: int | None = None
    if rec.get("round_won") is not None:
        try:
            rounds_won = int(rec["round_won"])
        except (TypeError, ValueError):
            rounds_won = None
    if rec.get("round_fail") is not None:
        try:
            rounds_lost = int(rec["round_fail"])
        except (TypeError, ValueError):
            rounds_lost = None

    won: bool | None = None
    raw_res = str(rec.get("result_title") or rec.get("game_result") or rec.get("result") or "").strip().lower()
    if raw_res in ("win", "victory", "1", "true", "胜", "胜利", "获胜"):
        won = True
    elif raw_res in ("lose", "loss", "defeat", "0", "false", "负", "失败", "败"):
        won = False
    elif raw_res in ("draw", "tie", "平", "平局"):
        won = None
    elif rounds_won is not None and rounds_lost is not None and rounds_won != rounds_lost:
        won = rounds_won > rounds_lost

    used_hero = rec.get("used_hero") if isinstance(rec.get("used_hero"), dict) else {}
    agent_name = str(used_hero.get("name") or rec.get("hero_name") or rec.get("agent_name") or "")
    agent_icon = str(used_hero.get("icon") or rec.get("hero_icon") or rec.get("agent_icon") or "")

    head_hits = 0
    if rec.get("headshots") is not None:
        try:
            head_hits = int(rec["headshots"])
        except (TypeError, ValueError):
            head_hits = 0

    return MatchSummary(
        match_id=str(rec.get("battle_id") or rec.get("match_id") or rec.get("id") or f"cn-match:{idx}"),
        map_name=map_name,
        queue=str(rec.get("game_mode") or rec.get("game_enum") or ""),
        started_at=started_at,
        length_secs=length_secs,
        agent_name=agent_name,
        agent_icon=agent_icon,
        kills=kills,
        deaths=deaths,
        assists=assists,
        score=score,
        head_hits=head_hits,
        won=won,
        rounds_won=rounds_won,
        rounds_lost=rounds_lost,
    )


async def get_cn_matches(
    cookies: dict[str, str], role: dict | None = None, page_no: int = 1, page_size: int = 20
) -> MatchesResponse:
    """Fetch recent CN matches via /go/agame/career/record/list."""
    if not cookies:
        return MatchesResponse(matches=[], has_more=False)
    try:
        async with _build_client(cookies) as client:
            active_role = role if role is not None else await _fetch_main_role(client)
            grid = str(active_role.get("game_role_id") or "")
            scene = str(active_role.get("scene") or "")
            if not grid or not scene:
                return MatchesResponse(matches=[], has_more=False)
            result = await _api_post(
                client,
                "/go/agame/career/record/list",
                {
                    "game_role_id": grid,
                    "scene": scene,
                    "page_no": page_no,
                    "page_size": page_size,
                    "_t": int(time.time()),
                },
            )
            if result.get("result") != 0:
                logger.warning(
                    "CN career/record/list returned result=%s msg=%s",
                    result.get("result"),
                    result.get("msg") or result.get("err_msg"),
                )
                return MatchesResponse(matches=[], has_more=False)
            data = result.get("data") or {}
            records = data.get("battle_list") or data.get("list") or []
            matches = [_parse_cn_match(rec, (page_no - 1) * page_size + idx) for idx, rec in enumerate(records) if isinstance(rec, dict)]
            has_more = bool(matches and data.get("next_baton"))
            return MatchesResponse(matches=matches, has_more=has_more)
    except (httpx.HTTPError, ValueError):
        logger.warning("CN match history fetch failed", exc_info=True)
        return MatchesResponse(matches=[], has_more=False)


async def get_cn_profile(
    cookies: dict[str, str], puuid: str, cached_nickname: str | None = None
) -> ProfileResponse:
    """Return CN ProfileResponse using verified get_main_role_raw + career/record/list data."""
    role: dict = {}
    if cookies:
        async with _build_client(cookies) as client:
            role = await _fetch_main_role(client)

    raw_name = _pick_role_name(role) or (cached_nickname or "").strip()
    if raw_name:
        game_name, tag_line = _split_role_name(raw_name)
        tag_line = tag_line or "CN"
    else:
        game_name, tag_line = "Valorant (CN)", "CN"

    level: int | None = None
    raw_level = role.get("role_level") or role.get("level") or role.get("account_level")
    if raw_level is not None:
        try:
            level = int(raw_level)
        except (TypeError, ValueError):
            level = None

    matches_resp = await get_cn_matches(cookies, role=role)
    unavailable = ["wallet", "agents"]
    if not matches_resp.matches:
        unavailable.append("matches")

    return ProfileResponse(
        puuid=puuid,
        game_name=game_name,
        tag_line=tag_line,
        level=level,
        rank=str(role.get("tier_text") or "") or None,
        wallet=None,
        agents=[],
        matches=matches_resp.matches,
        has_more_matches=matches_resp.has_more,
        unavailable=unavailable,
    )


def get_public_bundle_fallback() -> BundleResponse:
    """Reuse the last known featured bundle for CN accounts when no CN bundle section exists."""
    return storefront.get_public_bundle()


async def get_showcase(cookies: dict[str, str]) -> InventoryResponse:
    """Only the authenticated player's showcase. Never infer ownership from the public catalog."""
    async with _build_client(cookies) as client:
        role = await _fetch_main_role(client)
        if not role.get("game_role_id") or not role.get("scene"):
            raise CNStoreError("Missing bound role")
        result = await _api_post(client, "/go/agame/asset/showcase/get", {
            "game_role_id": role["game_role_id"], "scene": role["scene"], **CN_COMMON_PARAMS,
        })
    data = result.get("data")
    if result.get("result") != 0 or not isinstance(data, dict):
        raise CNStoreError("Showcase unavailable")
    showcase = data.get("showcase", data)
    items = showcase.get("skin_list") if isinstance(showcase, dict) else None
    if not isinstance(items, list):
        raise CNStoreError("Missing showcase skins")

    skins: dict[str, OwnedSkin] = {}
    for idx, item in enumerate(items):
        if not isinstance(item, dict):
            continue
        name = item.get("skin_name") or item.get("goods_name") or item.get("name")
        if not name:
            continue
        offer = await _resolve_cn_skin({
            **item, "goods_name": name,
            "goods_pic": item.get("skin_pic") or item.get("goods_pic") or item.get("icon"),
            "goods_id": item.get("skin_id") or item.get("goods_id"),
        }, idx)
        skins[offer.uuid] = OwnedSkin(**offer.model_dump(), weapon=str(item.get("gun_name") or ""))
    if items and not skins:
        raise CNStoreError("Unknown showcase format")
    weapons = sorted({s.weapon for s in skins.values() if s.weapon})
    return InventoryResponse(skins=list(skins.values()), weapons=weapons)
