import logging
import random
import re
import time
from urllib.parse import urlsplit, urlunsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.accounts import AccountsFull, AlreadyLinked, accounts
from app.config import settings
from app.routers.auth import _check_rate_limit, _client_ip, _get_token_from_header
from app.services import (
    account_session,
    google_auth,
    riot_auth,
    riot_refresh,
    shop_preload,
    store_swap,
    storefront,
)
from app.session_store import store

logger = logging.getLogger(__name__)

router = APIRouter()


class GoogleLogin(BaseModel):
    access_token: str = Field(max_length=4_096)


class LinkTarget(BaseModel):
    link_id: str = Field(min_length=1, max_length=64)


class LinkSession(BaseModel):
    session_token: str = Field(min_length=1, max_length=256)
    label: str = Field(default="", max_length=48)


class CookiesBody(BaseModel):
    label: str = Field(default="", max_length=48)
    cookies: str = Field(max_length=100_000)


class SettingsBody(BaseModel):
    video_via_server: bool | None = None
    metal_cards: bool | None = None


class PriceBody(BaseModel):
    uuid: str = Field(min_length=8, max_length=64)
    price: int | None = Field(default=None, ge=0, le=100_000)  # None removes the manual price


class SeenBody(BaseModel):
    store: str | None = Field(default=None, max_length=2000)
    night: str | None = Field(default=None, max_length=2000)


class RedirectDomainsBody(BaseModel):
    domains: list[str] = Field(max_length=500)


def _redirect_owner(request: Request) -> None:
    _admin(request)


_HOSTNAME = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?")


def _redirect_target(value: str) -> str | None:
    """A domain ("example.com") or a web link ("https://rb.gy/e28m8"), tidied up; None if it is neither."""
    value = value.strip()
    if not value or len(value) > 2000 or "\\" in value or any(c.isspace() or not c.isprintable() for c in value):
        return None
    has_scheme = "://" in value
    try:
        url = urlsplit(value if has_scheme else f"https://{value}")
        port = url.port
    except ValueError:
        return None
    host = url.hostname or ""
    # A user name ("a.com@b.com") hides where the link really goes, so it is refused.
    if url.scheme not in ("http", "https") or "@" in url.netloc or len(host) > 253 or not _HOSTNAME.fullmatch(host):
        return None
    if not has_scheme and port is None and not (url.path or url.query or url.fragment):
        return host
    netloc = host if port is None else f"{host}:{port}"
    return urlunsplit((url.scheme, netloc, url.path, url.query, url.fragment))


@router.get("/redirect-domain")
async def random_redirect_domain() -> dict:
    domains = accounts.redirect_domains()
    return {"domain": random.choice(domains) if domains else None}


@router.get("/account/admin/redirect-domains")
async def get_redirect_domains(request: Request) -> dict:
    _redirect_owner(request)
    return {"domains": accounts.redirect_domains()}


@router.put("/account/admin/redirect-domains")
async def put_redirect_domains(body: RedirectDomainsBody, request: Request) -> dict:
    _redirect_owner(request)
    domains = []
    for value in body.domains:
        domain = _redirect_target(value)
        if domain is None:
            raise HTTPException(status_code=422, detail=f"Invalid domain or link: {value[:253]}")
        if domain not in domains:
            domains.append(domain)
    accounts.set_redirect_domains(domains)
    return {"domains": domains}


def summary(sub: str) -> dict:
    a = accounts.get(sub)
    if a is None:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return {
        "email": a["email"],
        "name": a["name"],
        "picture": a["picture"] or None,
        "riot": {"state": a["riot_state"], "puuid": a["puuid"]},  # state: none | linked | expired
        "links": a["links"],
        "active_id": a["active_id"],
        "settings": a["settings"],
        "seen": a["seen"],
        "admin": a["email"].lower() in settings.admin_emails_list,
    }


def _current(request: Request) -> tuple[str, str]:
    token = _get_token_from_header(request)
    sub = accounts.sub_for_token(token) if token else None
    if not token or not sub:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return token, sub


@router.get("/auth/config")
async def auth_config() -> dict:
    return {"google_client_id": settings.GOOGLE_CLIENT_ID or None}


