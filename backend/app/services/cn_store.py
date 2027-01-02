"""China (Tencent / 掌上无畏契约) store client.

Ports the daily shop and account flows used by Tencent's official Palm
Valorant app (`app.mval.qq.com`):

1. Refresh client ticket (`ct`) and web ticket (`wt` -> `tid` cookie) via
   `POST /go/auth/refresh_client_ticket`.
2. Request temporary client ticket via `POST /go/auth/get_client_tmp_ticket`.
3. Refresh third-party `access_token` via `POST /go/auth/refresh_third_token`.
4. Select the PC role in `POST /go/account/get_main_role_raw`.
5. Fetch store sections via `POST /go/mlol_store/agame/user_store` and
   enrich offers through `asset_cache` so CN cards share the exact same
   chromas, preview videos, backgrounds, tiers, and localization as
   International accounts.
"""

import asyncio
import hashlib
import json
import logging
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpx

from app.models.profile import (
    AgentInfo,
    CNPlayer,
    IdentityResponse,
    MatchesResponse,
    MatchSummary,
    ProfileResponse,
)
from app.models.store import (
    AccessoryOffer,
    AccessoryStoreResponse,
    DailyStoreResponse,
    InventoryResponse,
    NightMarketOffer,
    NightMarketResponse,
    OwnedSkin,
    Collection,
    CollectionItem,
    Fund,
    CnBundle,
    CnBundleStoreResponse,
    SkinOffer,
)
from app.services import asset_cache, storefront

logger = logging.getLogger(__name__)

CN_API_BASE = "https://app.mval.qq.com"
CN_COOKIE_DOMAIN = "app.mval.qq.com"
CN_COMMON_PARAMS = {"source_game_zone": "agame", "game_zone": "agame"}
# The companion app serves two games: the PC one ("agame") and the mobile one ("codev"). Career and
# showcase calls name the game in their path and query; everything else is shared.
_ZONES = {
    "pc": ("agame", CN_COMMON_PARAMS),
    "mobile": ("codev", {"source_game_zone": "agame", "game_zone": "codev"}),
}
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

# Per-player raw `user_store` sections, shared by /daily, /accessories and /nightmarket and kept
# until the daily store rotates: (fetched, expires, sections).
_STORE_CACHE_TTL = 60.0  # when Tencent doesn't say when the store rotates
_RELATIVE_TIMES = ("remaining_seconds", "left_time", "duration_remaining_secs", "remain_time")
_store_cache: dict[str, tuple[float, float, list[dict]]] = {}

# Lazily loaded Simplified Chinese skin name -> parent skin UUID map.
_zh_cn_lock = asyncio.Lock()
_zh_cn_name_to_uuid: dict[str, str] | None = None


class _SharedTransport(httpx.AsyncHTTPTransport):
    """One connection pool for every request. Opening a connection to Tencent from abroad takes about a
    second and reusing one a third of that, so the per-request clients must not close it. Cookies and
    headers belong to each client, never to a connection, so players don't see each other's."""

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc_info) -> None:
        pass

    async def aclose(self) -> None:
        pass


_POOL = _SharedTransport(limits=httpx.Limits(max_keepalive_connections=20, keepalive_expiry=120), retries=1)


