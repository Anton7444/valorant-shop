"""Google accounts, devices and encrypted game logins. The selected login is shared by every device."""

import base64
import hashlib
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

from app.config import settings

logger = logging.getLogger(__name__)

DEFAULT_SETTINGS = {"video_via_server": False, "metal_cards": True}
MATCHES_KEPT = 300  # remembered matches per player
MATCHES_MAX_AGE_DAYS = 60
_TOUCH_EVERY = 600.0  # seconds between "last used" writes


class AlreadyLinked(Exception):
    pass


# The companion app's QQ application id (the same one the QR login uses).
QQ_APP_ID = "102061775"


class AccountsFull(Exception):
    pass


def _h(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _kms():
    import oci

    signer = oci.auth.signers.InstancePrincipalsSecurityTokenSigner()
    return oci.key_management.KmsCryptoClient({}, settings.OCI_KMS_ENDPOINT, signer=signer), oci.key_management.models


def _kms_wrap(key: bytes) -> bytes:
    client, m = _kms()
    r = client.encrypt(m.EncryptDataDetails(key_id=settings.OCI_KMS_KEY_ID, plaintext=base64.b64encode(key).decode()))
    return r.data.ciphertext.encode()


def _kms_unwrap(blob: bytes) -> bytes:
    last: Exception | None = None
    for attempt in range(4):  # the vault is a network call; give it a few tries at start-up
        try:
            client, m = _kms()
            r = client.decrypt(m.DecryptDataDetails(key_id=settings.OCI_KMS_KEY_ID, ciphertext=blob.decode()))
            return base64.b64decode(r.data.plaintext)
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(2 * (attempt + 1))
    raise RuntimeError("could not unwrap the account key with Oracle Vault") from last


def _write_private(path: str, data: bytes) -> None:
    tmp = path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    os.replace(tmp, path)


def _fernet() -> Fernet:
    if settings.ACCOUNT_KEY:
        return Fernet(settings.ACCOUNT_KEY.encode())
    legacy = settings.ACCOUNT_DB + ".key"
    if settings.OCI_KMS_KEY_ID and settings.OCI_KMS_ENDPOINT:
        wrapped = settings.ACCOUNT_DB + ".wrapped"
        if os.path.exists(wrapped):
            return Fernet(_kms_unwrap(Path(wrapped).read_bytes().strip()))
        # first start with the vault: wrap a fresh key (an existing database is re-encrypted with it)
        new = Fernet.generate_key()
        _write_private(wrapped + ".pending", _kms_wrap(new))
        _migrate_to(new, Fernet(Path(legacy).read_bytes().strip()) if os.path.exists(legacy) else None)
        os.replace(wrapped + ".pending", wrapped)
        logger.info("account key is now wrapped by Oracle Vault")
        return Fernet(new)
    if os.path.exists(legacy):
        return Fernet(Path(legacy).read_bytes().strip())
    key = Fernet.generate_key()
    fd = os.open(legacy, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(key)
    return Fernet(key)


def _migrate_to(new_key: bytes, old: Fernet | None) -> None:
    """Re-encrypt data protected by the account key in one transaction."""
    if old is None or not os.path.exists(settings.ACCOUNT_DB):
        return
    new = Fernet(new_key)
    db = sqlite3.connect(settings.ACCOUNT_DB)
    try:
        has = db.execute("SELECT 1 FROM sqlite_master WHERE name='accounts'").fetchone()
        if not has:
            return
        for table, column in (("accounts", "riot"), ("game_links", "payload"), ("cn_sessions", "payload"), ("matches", "data")):
            if not db.execute("SELECT 1 FROM sqlite_master WHERE name=?", (table,)).fetchone():
                continue
            for rowid, blob in db.execute(f"SELECT rowid, {column} FROM {table} WHERE {column} IS NOT NULL"):
                db.execute(f"UPDATE {table} SET {column}=? WHERE rowid=?", (new.encrypt(old.decrypt(bytes(blob))), rowid))
        db.commit()
    finally:
        db.close()


class AccountStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._f = _fernet()
        self._db = sqlite3.connect(settings.ACCOUNT_DB, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._db.executescript(
            """
            CREATE TABLE IF NOT EXISTS accounts (
              sub TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT DEFAULT '',
              created REAL NOT NULL, last_seen REAL NOT NULL,
              settings TEXT NOT NULL DEFAULT '{}',
              riot_state TEXT NOT NULL DEFAULT 'none',   -- none | linked | expired
              riot_puuid TEXT, riot BLOB
            );
            CREATE TABLE IF NOT EXISTS game_links (
              id TEXT PRIMARY KEY, sub TEXT NOT NULL, puuid TEXT NOT NULL,
              provider TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', region TEXT NOT NULL DEFAULT '',
              picture TEXT NOT NULL DEFAULT '',
              payload BLOB, expires REAL, version TEXT NOT NULL, seen TEXT NOT NULL DEFAULT '{}',
              selected INTEGER NOT NULL, UNIQUE(sub,puuid)
            );
            CREATE UNIQUE INDEX IF NOT EXISTS game_owner ON game_links(puuid) WHERE payload IS NOT NULL;
            CREATE TRIGGER IF NOT EXISTS game_cleanup AFTER DELETE ON accounts BEGIN
                DELETE FROM game_links WHERE sub=OLD.sub;
            END;
            CREATE TABLE IF NOT EXISTS devices (
              k TEXT PRIMARY KEY, sub TEXT NOT NULL, created REAL NOT NULL, last_used REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS devices_sub ON devices(sub);
            CREATE TABLE IF NOT EXISTS price_overrides (
              uuid TEXT PRIMARY KEY, price INTEGER NOT NULL, updated REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS site_flags (
              name TEXT PRIMARY KEY, on_ INTEGER NOT NULL DEFAULT 0, updated REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS site_lists (
              name TEXT PRIMARY KEY, value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS match_index (puuid TEXT PRIMARY KEY, done REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS matches (
              puuid TEXT NOT NULL, match_id TEXT NOT NULL, started REAL NOT NULL, stored REAL NOT NULL,
              data BLOB NOT NULL, PRIMARY KEY (puuid, match_id)
            );
            """
        )
        cols = {r["name"] for r in self._db.execute("PRAGMA table_info(accounts)")}
        if "seen" not in cols:
            self._db.execute("ALTER TABLE accounts ADD COLUMN seen TEXT NOT NULL DEFAULT '{}'")
        if "picture" not in cols:
            self._db.execute("ALTER TABLE accounts ADD COLUMN picture TEXT NOT NULL DEFAULT ''")
        link_cols = {r["name"] for r in self._db.execute("PRAGMA table_info(game_links)")}
        if "picture" not in link_cols:
            self._db.execute("ALTER TABLE game_links ADD COLUMN picture TEXT NOT NULL DEFAULT ''")
        # Move the legacy encrypted blob unchanged, including expired entries and reveal state.
        with self._db:
            self._db.execute("""
                INSERT INTO game_links (id,sub,puuid,provider,payload,version,seen,selected)
                SELECT lower(hex(randomblob(16))),sub,riot_puuid,'riot',riot,
                       lower(hex(randomblob(16))),seen,1 FROM accounts
                WHERE riot_puuid IS NOT NULL AND riot_state!='none'
            """)
            self._db.execute("""
                UPDATE accounts SET riot=NULL,riot_state='none',riot_puuid=NULL,seen='{}'
                WHERE riot_state!='none' OR riot IS NOT NULL
            """)
        # Tencent links made before they renewed themselves still carry a 30-day end date.
        with self._db:
            self._db.execute(
                "UPDATE game_links SET expires=NULL WHERE provider='tencent' AND payload IS NOT NULL AND expires>?",
                (time.time(),),
            )
        try:
            os.chmod(settings.ACCOUNT_DB, 0o600)
        except OSError:
            pass
        self._touched: dict[str, float] = {}

    # -- accounts ----------------------------------------------------------------------------

    def upsert(self, sub: str, email: str, name: str, picture: str = "") -> None:
        now = time.time()
        with self._lock:
            row = self._db.execute("SELECT 1 FROM accounts WHERE sub=?", (sub,)).fetchone()
            if row:
                self._db.execute(
                    "UPDATE accounts SET email=?, name=?, picture=?, last_seen=? WHERE sub=?", (email, name, picture, now, sub)
                )
            else:
                n = self._db.execute("SELECT COUNT(*) FROM accounts").fetchone()[0]
                if n >= settings.MAX_ACCOUNTS:
                    raise AccountsFull()
                self._db.execute(
                    "INSERT INTO accounts (sub,email,name,picture,created,last_seen,settings) VALUES (?,?,?,?,?,?,?)",
                    (sub, email, name, picture, now, now, json.dumps(DEFAULT_SETTINGS)),
                )
            self._db.commit()

    def get(self, sub: str) -> dict | None:
        with self._lock:
            r = self._db.execute(
                "SELECT sub,email,name,picture,created,settings FROM accounts WHERE sub=?", (sub,)
            ).fetchone()
            if not r:
                return None
            rows = self._db.execute(
                "SELECT id,puuid,provider,label,region,picture,seen,payload IS NOT NULL AS live,expires,"
                "CASE WHEN provider='tencent' THEN payload END AS tencent_payload "
                "FROM game_links WHERE sub=? ORDER BY selected DESC,id", (sub,)
            ).fetchall()
        now = time.time()
        links = []
        for row in rows:
            live = row["live"] and (row["expires"] is None or row["expires"] > now)
            channel, avatar = self._tencent_sign_in(row["tencent_payload"])
            links.append({
                "id": row["id"], "provider": row["provider"], "label": row["label"],
                "region": row["region"], "picture": row["picture"] or avatar, "channel": channel,
                "state": "linked" if live else "expired",
                "expires_at": row["expires"],
            })
        # Most recently selected first. Only an explicit switch, link or removal changes it.
        return {
            **dict(r), "settings": {**DEFAULT_SETTINGS, **json.loads(r["settings"] or "{}")},
            "links": links, "active_id": links[0]["id"] if links else None,
            "seen": json.loads(rows[0]["seen"]) if rows else {},
            "riot_state": links[0]["state"] if links else "none",
            "puuid": rows[0]["puuid"] if rows else None,
        }

    def _tencent_sign_in(self, blob: bytes | None) -> tuple[str | None, str | None]:
        """How a Tencent account signed in ("qq" / "wechat"), and its QQ picture when that is how."""
        if not blob:
            return None, None
        try:
            cookies = json.loads(self._f.decrypt(bytes(blob))).get("cn_cookies") or {}
        except (InvalidToken, ValueError):
            return None, None
        if cookies.get("acctype") == "wx":
            return "wechat", None  # WeChat's picture needs a request; it is saved on the link when loaded
        openid = cookies.get("openid", "")
        if cookies.get("acctype") != "qc" or not re.fullmatch(r"[0-9A-Za-z]{16,64}", openid):
            return None, None
        # QQ publishes every user's picture under the app they signed in to and their id in that app.
        return "qq", f"https://q.qlogo.cn/qqapp/{QQ_APP_ID}/{openid}/100"

    # -- manual skin prices (the owner fills in or corrects a VP price) -------------------------

    def price_overrides(self) -> dict[str, int]:
        with self._lock:
            rows = self._db.execute("SELECT uuid, price FROM price_overrides").fetchall()
        return {r["uuid"]: r["price"] for r in rows}

    def set_price_override(self, uuid: str, price: int | None) -> None:
        """Store a manual price for a skin; None removes it again."""
        uuid = uuid.lower()
        with self._lock:
            if price is None:
                self._db.execute("DELETE FROM price_overrides WHERE uuid=?", (uuid,))
            else:
                self._db.execute(
                    "INSERT INTO price_overrides (uuid, price, updated) VALUES (?,?,?) "
                    "ON CONFLICT(uuid) DO UPDATE SET price=excluded.price, updated=excluded.updated",
                    (uuid, price, time.time()),
                )
            self._db.commit()

    # -- site-wide flags (switched by the owner, seen by everyone) ----------------------------

    def redirect_domains(self) -> list[str]:
        with self._lock:
            row = self._db.execute("SELECT value FROM site_lists WHERE name='redirect_domains'").fetchone()
        return json.loads(row["value"]) if row else []

    def set_redirect_domains(self, domains: list[str]) -> None:
        with self._lock:
            self._db.execute(
                "INSERT INTO site_lists (name, value) VALUES ('redirect_domains', ?) "
                "ON CONFLICT(name) DO UPDATE SET value=excluded.value", (json.dumps(domains),)
            )
            self._db.commit()

    def flag(self, name: str) -> bool:
        with self._lock:
            row = self._db.execute("SELECT on_ FROM site_flags WHERE name=?", (name,)).fetchone()
        return bool(row and row["on_"])

    def set_flag(self, name: str, on: bool) -> None:
        with self._lock:
            self._db.execute(
                "INSERT INTO site_flags (name, on_, updated) VALUES (?,?,?) "
                "ON CONFLICT(name) DO UPDATE SET on_=excluded.on_, updated=excluded.updated",
                (name, 1 if on else 0, time.time()),
            )
            self._db.commit()

    def delete_account(self, sub: str) -> None:
        with self._lock:
            self._db.execute("DELETE FROM devices WHERE sub=?", (sub,))
            self._db.execute("DELETE FROM accounts WHERE sub=?", (sub,))
            self._db.commit()

    def set_settings(self, sub: str, patch: dict) -> dict:
        cur = (self.get(sub) or {}).get("settings", dict(DEFAULT_SETTINGS))
        for k in DEFAULT_SETTINGS:
            if k in patch and isinstance(patch[k], bool):
                cur[k] = patch[k]
        with self._lock:
            self._db.execute("UPDATE accounts SET settings=? WHERE sub=?", (json.dumps(cur), sub))
            self._db.commit()
        return cur

    def set_seen(self, sub: str, patch: dict[str, str], link_id: str | None = None) -> dict:
        with self._lock, self._db as db:
            row = db.execute(
                "SELECT id,seen FROM game_links WHERE sub=? ORDER BY selected DESC,id LIMIT 1", (sub,)
            ).fetchone()
            if not row or (link_id and link_id != row["id"]):
                return {}
            seen = json.loads(row["seen"])
            for k, v in patch.items():
                if k in ("store", "night") and isinstance(v, str) and 0 < len(v) <= 2000:
                    seen[k] = v
            db.execute("UPDATE game_links SET seen=? WHERE id=?", (json.dumps(seen), row["id"]))
            return seen

    # -- devices (one token per browser) ------------------------------------------------------

    def new_device(self, sub: str) -> str:
        token = secrets.token_urlsafe(32)
        now = time.time()
        with self._lock:
            self._db.execute("INSERT INTO devices (k,sub,created,last_used) VALUES (?,?,?,?)", (_h(token), sub, now, now))
            self._db.commit()
        return token

    def sub_for_token(self, token: str) -> str | None:
        k = _h(token)
        with self._lock:
            r = self._db.execute("SELECT sub,last_used FROM devices WHERE k=?", (k,)).fetchone()
            if not r:
                return None
            now = time.time()
            if now - self._touched.get(k, r["last_used"]) > _TOUCH_EVERY:
                self._db.execute("UPDATE devices SET last_used=? WHERE k=?", (now, k))
                self._db.execute("UPDATE accounts SET last_seen=? WHERE sub=?", (now, r["sub"]))
                self._db.commit()
                self._touched[k] = now
            return r["sub"]

    def drop_device(self, token: str) -> None:
        with self._lock:
            self._db.execute("DELETE FROM devices WHERE k=?", (_h(token),))
            self._db.commit()

    # -- linked game accounts ---------------------------------------------------------------

    def set_riot(self, sub: str, riot: dict) -> None:
        self.link_game(sub, riot)

    def link_game(self, sub: str, login: dict, label: str = "") -> None:
        """Upsert a verified login. Renewals must use update_login so they never select a player."""
        provider = "tencent" if login.get("shard") == "cn" else "riot"
        # Riot cookie links and Tencent links renew themselves, so they have no fixed end.
        expiry = None if login.get("cookies") or provider == "tencent" else login.get("expires_at")
        blob = self._f.encrypt(json.dumps(login).encode())
        try:
            with self._lock, self._db as db:
                db.execute("UPDATE game_links SET payload=NULL WHERE expires<=? AND payload IS NOT NULL", (time.time(),))
                if not db.execute("SELECT 1 FROM accounts WHERE sub=?", (sub,)).fetchone():
                    raise KeyError("Account removed")
                # Never replace a renewable Riot login with a shorter saved browser session.
                if provider == "riot" and expiry and db.execute(
                    "SELECT 1 FROM game_links WHERE sub=? AND puuid=? AND expires IS NULL AND payload IS NOT NULL",
                    (sub, login["puuid"]),
                ).fetchone():
                    db.execute(
                        "UPDATE game_links SET selected=(SELECT MAX(selected)+1 FROM game_links WHERE sub=?) "
                        "WHERE sub=? AND puuid=?", (sub, sub, login["puuid"])
                    )
                    return
                db.execute("""
                    INSERT INTO game_links
                        (id,sub,puuid,provider,label,region,payload,expires,version,selected)
                    VALUES (?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(selected),0)+1 FROM game_links WHERE sub=?))
                    ON CONFLICT(sub,puuid) DO UPDATE SET
                        label=CASE WHEN excluded.label='' THEN game_links.label ELSE excluded.label END,
                        region=excluded.region,payload=excluded.payload,expires=excluded.expires,
                        version=excluded.version,selected=excluded.selected
                """, (secrets.token_hex(16), sub, login["puuid"], provider, label, login.get("region",""),
                      blob, expiry, secrets.token_hex(16), sub))
        except sqlite3.IntegrityError as exc:
            raise AlreadyLinked from exc

    def select_link(self, sub: str, link_id: str) -> bool:
        with self._lock, self._db as db:
            return bool(db.execute(
                "UPDATE game_links SET selected=(SELECT MAX(selected)+1 FROM game_links WHERE sub=?) "
                "WHERE sub=? AND id=? AND payload IS NOT NULL "
                "AND (expires IS NULL OR expires>?)", (sub, sub, link_id, time.time())
            ).rowcount)

    def unlink(self, sub: str, link_id: str) -> bool:
        with self._lock, self._db as db:
            removed = db.execute("DELETE FROM game_links WHERE sub=? AND id=?", (sub, link_id)).rowcount
            if removed:
                # Prefer the last usable login over an expired fallback.
                db.execute("""
                    UPDATE game_links SET selected=(SELECT MAX(selected)+1 FROM game_links WHERE sub=?)
                    WHERE id=(SELECT id FROM game_links WHERE sub=? AND payload IS NOT NULL
                        AND (expires IS NULL OR expires>?) ORDER BY selected DESC LIMIT 1)
                """, (sub, sub, time.time()))
            return bool(removed)

    def get_login(self, sub: str, link_id: str) -> tuple[dict, str] | None:
        with self._lock:
            r = self._db.execute(
                "SELECT payload,version FROM game_links WHERE sub=? AND id=?", (sub, link_id)
            ).fetchone()
        if r and r["payload"]:
            try:
                return json.loads(self._f.decrypt(r["payload"])), r["version"]
            except (InvalidToken, ValueError):
                logger.warning("Unreadable stored game login")
        return None

    def name_link(self, sub: str, link_id: str, label: str = "", picture: str = "") -> None:
        """Use the verified game name as a fallback without replacing the user's label, and store the game avatar."""
        with self._lock, self._db as db:
            if label:
                db.execute(
                    "UPDATE game_links SET label=? WHERE sub=? AND id=? AND label=''",
                    (label[:48], sub, link_id),
                )
            if picture:
                db.execute(
                    "UPDATE game_links SET picture=? WHERE sub=? AND id=?",
                    (picture[:512], sub, link_id),
                )

    def update_login(self, sub: str, version: str, login: dict | None) -> bool:
        """A delayed refresh cannot resurrect an unlinked login or replace a newer sign-in."""
        blob = self._f.encrypt(json.dumps(login).encode()) if login else None
        with self._lock, self._db as db:
            return bool(db.execute(
                "UPDATE game_links SET payload=?,version=? WHERE sub=? AND version=? AND payload IS NOT NULL",
                (blob, secrets.token_hex(16), sub, version),
            ).rowcount)

    def clear_riot(self, sub: str, expired: bool = False) -> None:
        link_id = (self.get(sub) or {}).get("active_id")
        if link_id and expired:
            login = self.get_login(sub, link_id)
            if login:
                self.update_login(sub, login[1], None)
        elif link_id:
            self.unlink(sub, link_id)

    def renewable_links(self) -> list[tuple[str, str]]:
        with self._lock:
            return [(r["sub"], r["id"]) for r in self._db.execute(
                "SELECT sub,id FROM game_links WHERE payload IS NOT NULL AND expires IS NULL"
            )]

    def linked_subs(self) -> list[str]:
        # Wishlist mail follows the shared selection. Never pass Tencent credentials to Riot.
        with self._lock:
            return [r["sub"] for r in self._db.execute("""
                SELECT sub FROM game_links AS g WHERE provider='riot' AND payload IS NOT NULL
                AND (expires IS NULL OR expires>?) AND id=(
                    SELECT id FROM game_links WHERE sub=g.sub ORDER BY selected DESC,id LIMIT 1
                )
            """, (time.time(),))]

    # -- remembered match summaries (a finished match never changes, so it is fetched from Riot once) ----

    def get_matches(self, puuid: str, match_ids: list[str]) -> dict[str, str]:
        """match id -> stored summary JSON, for those of `match_ids` already remembered."""
        if not match_ids:
            return {}
        marks = ",".join("?" * len(match_ids))
        with self._lock:
            rows = self._db.execute(
                f"SELECT match_id, data FROM matches WHERE puuid=? AND match_id IN ({marks})", (puuid, *match_ids)
            ).fetchall()
        out: dict[str, str] = {}
        for r in rows:
            try:
                out[r["match_id"]] = self._f.decrypt(r["data"]).decode()
            except Exception:  # noqa: BLE001
                logger.warning("unreadable stored match")
        return out

    def put_matches(self, puuid: str, items: list[tuple[str, float, str]]) -> None:
        """items: (match id, start time in ms, summary JSON)."""
        now = time.time()
        with self._lock:
            for match_id, started_ms, data in items:
                self._db.execute(
                    "INSERT OR REPLACE INTO matches (puuid, match_id, started, stored, data) VALUES (?,?,?,?,?)",
                    (puuid, match_id, started_ms, now, self._f.encrypt(data.encode())),
                )
            # keep only the newest MATCHES_KEPT per player
            self._db.execute(
                "DELETE FROM matches WHERE puuid=? AND match_id NOT IN "
                "(SELECT match_id FROM matches WHERE puuid=? ORDER BY started DESC LIMIT ?)",
                (puuid, puuid, MATCHES_KEPT),
            )
            self._db.commit()

    def is_indexed(self, puuid: str) -> bool:
        """Whether this player's whole history has been walked once (see profile.index_matches)."""
        with self._lock:
            return self._db.execute("SELECT 1 FROM match_index WHERE puuid=?", (puuid,)).fetchone() is not None

    def mark_indexed(self, puuid: str) -> None:
        with self._lock:
            self._db.execute("INSERT OR REPLACE INTO match_index (puuid, done) VALUES (?,?)", (puuid, time.time()))
            self._db.commit()

    def purge(self) -> None:
        now = time.time()
        with self._lock:
            self._db.execute("DELETE FROM devices WHERE last_used < ?", (now - settings.DEVICE_IDLE_DAYS * 86400,))
            self._db.execute(
                "DELETE FROM game_links WHERE sub IN (SELECT sub FROM accounts WHERE last_seen < ?)",
                (now - settings.RIOT_IDLE_DAYS * 86400,),
            )
            self._db.execute("UPDATE game_links SET payload=NULL WHERE expires<=? AND payload IS NOT NULL", (now,))
            self._db.execute("DELETE FROM matches WHERE stored < ?", (now - MATCHES_MAX_AGE_DAYS * 86400,))
            self._db.execute("DELETE FROM match_index WHERE done < ?", (now - MATCHES_MAX_AGE_DAYS * 86400,))
            self._db.commit()


accounts = AccountStore()