@router.post("/auth/google")
async def google_login(body: GoogleLogin, request: Request) -> dict:
    _check_rate_limit(_client_ip(request))
    try:
        claims = await google_auth.verify(body.access_token)
    except google_auth.GoogleAuthError as e:
        return {"status": "error", "error": str(e)}
    except httpx.HTTPError:
        return {"status": "error", "error": "Could not reach Google. Try again."}
    try:
        accounts.upsert(claims["sub"], claims["email"], claims.get("name", ""), claims.get("picture", "") or "")
    except AccountsFull:
        return {"status": "error", "error": "This server has reached its account limit."}
    token = accounts.new_device(claims["sub"])
    return {"status": "success", "session_token": token, "account": summary(claims["sub"])}


@router.get("/account")
async def get_account(request: Request) -> dict:
    _, sub = _current(request)
    return summary(sub)


@router.post("/account/riot")
async def link_riot(body: CookiesBody, request: Request) -> dict:
    """Add or reconnect a Riot login of this Google account. Takes either exported cookies (renewed
    from then on) or the localhost address Riot ends on after signing in (lasts an hour)."""
    _, sub = _current(request)
    _check_rate_limit(_client_ip(request))
    pasted = body.cookies.strip()
    redirect = "access_token=" in pasted
    cookies = {} if redirect else riot_refresh.parse_cookies(pasted)
    if not redirect and "ssid" not in cookies:
        return {"status": "error", "error": "Paste the whole address Riot ended on (it contains access_token), or cookies with ssid."}
    try:
        riot = await (account_session.link_redirect(pasted) if redirect else account_session.link(sub, cookies))
    except riot_auth.AuthenticationError as e:
        return {"status": "error", "error": str(e)}
    except riot_auth.RateLimitError:
        return {"status": "error", "error": "Rate limited by Riot servers. Try again shortly."}
    except httpx.HTTPStatusError as e:
        logger.error("Riot API HTTP error: %s", e.response.status_code)
        return {"status": "error", "error": f"Riot API error ({e.response.status_code})"}
    except httpx.RequestError:
        return {"status": "error", "error": "Could not reach Riot servers. Try again."}
    except Exception:
        logger.exception("Riot link failed")
        return {"status": "error", "error": "Linking failed unexpectedly"}
    return _save_link(request, sub, riot, body.label)


def _save_link(request: Request, sub: str, login: dict, label: str) -> dict:
    # Linking may have waited for a network response. Revalidate before writing.
    if _current(request)[1] != sub:
        raise HTTPException(401, "Not authenticated")
    try:
        accounts.link_game(sub, login, label.strip())
    except KeyError:
        raise HTTPException(401, "Not authenticated")
    except AlreadyLinked:
        return {"status": "error", "error": "This game account is linked to another Google account."}
    shop_preload.forget(sub)
    return {"status": "success", "account": summary(sub)}


@router.post("/account/links")
async def link_session(body: LinkSession, request: Request) -> dict:
    """Only Tencent sessions can be linked here. Riot requires the cookie verification flow."""
    _, sub = _current(request)
    session = store.get_valid(body.session_token)
    if not session or session.account_sub:
        raise HTTPException(409, "Game sign-in expired. Sign in again.")
    if not session.is_tencent:
        raise HTTPException(400, "Temporary Riot sign-ins cannot be linked. Use Riot cookies instead.")
    cn = session.cn_cookies or {}
    seed = cn.get("userId") or cn.get("openid")
    if not seed or session.puuid != f"cn:{seed}":
        raise HTTPException(409, "Tencent did not return an account ID. Scan again.")
    login = {
        "puuid": session.puuid, "shard": session.shard, "region": session.region,
        "access_token": session.access_token, "entitlements": session.entitlements_token,
        "cn_cookies": session.cn_cookies, "nickname": session.nickname,
        "expires_at": session.expires_at.timestamp(),
        "renewed_at": time.time(),  # a sign-in this fresh needs no renewal yet
    }
    return _save_link(request, sub, login, body.label.strip() or session.nickname or "")