class _TtlCache:
    """Recent upstream answers. Fresh for `ttl` seconds; for `stale` seconds after that the old answer
    can still be shown at once while a new one is fetched behind it."""

    def __init__(self, ttl: float, size: int = 256, stale: float = 0) -> None:
        self.ttl, self.size, self.stale = ttl, size, stale
        self._items: dict[tuple, tuple[float, object]] = {}
        self._pending: dict[tuple, asyncio.Task] = {}

    def get(self, key: tuple) -> object | None:
        found = self._items.get(key)
        return found[1] if found and time.monotonic() < found[0] else None

    def put(self, key: tuple, value: object) -> None:
        self._items.pop(key, None)
        if len(self._items) >= self.size:
            self._items.pop(next(iter(self._items)))
        self._items[key] = (time.monotonic() + self.ttl, value)

    def old(self, key: tuple) -> object | None:
        found = self._items.get(key)
        return found[1] if found and time.monotonic() < found[0] + self.stale else None

    def refresh(self, key: tuple, fetch: Callable[[], Awaitable[object]]) -> None:
        """Run `fetch` in the background (once at a time per key); it stores its own result."""
        if key in self._pending:
            return

        async def run() -> None:
            try:
                await fetch()
            except Exception as exc:  # noqa: BLE001 - the old answer stays; the next visit asks again
                logger.debug("Background refresh failed (%s)", type(exc).__name__)
            finally:
                self._pending.pop(key, None)

        self._pending[key] = asyncio.create_task(run())

    def clear(self) -> None:
        self._items.clear()


_role_cache = _TtlCache(300, stale=3600)  # which characters the player has; asked for before almost everything
_history_cache = _TtlCache(60)  # a page of recent matches, also needed to open a scoreboard
_board_cache = _TtlCache(3600, 512)  # a finished match never changes
_bundle_cache = _TtlCache(600, stale=12 * 3600)
_asset_cache = _TtlCache(180, stale=12 * 3600)  # what the player owns; Tencent can take seconds to answer


def clear_caches() -> None:
    for cache in (_role_cache, _history_cache, _board_cache, _bundle_cache, _asset_cache):
        cache.clear()
    _store_cache.clear()


def _who(client: httpx.AsyncClient) -> str:
    """Cache key for a signed-in player: everything that authenticates the request, never a bare id
    (a pasted cookie can name any id)."""
    jar = sorted((c.name, c.value or "") for c in client.cookies.jar)
    return hashlib.sha256(repr(jar).encode()).hexdigest()


def _again(client: httpx.AsyncClient) -> Callable[[], httpx.AsyncClient]:
    """A way to open the same signed-in client later, after this one has been closed."""
    cookies = {c.name: c.value or "" for c in client.cookies.jar}
    return lambda: _build_client(cookies)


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
        transport=_POOL,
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


async def _api_post(
    client: httpx.AsyncClient, path: str, body: dict | None = None, params: dict | None = None
) -> dict:
    resp = await client.post(path, params=params or CN_COMMON_PARAMS, json=body or {})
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


async def renew_cookies(cookies: dict[str, str]) -> dict[str, str] | None:
    """Trade the current ticket for a fresh one so the sign-in doesn't run out. None if Tencent says no
    or can't be reached; the old cookies are then still the best there is."""
    ct = cookies.get("ct", "").strip()
    if not ct:
        return None
    try:
        async with _build_client(cookies) as client:
            new_ct, ok, reason = await _refresh_web_ticket(client, ct, cookies.get("userId", ""))
            if not ok:
                logger.warning("CN ticket renewal refused: %s", reason)
                return None
            try:
                await _refresh_third_token(client, cookies)
            except (httpx.HTTPError, ValueError):
                logger.warning("CN third-party token not renewed")  # the new ticket still counts
            return _export_cookies(client, cookies, new_ct)
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("CN ticket renewal failed (%s)", type(exc).__name__)
        return None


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
    for key in ("role_name", "roleName", "display_name", "name"):
        val = obj.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return ""


class CNRoleError(CNStoreError):
    """Only fixed, public messages may cross the HTTP boundary."""

    MISSING = "No VALORANT PC role is linked in the companion app."
    AMBIGUOUS = "Could not identify the active VALORANT PC role."
    UNAVAILABLE = "Could not load your VALORANT PC role. Try again."
    NO_MOBILE = "No VALORANT Mobile role is linked in the companion app."


