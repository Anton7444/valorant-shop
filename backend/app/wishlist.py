import asyncio
import hashlib
import json
import logging
import time
from contextlib import asynccontextmanager
from typing import Literal
from uuid import UUID

from fastapi import HTTPException, Request
from pydantic import BaseModel, Field

from app import wishlist_mail as mail
from app import wishlist_render
from app.accounts import accounts
from app.routers.account import _current
from app.routers.auth import _get_token_from_header
from app.services import account_session, shop_preload, store_cache, storefront
from app.services import asset_cache as assets
from app.session_store import store

log = logging.getLogger("wishlist")


class Preferences(BaseModel):
    ids: list[UUID] = Field(max_length=200)
    enabled: bool


def catalog():
    for kind, group in [
        ("Skin", assets._skins),
        ("Buddy", assets._buddies),
        ("Spray", assets._sprays),
        ("Card", assets._player_cards),
        ("Title", assets._titles),
    ]:
        for uid, item in group.items():
            if item["displayName"]:
                yield [uid, kind, item["displayName"], item["displayIcon"] or ""]


def read(sub):
    row = accounts._db.execute("SELECT ids,enabled FROM wishlist WHERE sub=?", (sub,)).fetchone()
    return {
        "ids": json.loads(row[0]) if row else [],
        "enabled": bool(row and row[1]),
        "ready": mail.ready(),
    }


def matches(shops, ids, sent, now):
    found = {}
    for shop, currency in shops:
        if shop.seconds_remaining <= 0:
            continue
        end = now + shop.seconds_remaining
        for item in shop.offers:
            uid = item.uuid.lower()
            if currency == "KC":
                parent = assets.get_buddy(uid) or assets.get_spray(uid)
                if parent:
                    uid = parent["uuid"]
            if uid in ids and end > sent.get(uid, 0) + 300:
                kind = "skin" if currency == "VP" else getattr(item, "item_type", "other")
                found[uid] = (end, currency, kind, item)
    return found


async def check(sub):
    pref = read(sub)
    if not pref["enabled"] or not pref["ids"]:
        return
    s = await account_session.session_for(sub)
    if s.shard == "cn":
        return
    raw = await store_cache.shop(s)
    shop_preload.remember(sub, s, raw)
    now = time.time()
    shops = [
        (await storefront.get_daily_store(raw), "VP"),
        (await storefront.get_accessory_store(raw), "KC"),
    ]
    acct = accounts.get(sub)
    if not acct or acct["puuid"] != s.puuid or acct["riot_state"] != "linked" or read(sub) != pref:
        return
    db = accounts._db
    sent = dict(
        db.execute("SELECT uid,expiry FROM wishlist_sent WHERE sub=? AND player=?", (sub, s.puuid))
    )
    hits = matches(shops, set(pref["ids"]), sent, now)
    if not hits:
        return
    lang = language_for("google:" + sub)
    body = await wishlist_render.render(acct["email"], lang, hits)
    current = accounts.get(sub)
    if (
        not current
        or current["email"] != acct["email"]
        or current["puuid"] != s.puuid
        or current["riot_state"] != "linked"
        or read(sub) != pref
        or language_for("google:" + sub) != lang
        or any(v[0] <= time.time() for v in hits.values())
    ):
        return
    key = hashlib.sha256(json.dumps([sub, s.puuid, body]).encode()).hexdigest()
    await mail.deliver(body, key)
    with db:
        db.executemany(
            "INSERT OR REPLACE INTO wishlist_sent VALUES(?,?,?,?)",
            [(sub, s.puuid, k, v[0]) for k, v in hits.items() if accounts.get(sub)],
        )


async def monitor():
    while True:
        try:
            with accounts._db as db:
                db.execute("DELETE FROM wishlist_sent WHERE expiry < ?", (time.time() - 3600,))
            for sub in accounts.linked_subs():
                try:
                    if read(sub)["enabled"]:
                        await check(sub)
                        await asyncio.sleep(1)
                except Exception as exc:  # noqa: BLE001 - isolate players and omit private details
                    log.warning("Wishlist check failed: %s", type(exc).__name__)
        except Exception:
            log.exception("Wishlist cycle failed")
        await asyncio.sleep(900)


class LanguagePreference(BaseModel):
    language: Literal["en-US", "zh-TW", "zh-CN"]
    initialize: bool = False


def owner(request):
    token = _get_token_from_header(request)
    if token:
        sub = accounts.sub_for_token(token)
        if sub:
            return "google:" + sub
        session = store.get_valid(token)
        if session and session.puuid:
            return "riot:" + session.puuid
    raise HTTPException(401, "Not authenticated")


def language_for(key):
    row = accounts._db.execute(
        "SELECT language FROM shop_language WHERE owner=?", (key,)
    ).fetchone()
    return row[0] if row and row[0] in wishlist_render.COPY else "en-US"


def install(app):
    accounts._db.executescript("""
      CREATE TABLE IF NOT EXISTS shop_language(owner TEXT PRIMARY KEY, language TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS language_cleanup AFTER DELETE ON accounts BEGIN
        DELETE FROM shop_language WHERE owner='google:'||OLD.sub;
      END;
      CREATE TABLE IF NOT EXISTS wishlist(sub TEXT PRIMARY KEY,ids TEXT,enabled INTEGER);
      CREATE TABLE IF NOT EXISTS wishlist_sent(sub TEXT,player TEXT,uid TEXT,expiry REAL,PRIMARY KEY(sub,player,uid));
      CREATE TRIGGER IF NOT EXISTS wishlist_cleanup AFTER DELETE ON accounts BEGIN
        DELETE FROM wishlist WHERE sub=OLD.sub;
        DELETE FROM wishlist_sent WHERE sub=OLD.sub;
      END;
    """)

    @app.put("/api/account/language")
    async def language(body: LanguagePreference, request: Request):
        key = owner(request)
        with accounts._db as db:
            db.execute(
                "INSERT INTO shop_language(owner,language) VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET language=excluded.language WHERE ?=0",
                (key, body.language, int(body.initialize)),
            )
        return {"language": language_for(key)}

    @app.get("/api/store/catalog/accessories")
    async def public_accessories():
        return [item for item in catalog() if item[1] != "Skin"]

    @app.get("/api/account/wishlist")
    async def get(request: Request):
        _, sub = _current(request)
        return dict(**read(sub), items=list(catalog()))

    @app.put("/api/account/wishlist")
    async def put(body: Preferences, request: Request):
        _, sub = _current(request)
        ids = list(dict.fromkeys(map(str, body.ids)))
        with accounts._db as db:
            db.execute(
                "INSERT OR REPLACE INTO wishlist VALUES(?,?,?)",
                (sub, json.dumps(ids), int(body.enabled)),
            )
        return read(sub)

    previous = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(app):
        async with previous(app) as state:
            task = asyncio.create_task(monitor()) if mail.ready() else None
            try:
                yield state
            finally:
                if task:
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)

    app.router.lifespan_context = lifespan
