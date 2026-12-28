"""China (Tencent / 掌上无畏契约) daily store client.

Ports the daily shop flow used by Tencent's official Palm Valorant app
(`app.mval.qq.com`):

1. Refresh client ticket (`ct`) and web ticket (`wt` -> `tid` cookie) via
   `POST /go/auth/refresh_client_ticket`.
2. Request temporary client ticket via `POST /go/auth/get_client_tmp_ticket`.
3. Refresh third-party `access_token` via `POST /go/auth/refresh_third_token`.
4. Read bound role info via `POST /go/auth/bind_relation_list`.
5. Fetch daily store offers via `POST /go/mlol_store/agame/user_store` and
   extract the section with `key == "dailystore"`.
"""

import json
import logging
import time
from dataclasses import dataclass

import httpx

from app.models.store import DailyStoreResponse, SkinOffer

logger = logging.getLogger(__name__)

CN_API_BASE = "https://app.mval.qq.com"
CN_COOKIE_DOMAIN = "app.mval.qq.com"
CN_COMMON_PARAMS = {"source_game_zone": "agame", "game_zone": "agame"}
CN_USER_AGENT = (
    "mval/2.6.0.10062 Channel/5 Mozilla/5.0 "
    "(Linux; Android 16; wv) AppleWebKit/537.36"
)

# Tencent quality keys -> standard Valorant content tier name & hex color
CN_QUALITY_MAP: dict[str, tuple[str, str]] = {
    "blue": ("Select Edition", "5a9fe2"),
    "green": ("Deluxe Edition", "009587"),
    "purple": ("Premium Edition", "d1548d"),
    "orange": ("Exclusive Edition", "f5955b"),
    "yellow": ("Ultra Edition", "fad663"),
}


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

    # Step 2: request temporary client ticket using the newly refreshed `ct`.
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


async def _fetch_bind_nickname(client: httpx.AsyncClient) -> str:
    """Fetch the primary bound Valorant CN nickname, if available."""
    try:
        result = await _api_post(client, "/go/auth/bind_relation_list")
        if result.get("result") == 0:
            bind_list = (result.get("data") or {}).get("list") or []
            if bind_list and isinstance(bind_list[0], dict):
                return str(bind_list[0].get("nickName") or "")
    except (httpx.HTTPError, ValueError):
        logger.warning("CN bind_relation_list failed", exc_info=True)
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


def _extract_dailystore(result: dict) -> tuple[list[dict], int]:
    if result.get("result") != 0:
        msg = str(result.get("msg") or result.get("err_msg") or "user_store failed")
        raise CNStoreError(msg)

    sections = result.get("data") or []
    if not isinstance(sections, list):
        raise CNStoreError("Unexpected user_store response format")

    for section in sections:
        if isinstance(section, dict) and section.get("key") == "dailystore":
            items = section.get("list") or []
            try:
                end_ts = int(section.get("end_ts") or 0)
            except (TypeError, ValueError):
                end_ts = 0
            return list(items), end_ts
    return [], 0


async def fetch_daily_store(cookies: dict[str, str]) -> tuple[list[dict], int, dict[str, str]]:
    """Fetch raw CN daily store items, refreshing expired tickets once if needed.

    Returns `(items, end_ts, updated_cookies)`.
    """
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

    items, end_ts = _extract_dailystore(result)
    return items, end_ts, current_cookies


def _parse_price(raw_price: object) -> int:
    try:
        return int(float(str(raw_price).strip()))
    except (TypeError, ValueError):
        return 0


def to_daily_store_response(
    items: list[dict], end_ts: int, now: float | None = None
) -> DailyStoreResponse:
    """Convert raw 掌上无畏契约 `dailystore` items into `DailyStoreResponse`."""
    current_time = time.time() if now is None else now
    seconds_remaining = max(0, int(end_ts - current_time)) if end_ts > 0 else 0

    offers: list[SkinOffer] = []
    for idx, item in enumerate(items):
        if not isinstance(item, dict):
            continue
        name = str(item.get("goods_name") or "Unknown Skin")
        quality = str(item.get("quality") or "").lower()
        tier_name, tier_color = CN_QUALITY_MAP.get(quality, ("Unknown", ""))
        item_id = str(
            item.get("goods_id")
            or item.get("item_id")
            or item.get("id")
            or item.get("uuid")
            or f"cn:{idx}:{name}"
        )
        offers.append(
            SkinOffer(
                uuid=item_id,
                name=name,
                display_icon=str(item.get("goods_pic") or ""),
                content_tier_uuid=quality,
                content_tier_name=tier_name,
                content_tier_color=tier_color,
                cost=_parse_price(item.get("rmb_price")),
                background=str(item.get("bg_image") or ""),
            )
        )

    return DailyStoreResponse(offers=offers, seconds_remaining=seconds_remaining)