def _role_platform(role: dict) -> str:
    # get_main_role_raw can include both games even when the URL specifies agame.
    # game_plat identifies the login channel in some responses. Never infer the
    # game from a numeric channel, a player's name, their level or list order.
    ids = {
        str(role.get(k) or "").strip().lower()
        for k in ("game_id", "gameId", "game_zone", "gameZone", "game_plat", "platform")
    }
    title = (
        str(role.get("gameName") or role.get("game_name") or role.get("game_title") or "")
        .strip()
        .lower()
    )
    scene = str(role.get("scene") or "").strip().lower()
    if ids & {"codev", "mobile", "android", "ios", "valm", "valorant_mobile"} or (
        scene.startswith("codev")
        or any(k in title for k in ("手游", "手遊", "源能行动", "源能行動", "mobile"))
    ):
        return "mobile"
    if (
        ids & {"agame", "pc", "valorant_pc", "val_pc"}
        or scene.startswith("agame")
        or title in {"无畏契约", "特戰英豪", "valorant", "无畏契约端游"}
    ):
        return "pc"
    return "unknown"


def _pc_role(data: dict) -> dict:
    return _game_role(data, "pc")


def _game_role(data: dict, game: str) -> dict:
    roles = data.get("list")
    if not isinstance(roles, list) or not roles:
        nested = [data.get(k) for k in ("role_info", "role", "main_role") if data.get(k)]
        roles = nested or ([data] if "list" not in data or data.get("game_role_id") else [])
    candidates = [
        r
        for r in roles
        if isinstance(r, dict)
        and any(r.get(k) for k in ("game_role_id", "gameRoleId", "scene", "role_name", "roleName"))
    ]
    pc = [r for r in candidates if _role_platform(r) == game]
    if not pc:
        if game == "mobile":
            raise CNRoleError(CNRoleError.NO_MOBILE)
        if roles == [] or (candidates and all(_role_platform(r) == "mobile" for r in candidates)):
            raise CNRoleError(CNRoleError.MISSING)
        logger.warning("CN PC role not identifiable: candidate count=%d", len(candidates))
        raise CNRoleError(CNRoleError.AMBIGUOUS)
    if len(pc) > 1:
        main = [r for r in pc if str(r.get("is_main", r.get("isMain"))).lower() in {"true", "1"}]
        if len(main) != 1:
            raise CNRoleError(CNRoleError.AMBIGUOUS)
        pc = main
    role = pc[0]
    return {**role, "game_role_id": role.get("game_role_id") or role.get("gameRoleId")}


async def _fetch_main_role(client: httpx.AsyncClient, game: str = "pc") -> dict:
    key = (_who(client),)
    data = _role_cache.get(key)
    if data is None and (data := _role_cache.old(key)) is not None:
        reopen = _again(client)

        async def fetch() -> None:
            async with reopen() as later:
                await _load_roles(later, key)

        _role_cache.refresh(key, fetch)
    if data is None:
        data = await _load_roles(client, key)
    return {**_game_role(data, game), "social_avatar": _social_avatar(data.get("list"))}


async def _load_roles(client: httpx.AsyncClient, key: tuple) -> dict:
    try:
        result = await _api_post(
            client,
            "/go/account/get_main_role_raw",
            {
                "game_id": "agame",
                "_t": int(time.time()),
            },
        )
    except (httpx.HTTPError, ValueError) as exc:
        raise CNRoleError(CNRoleError.UNAVAILABLE) from exc
    data = result.get("data")
    if result.get("result") not in (0, "0") or not isinstance(data, dict):
        raise CNRoleError(CNRoleError.UNAVAILABLE)
    if data.get("list"):  # an empty answer is asked again next time
        _role_cache.put(key, data)
    return data


def _social_avatar(roles: object) -> str | None:
    """The player's QQ / WeChat picture. Tencent puts it on whichever role shows it (usually the mobile
    game's), as a qlogo.cn link; the other roles' icons are in-game art."""
    for role in roles if isinstance(roles, list) else []:
        url = str(role.get("icon_url") or "").strip() if isinstance(role, dict) else ""
        parts = urlsplit(url)
        if parts.scheme in ("http", "https") and (parts.hostname or "").endswith(".qlogo.cn"):
            return url.replace("http://", "https://", 1)
    return None


