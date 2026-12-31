"""Restore the shared game selection and renew linked game logins independently."""

import asyncio
import logging
import time
from datetime import UTC, datetime
from weakref import WeakValueDictionary

import httpx
from fastapi import HTTPException

from app.accounts import accounts
from app.config import settings
from app.models.auth import SessionData
from app.services import cn_store, profile, riot_auth, riot_refresh

logger = logging.getLogger(__name__)

RENEW_BEFORE = 600  # seconds
TENCENT_RENEW_EVERY = 6 * 3600
TENCENT_LIFETIME = 30 * 86400  # how long a Tencent login lasts after its last successful renewal
_locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()


async def link(sub: str, cookies: dict[str, str]) -> dict:
    """First login with the pasted cookies. Returns the stored riot dict. Raises riot_auth errors."""
    access, id_token, expires_in, cookies = await riot_refresh.reauth(cookies)
    entitlements, puuid, (region, shard) = await asyncio.gather(
        riot_auth.get_entitlements(access),
        riot_auth.get_player_info(access),
        riot_auth.get_region(access, id_token),
    )
    riot = {
        "cookies": cookies,
        "access_token": access,
        "id_token": id_token,
        "entitlements": entitlements,
        "puuid": puuid,
        "shard": shard,
        "region": region,
        "expires_at": time.time() + max(expires_in - 120, 60),
    }
    return riot


async def _renew(sub: str, login: dict, version: str) -> bool:
    try:
        access, id_token, expires_in, cookies = await riot_refresh.reauth(login["cookies"])
        entitlements = await riot_auth.get_entitlements(access)
    except riot_auth.AuthenticationError:
        accounts.update_login(sub, version, None)
        return False
    except (riot_auth.RateLimitError, httpx.HTTPError):
        logger.warning("Could not renew a Riot login right now")
        return False
    login.update(
        cookies=cookies,
        access_token=access,
        id_token=id_token,
        entitlements=entitlements,
        expires_at=time.time() + max(expires_in - 120, 60),
    )
    return accounts.update_login(sub, version, login)


async def _renew_tencent(sub: str, login: dict, version: str) -> None:
    now = time.time()
    cookies = await cn_store.renew_cookies(login.get("cn_cookies") or {})
    login["tried_at"] = now  # a refusal is not asked again straight away
    if cookies:
        login.update(cn_cookies=cookies, renewed_at=now, expires_at=now + TENCENT_LIFETIME)
    accounts.update_login(sub, version, login)


async def session_for(sub: str, link_id: str | None = None, *, force: bool = False) -> SessionData:
    """Interactive requests follow the shared selection. Keepalive pins a specific Riot link."""
    if not link_id:
        link_id = (accounts.get(sub) or {}).get("active_id")
    if not link_id:
        raise HTTPException(409, "riot_not_linked")
    async with _locks.setdefault(link_id, asyncio.Lock()):
        current = accounts.get_login(sub, link_id)
        if not current:
            raise HTTPException(409, "riot_expired")
        login, version = current
        tried = max(login.get("renewed_at", 0), login.get("tried_at", 0))
        if login.get("shard") == "cn" and (force or time.time() - tried >= TENCENT_RENEW_EVERY):
            await _renew_tencent(sub, login, version)
            current = accounts.get_login(sub, link_id)
            if not current:
                raise HTTPException(409, "game_expired")
            login, version = current
        if login.get("cookies") and (force or login["expires_at"] - time.time() <= RENEW_BEFORE):
            await _renew(sub, login, version)
            current = accounts.get_login(sub, link_id)
            if not current:
                raise HTTPException(409, "riot_expired")
            login, version = current
        if login["expires_at"] <= time.time():
            if login.get("cookies"):
                raise HTTPException(
                    503, "Could not refresh the Riot login right now. Try again shortly."
                )
            accounts.update_login(sub, version, None)
            raise HTTPException(409, "game_expired")
        return SessionData(
            access_token=login["access_token"],
            entitlements_token=login["entitlements"],
            puuid=login["puuid"],
            shard=login["shard"],
            region=login["region"],
            expires_at=datetime.fromtimestamp(login["expires_at"], UTC),
            account_sub=sub,
            link_id=link_id,
            link_version=version,
            cn_cookies=login.get("cn_cookies"),
            nickname=login.get("nickname"),
        )


async def keepalive_loop() -> None:
    await asyncio.sleep(300)
    while True:
        accounts.purge()
        for sub, link_id in accounts.renewable_links():
            try:
                session = await session_for(sub, link_id, force=True)
                if not session.is_tencent:
                    await profile.index_in_background(session)
            except Exception as exc:  # noqa: BLE001 - isolate failures between accounts
                logger.debug("Login maintenance skipped (%s)", type(exc).__name__)
            await asyncio.sleep(3)
        await asyncio.sleep(settings.KEEPALIVE_HOURS * 3600)