@router.post("/account/links/select")
async def select_link(body: LinkTarget, request: Request) -> dict:
    _, sub = _current(request)
    if not accounts.select_link(sub, body.link_id):
        raise HTTPException(409, "Game account unavailable. Refresh or reconnect it.")
    shop_preload.forget(sub)
    return {"status": "success", "account": summary(sub)}


@router.post("/account/links/unlink")
async def unlink_game(body: LinkTarget, request: Request) -> dict:
    _, sub = _current(request)
    if not accounts.unlink(sub, body.link_id):
        raise HTTPException(404, "Game account not found.")
    shop_preload.forget(sub)
    return {"status": "success", "account": summary(sub)}


@router.post("/account/riot/unlink")
async def unlink_riot(request: Request) -> dict:
    _, sub = _current(request)
    account = summary(sub)
    if account["links"] and account["links"][0]["provider"] == "riot":
        return await unlink_game(LinkTarget(link_id=account["active_id"]), request)
    return {"status": "success", "account": account}


@router.put("/account/settings")
async def put_settings(body: SettingsBody, request: Request) -> dict:
    _, sub = _current(request)
    accounts.set_settings(sub, body.model_dump(exclude_none=True))
    return summary(sub)


@router.put("/account/seen")
async def put_seen(body: SeenBody, request: Request) -> dict:
    """Which daily store / night market was already flipped, so another device does not flip it again."""
    _, sub = _current(request)
    return {"seen": accounts.set_seen(sub, body.model_dump(exclude_none=True), request.headers.get("X-Game-Link"))}


@router.post("/account/delete")
async def delete_account(request: Request) -> dict:
    """Deletes the account, every signed-in device and all linked game logins."""
    _, sub = _current(request)
    accounts.delete_account(sub)
    shop_preload.forget(sub)
    return {"status": "ok"}


def _admin(request: Request) -> str:
    """Only the owner's Google account (ADMIN_EMAILS) may edit skin prices."""
    _, sub = _current(request)
    a = accounts.get(sub)
    if a is None or a["email"].lower() not in settings.admin_emails_list:
        raise HTTPException(status_code=403, detail="Not allowed")
    return sub


@router.get("/account/admin/prices")
async def admin_prices(
    request: Request,
    kind: str = "knife",  # knife | other
    q: str = "",
    only: str = "all",  # all | missing (no firm price) | manual
    offset: int = 0,
    limit: int = 60,
) -> dict:
    """Skins with the price the site shows for each, and where it comes from, for the price editor in Settings."""
    _admin(request)
    known = storefront.known_store_prices()
    overrides = accounts.price_overrides()
    needle = q.strip().lower()
    rows = []
    for skin in storefront.get_catalog().skins:
        if (skin.weapon == "Melee") != (kind == "knife"):
            continue
        if needle and needle not in skin.name.lower() and needle not in skin.weapon.lower():
            continue
        price, source = storefront.resolve_price(skin, known, overrides)
        if only == "manual" and source != "manual":
            continue
        if only == "missing" and source in ("manual", "store", "wiki", "edition"):
            continue
        rows.append(
            {
                "uuid": skin.uuid, "name": skin.name, "weapon": skin.weapon, "icon": skin.display_icon,
                "tier": skin.content_tier_name, "price": price, "source": source, "manual": overrides.get(skin.uuid.lower()),
            }
        )
    rows.sort(key=lambda r: (r["source"] not in ("none", "estimate"), r["name"].lower()))
    limit = max(1, min(limit, 200))
    return {"total": len(rows), "skins": rows[max(0, offset) : max(0, offset) + limit]}


@router.put("/account/admin/prices")
async def admin_set_price(body: PriceBody, request: Request) -> dict:
    _admin(request)
    accounts.set_price_override(body.uuid, body.price)
    return {"status": "ok", "uuid": body.uuid.lower(), "price": body.price}


@router.post("/account/admin/flags/{name}")
async def admin_toggle_flag(name: str, request: Request) -> dict:
    """Switch a site-wide flag on or off (owner only); the new state is returned."""
    _admin(request)
    if name != store_swap.FLAG:
        raise HTTPException(status_code=404, detail="Unknown flag")
    on = not accounts.flag(name)
    accounts.set_flag(name, on)
    return {"name": name, "on": on}