async def _fetch_bind_nickname(client: httpx.AsyncClient) -> str:
    # The daily shop has its own endpoint and can still work without a companion role.
    try:
        return _pick_role_name(await _fetch_main_role(client))
    except CNRoleError:
        return ""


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


def _aged(sections: list[dict], age: float) -> list[dict]:
    """Countdowns given as "seconds left" have to lose the time the answer spent in the cache."""
    result = []
    for section in sections:
        changed = {}
        for key in _RELATIVE_TIMES:
            try:
                changed[key] = max(0, int(float(section[key]) - age))
            except (KeyError, TypeError, ValueError):
                pass
        result.append({**section, **changed} if changed else section)
    return result


async def warm_names() -> None:
    """Load the Chinese skin-name index ahead of the first visitor."""
    await _ensure_zh_cn_index()


async def _post_user_store(client: httpx.AsyncClient) -> dict:
    return await _api_post(client, "/go/mlol_store/agame/user_store", {"scene": "", **CN_COMMON_PARAMS})


async def fetch_store_sections(
    cookies: dict[str, str], cache_key: str = ""
) -> tuple[list[dict], dict[str, str]]:
    """Fetch all `user_store` sections (cached briefly per player)."""
    now = time.monotonic()
    if cache_key:
        cached = _store_cache.get(cache_key)
        if cached and now < cached[1]:
            return _aged(cached[2], now - cached[0]), dict(cookies)

    current_cookies = dict(cookies)
    async with _build_client(current_cookies) as client:
        result = await _post_user_store(client)
        # If the ticket expired, refresh once and retry.
        if result.get("result") != 0 and current_cookies.get("ct"):
            new_ct, ok, _ = await _refresh_web_ticket(
                client, current_cookies["ct"], current_cookies.get("userId", "")
            )
            if ok:
                await _refresh_third_token(client, current_cookies)
                current_cookies = _export_cookies(client, current_cookies, new_ct)
                result = await _post_user_store(client)
        else:
            current_cookies = _export_cookies(client, current_cookies, current_cookies.get("ct", ""))

    sections = _extract_sections(result)
    if cache_key and sections:
        daily = next((s for s in sections if s.get("key") == "dailystore"), {})
        left = remaining_seconds(daily)
        ttl = min(left - 1, 86400) if daily.get("list") and left > 1 else _STORE_CACHE_TTL
        _store_cache[cache_key] = (now, now + ttl, sections)
        if len(_store_cache) > 256:
            oldest = next(iter(_store_cache))
            _store_cache.pop(oldest, None)
    return sections, current_cookies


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
    keys = ("goods_id", "item_id", "skin_id", "level_id", "asset_id", "uuid", "id", "chroma_id", "goods_pic", "bg_image")
    for key in keys:
        val = item.get(key)
        if isinstance(val, str):
            found += [match.lower() for match in _UUID_RE.findall(val)]
    found = list(dict.fromkeys(found))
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


async def get_cn_identity(cookies: dict[str, str]) -> IdentityResponse:
    # Older sessions cached the first returned role, which could be a mobile profile.
    if not cookies:
        return IdentityResponse()
    async with _build_client(cookies) as client:
        try:
            role = await _fetch_main_role(client)
        except CNRoleError:
            return IdentityResponse()
    name, tag = _split_role_name(_pick_role_name(role))
    # The account's own picture first, else the PC player card.
    icon = role.get("social_avatar") or role.get("icon_url") or role.get("avatar_url") or role.get("card_icon")
    return IdentityResponse(game_name=name or None, tag_line=tag or None,
                            card_icon=icon.strip() if isinstance(icon, str) else None)


def _stat(value: object) -> int | None:
    try:
        n = int(float(str(value)))
    except (TypeError, ValueError, OverflowError):
        return None
    return n if n >= 0 else None


def _kda(rec: dict) -> tuple[int | None, int | None, int | None]:
    parts = str(rec.get("kda") or "").split("/")
    if len(parts) == 3:
        return _stat(parts[0]), _stat(parts[1]), _stat(parts[2])
    return _stat(rec.get("kill")), _stat(rec.get("death")), _stat(rec.get("assist"))


def _parse_cn_match(rec: dict, idx: int) -> MatchSummary:
    kills, deaths, assists = _kda(rec)

    # Map name: prefer used_map.name, fallback to content ("...|MapName") or map_name
    used_map = rec.get("used_map") if isinstance(rec.get("used_map"), dict) else {}
    map_name = str(used_map.get("name") or rec.get("map_name") or used_map.get("e_name") or rec.get("map") or "").strip()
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

    if rounds_won == 0 and rounds_lost == 0:  # the mobile list sends zeros instead of the score
        rounds_won = rounds_lost = None

    tier = rec.get("competitive_tier") if isinstance(rec.get("competitive_tier"), dict) else {}
    try:
        rr_change = int(str(tier.get("competitive_point_change") or "").strip())
    except ValueError:
        rr_change = None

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

    used_hero = rec.get("used_hero") or rec.get("used_agent")
    if not isinstance(used_hero, dict):
        used_hero = {}
    agent_name = str(used_hero.get("name") or rec.get("hero_name") or rec.get("agent_name") or "")
    agent_icon = str(
        used_hero.get("icon") or rec.get("image_url") or rec.get("hero_icon") or rec.get("agent_icon") or ""
    )

    return MatchSummary(
        match_id=str(
            rec.get("battle_id") or rec.get("match_id") or rec.get("id") or f"cn-match:{idx}"
        ),
        map_name=map_name,
        queue=str(rec.get("game_mode") or rec.get("game_enum") or ""),
        started_at=started_at,
        length_secs=length_secs,
        agent_name=agent_name,
        agent_icon=agent_icon,
        kills=kills or 0,
        deaths=deaths or 0,
        assists=assists or 0,
        score=_stat(rec.get("score")) or 0,
        acs=_stat(rec.get("score_avg")),
        head_hits=_stat(rec.get("headshots")) or 0,
        won=won,
        rounds_won=rounds_won,
        rounds_lost=rounds_lost,
        rr_change=rr_change,
        rank_icon=str(tier.get("competitive_tier_icon") or "") or None,
    )


async def _cn_history_page(
    client: httpx.AsyncClient, active_role: dict, page_no: int, page_size: int, game: str = "pc"
) -> tuple[list[dict], bool]:
    zone, params = _ZONES[game]
    grid = active_role.get("game_role_id")
    scene = active_role.get("scene")
    if not grid or scene in (None, ""):
        raise CNStoreError("Missing history parameters")
    key = (_who(client), zone, str(grid), page_no, page_size)
    if (cached := _history_cache.get(key)) is not None:
        return cached
    result = await _api_post(
        client,
        f"/go/{zone}/career/record/list",
        {
            "game_role_id": str(grid),
            "scene": scene,
            "page_no": page_no,
            "page_size": page_size,
            "_t": int(time.time()),
        },
        params,
    )
    data = result.get("data")
    if result.get("result") not in (0, "0") or not isinstance(data, dict):
        code = result.get("result")
        logger.warning(
            "CN PC match history unavailable: result=%s",
            code if isinstance(code, int) else "unknown",
        )
        raise CNStoreError("PC history unavailable")
    records = data.get("battle_list", data.get("list"))
    if not isinstance(records, list) or not all(isinstance(r, dict) and r for r in records):
        raise CNStoreError("Unknown PC history format")
    page = records, bool(records and data.get("next_baton"))
    _history_cache.put(key, page)
    return page


async def get_cn_matches(
    cookies: dict[str, str], role: dict | None = None, page_no: int = 1, page_size: int = 20,
    game: str = "pc",
) -> MatchesResponse:
    """A successful empty list is different from a failed or malformed response."""
    if not cookies:
        raise CNRoleError(CNRoleError.UNAVAILABLE)
    async with _build_client(cookies) as client:
        active_role = role if role is not None else await _fetch_main_role(client, game)
        records, has_more = await _cn_history_page(client, active_role, page_no, page_size, game)
    matches = [_parse_cn_match(r, (page_no - 1) * page_size + i) for i, r in enumerate(records)]
    for match, record in zip(matches, records, strict=True):
        if record.get("battle_id") or record.get("match_id"):
            match.cn_page = page_no
            if game == "mobile":
                match.cn_game = game
    return MatchesResponse(matches=matches, has_more=has_more)


def _cn_player(row: dict, role_id: str) -> CNPlayer:
    agent = row.get("used_agent")
    kills, deaths, assists = _kda(row)
    try:
        pct = float(str(row.get("head_shots_rate")).strip().rstrip("%"))
        hs_pct = pct if 0 <= pct <= 100 else None
    except ValueError:
        hs_pct = None
    return CNPlayer(
        name=str(row.get("user_name") or ""),
        team=str(row.get("team") or ""),
        agent=str(agent.get("name") or agent.get("e_name") or "") if isinstance(agent, dict) else "",
        rank=str(row.get("tier_name") or ""),
        is_me=row.get("is_me") in (1, "1") or str(row.get("role_id")) == role_id,
        kills=kills,
        deaths=deaths,
        assists=assists,
        acs=_stat(row.get("score_avg")),
        hs_pct=hs_pct,
        head_hits=_stat(row.get("total_head_shots")),
        body_hits=_stat(row.get("total_body_shots")),
        leg_hits=_stat(row.get("total_leg_shots")),
        first_kills=_stat(row.get("first_kill_count")),
        plants=_stat(row.get("plant_count")),
        defuses=_stat(row.get("defuse_count")),
        adr=_stat(row.get("damage")),
    )


async def get_cn_scoreboard(cookies: dict[str, str], battle: str, page: int, game: str = "pc") -> list[CNPlayer]:
    zone, params = _ZONES[game]
    if not cookies:
        raise CNRoleError(CNRoleError.UNAVAILABLE)
    async with _build_client(cookies) as client:
        role = await _fetch_main_role(client, game)
        key = (_who(client), zone, str(role.get("game_role_id")), battle)
        if (cached := _board_cache.get(key)) is not None:
            return cached
        # Resolve both IDs from the active role. Never accept a client-supplied scene or role.
        records, _ = await _cn_history_page(client, role, page, 20, game)
        rec = next((r for r in records if str(r.get("battle_id") or r.get("match_id") or "") == battle), None)
        if not rec:
            raise CNStoreError("Match not in PC history")
        result = await _api_post(client, f"/go/{zone}/career/record/scoreboard", {
            "battle_id": rec.get("battle_id") or rec["match_id"],
            "match_id": rec.get("match_id") or rec["battle_id"],
            "scene": role["scene"],
            "_t": int(time.time()),
        }, params)
    data = result.get("data")
    rows = data.get("scoreboard") if isinstance(data, dict) else None
    if result.get("result") not in (0, "0") or not isinstance(rows, list):
        raise CNStoreError("PC scoreboard unavailable")
    players = [_cn_player(row, str(role["game_role_id"])) for row in rows if isinstance(row, dict) and row]
    if not players:
        raise CNStoreError("Empty PC scoreboard")
    _board_cache.put(key, players)
    return players


async def get_cn_profile(cookies: dict[str, str], puuid: str, game: str = "pc") -> ProfileResponse:
    if not cookies:
        raise CNRoleError(CNRoleError.UNAVAILABLE)
    async with _build_client(cookies) as client:
        role = await _fetch_main_role(client, game)

    game_name, tag_line = _split_role_name(_pick_role_name(role))
    try:
        level = int(role.get("role_level", role.get("level", role.get("account_level"))))
    except (TypeError, ValueError):
        level = None

    unavailable = ["wallet", "agents"]
    async with _build_client(cookies) as client:
        scene, zone = role.get("scene"), _ZONES[game][0]
        wanted = [
            get_cn_matches(cookies, role=role, game=game),
            _asset_call(client, game, f"/go/{zone}/asset/agent", scene or ""),
        ]
        if game == "mobile":  # only the mobile game reports balances
            wanted.append(_asset_call(client, game, f"/go/{zone}/asset/all", scene or ""))
        history, roster, *rest = await asyncio.gather(*wanted, return_exceptions=True)
    overview = rest[0] if rest else None
    for answer in (history, roster, overview):
        if isinstance(answer, BaseException) and not isinstance(answer, (CNStoreError, httpx.HTTPError, ValueError)):
            raise answer
    if isinstance(history, BaseException):
        unavailable.append("matches")
        history = MatchesResponse(matches=[], has_more=False)
    funds = _funds(overview)
    agents = _agents(roster)
    if agents:
        unavailable.remove("agents")

    return ProfileResponse(
        funds=funds,
        agents=agents,
        puuid=puuid,
        game_name=game_name or None,
        tag_line=tag_line or None,
        level=level,
        rank=str(role.get("tier_text") or "") or None,
        matches=history.matches,
        has_more_matches=history.has_more,
        unavailable=unavailable,
    )


# ---- what the player owns, and the bundle shop (both games) -------------------------------------------------

_AGENT_ROLES = {"决斗": "Duelist", "先锋": "Initiator", "控场": "Controller", "哨卫": "Sentinel"}
_COLLECTIONS = ("card", "spray", "charm", "totem", "title")


_GUN_TYPOS = {"Guradian": "Guardian"}


def _owned(item: dict) -> bool:
    return str(item.get("lock_status")) == "0"


def _picture(item: dict) -> str:
    url = str(item.get("cover") or item.get("icon") or "")
    return url.replace("http://", "https://", 1)


async def _asset_call(client: httpx.AsyncClient, game: str, path: str, scene: str) -> object:
    key = (_who(client), path, scene)
    if (cached := _asset_cache.get(key)) is not None:
        return cached

    async def load(using: httpx.AsyncClient) -> object:
        result = await _api_post(using, path, {"scene": scene}, _ZONES[game][1])
        if result.get("result") not in (0, "0"):
            raise CNStoreError("Player data unavailable")
        data = result.get("data")
        _asset_cache.put(key, data)
        return data

    if (old := _asset_cache.old(key)) is not None:
        reopen = _again(client)

        async def fetch() -> None:
            async with reopen() as later:
                await load(later)

        _asset_cache.refresh(key, fetch)
        return old
    return await load(client)


async def _scene(client: httpx.AsyncClient, game: str) -> str:
    role = await _fetch_main_role(client, game)
    if role.get("scene") in (None, ""):
        raise CNStoreError("Missing scene")
    return role["scene"]


def _funds(overview: object) -> list[Fund]:
    money = overview.get("money") if isinstance(overview, dict) else None
    rows = money.get("list") if isinstance(money, dict) else None
    return [
        Fund(title=str(r["title"]), value=value)
        for r in rows or []
        if isinstance(r, dict) and r.get("title") and (value := _stat(r.get("value"))) is not None
    ]


def _agents(data: object) -> list[AgentInfo]:
    # The mobile game answers with the list itself, the PC game wraps it.
    rows = data.get("agent_list") if isinstance(data, dict) else data
    return [
        AgentInfo(
            uuid=str(a.get("id")), name=str(a["name"]), icon=_picture(a), owned=_owned(a),
            role=_AGENT_ROLES.get(str(a.get("position_name") or "")[:2], ""),
        )
        for a in (rows if isinstance(rows, list) else [])
        if isinstance(a, dict) and a.get("name")
    ]


async def get_inventory(cookies: dict[str, str], game: str = "pc") -> InventoryResponse:
    """Only the authenticated player's own things: Tencent marks what is unlocked."""
    if not cookies:
        raise CNRoleError(CNRoleError.UNAVAILABLE)
    zone = _ZONES[game][0]
    async with _build_client(cookies) as client:
        scene = await _scene(client, game)
        paths = ("skin", *_COLLECTIONS)
        answers = await asyncio.gather(
            *(_asset_call(client, game, f"/go/{zone}/asset/{p}", scene) for p in paths), return_exceptions=True
        )
    for answer in answers:
        if isinstance(answer, BaseException) and not isinstance(answer, (CNStoreError, httpx.HTTPError, ValueError)):
            raise answer
    catalog, *rest = answers
    if not isinstance(catalog, dict) or "skin_list" not in catalog:
        raise CNStoreError("Missing skins")
    rows = catalog["skin_list"] or []  # null when the player has none
    if not isinstance(rows, list):
        raise CNStoreError("Unknown skin list")

    # The list may hold every skin in the game; only the unlocked ones are this player's.
    skins: dict[str, OwnedSkin] = {}
    for idx, item in enumerate(rows):
        if not isinstance(item, dict) or not item.get("name") or not _owned(item):
            continue
        offer = await _resolve_cn_skin(
            {"goods_name": item["name"], "goods_pic": _picture(item), "goods_id": str(item.get("id") or "")}, idx
        )
        # The English gun name is what the site can translate; Tencent's Chinese ones differ.
        # Prefer the game data's name for the matched skin: Tencent's own has typos ("Guradian").
        english = str(item.get("gun_e_name") or "")
        weapon = asset_cache.get_skin_weapon(offer.uuid) or _GUN_TYPOS.get(english, english) or str(item.get("gun_name") or "")
        skins.setdefault(offer.uuid, OwnedSkin(**offer.model_dump(), weapon=weapon))

    collections = []
    for key, answer in zip(_COLLECTIONS, rest, strict=True):
        items = [
            CollectionItem(name=str(i.get("name") or ""), icon=_picture(i))
            for i in (answer if isinstance(answer, list) else [])
            if isinstance(i, dict) and _owned(i)
        ]
        if items:
            collections.append(Collection(key=key, items=items))
    return InventoryResponse(
        skins=list(skins.values()),
        weapons=sorted({s.weapon for s in skins.values() if s.weapon}),
        collections=collections,
    )


async def get_bundle_store(cookies: dict[str, str], game: str = "pc") -> CnBundleStoreResponse:
    """Every bundle in the game's shop, with its price."""
    async with _build_client(cookies) as client:
        key = (_who(client), game)
    if (cached := _bundle_cache.get(key)) is not None:
        return cached
    if (old := _bundle_cache.old(key)) is not None:
        _bundle_cache.refresh(key, lambda: _load_bundle_store(cookies, game, key))
        return old
    return await _load_bundle_store(cookies, game, key)


async def _load_bundle_store(cookies: dict[str, str], game: str, key: tuple) -> CnBundleStoreResponse:
    zone, params = _ZONES[game]
    async with _build_client(cookies) as client:
        scene = await _scene(client, game)
        result = await _api_post(client, f"/go/mlol_store/{zone}/get_package_list", {"scene": scene}, params)
    data = result.get("data")
    rows = data.get("bundle_list") if isinstance(data, dict) else None
    if result.get("result") not in (0, "0") or not isinstance(rows, list):
        raise CNStoreError("Bundle store unavailable")
    store = CnBundleStoreResponse(
        bundles=[
            CnBundle(
                id=str(b.get("bundle_id") or b.get("name")),
                name=str(b["name"]),
                image=str(b.get("icon_horizontal") or b.get("icon") or "").replace("http://", "https://", 1),
                price=_stat(b.get("price")),
                tag=str(b.get("tag") or ""),
                owned=_owned(b),
                items=[
                    CollectionItem(name=str(i.get("name") or ""), icon=_picture(i))
                    for i in b.get("item_list") or []
                    if isinstance(i, dict)
                ],
            )
            for b in rows
            if isinstance(b, dict) and b.get("name")
        ]
    )
    _bundle_cache.put(key, store)
    return store


