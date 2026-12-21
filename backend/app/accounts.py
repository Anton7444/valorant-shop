"""Google-backed accounts. An account owns at most one linked Riot login (the ssid cookie and the tokens it
renews), kept encrypted, so every device signed in to the same Google account sees the same shop."""

import base64
import hashlib
import json
import logging
import os
import secrets
import sqlite3
import threading
import time

from cryptography.fernet import Fernet

from app.config import settings

logger = logging.getLogger(__name__)

DEFAULT_SETTINGS = {"video_via_server": False, "metal_cards": True}
MATCHES_KEPT = 300  # remembered matches per player
MATCHES_MAX_AGE_DAYS = 60
_TOUCH_EVERY = 600.0  # seconds between "last used" writes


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
            return Fernet(_kms_unwrap(open(wrapped, "rb").read().strip()))
        # first start with the vault: wrap a fresh key (an existing database is re-encrypted with it)
        new = Fernet.generate_key()
        _write_private(wrapped + ".pending", _kms_wrap(new))
        _migrate_to(new, Fernet(open(legacy, "rb").read().strip()) if os.path.exists(legacy) else None)
        os.replace(wrapped + ".pending", wrapped)
        logger.info("account key is now wrapped by Oracle Vault")
        return Fernet(new)
    if os.path.exists(legacy):
        return Fernet(open(legacy, "rb").read().strip())
    key = Fernet.generate_key()
    fd = os.open(legacy, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(key)
    return Fernet(key)


def _migrate_to(new_key: bytes, old: Fernet | None) -> None:
    """Re-encrypt every stored Riot login from the old key to the new one, in one transaction."""
    if old is None or not os.path.exists(settings.ACCOUNT_DB):
        return
    new = Fernet(new_key)
    db = sqlite3.connect(settings.ACCOUNT_DB)
    try:
        has = db.execute("SELECT 1 FROM sqlite_master WHERE name='accounts'").fetchone()
        if not has:
            return
        rows = db.execute("SELECT sub, riot FROM accounts WHERE riot IS NOT NULL").fetchall()
        for sub, blob in rows:
            db.execute("UPDATE accounts SET riot=? WHERE sub=?", (new.encrypt(old.decrypt(bytes(blob))), sub))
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
        self._db.commit()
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
                "SELECT sub,email,name,picture,created,settings,seen,riot_state,riot_puuid FROM accounts WHERE sub=?", (sub,)
            ).fetchone()
        if not r:
            return None
        s = {**DEFAULT_SETTINGS, **json.loads(r["settings"] or "{}")}
        return {
            "sub": r["sub"], "email": r["email"], "name": r["name"], "picture": r["picture"], "created": r["created"],
            "settings": s, "seen": json.loads(r["seen"] or "{}"), "riot_state": r["riot_state"], "puuid": r["riot_puuid"],
        }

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

    def set_seen(self, sub: str, patch: dict[str, str]) -> dict:
        """Remember which store / night market this account has already flipped, for every device."""
        cur = (self.get(sub) or {}).get("seen", {})
        for k in ("store", "night"):
            v = patch.get(k)
            if isinstance(v, str) and 0 < len(v) <= 2000:
                cur[k] = v
        with self._lock:
            self._db.execute("UPDATE accounts SET seen=? WHERE sub=?", (json.dumps(cur), sub))
            self._db.commit()
        return cur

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

    # -- linked Riot login -------------------------------------------------------------------

    def get_riot(self, sub: str) -> dict | None:
        with self._lock:
            r = self._db.execute("SELECT riot FROM accounts WHERE sub=? AND riot_state='linked'", (sub,)).fetchone()
        if not r or not r["riot"]:
            return None
        try:
            return json.loads(self._f.decrypt(r["riot"]))
        except Exception:  # noqa: BLE001
            logger.warning("unreadable stored Riot login")
            return None

    def set_riot(self, sub: str, riot: dict) -> None:
        blob = self._f.encrypt(json.dumps(riot).encode())
        with self._lock:
            self._db.execute(
                "UPDATE accounts SET riot=?, riot_state='linked', riot_puuid=? WHERE sub=?", (blob, riot.get("puuid"), sub)
            )
            self._db.commit()

    def clear_riot(self, sub: str, expired: bool = False) -> None:
        with self._lock:
            self._db.execute(
                "UPDATE accounts SET riot=NULL, riot_state=? WHERE sub=?", ("expired" if expired else "none", sub)
            )
            if not expired:
                self._db.execute("UPDATE accounts SET riot_puuid=NULL WHERE sub=?", (sub,))
            self._db.commit()

    def sub_linked_to_puuid(self, puuid: str) -> str | None:
        with self._lock:
            r = self._db.execute("SELECT sub FROM accounts WHERE riot_puuid=? AND riot_state='linked'", (puuid,)).fetchone()
        return r["sub"] if r else None

    def linked_subs(self) -> list[str]:
        with self._lock:
            return [r["sub"] for r in self._db.execute("SELECT sub FROM accounts WHERE riot_state='linked'")]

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
                "UPDATE accounts SET riot=NULL, riot_state='none', riot_puuid=NULL "
                "WHERE riot_state!='none' AND last_seen < ?",
                (now - settings.RIOT_IDLE_DAYS * 86400,),
            )
            self._db.execute("DELETE FROM matches WHERE stored < ?", (now - MATCHES_MAX_AGE_DAYS * 86400,))
            self._db.execute("DELETE FROM match_index WHERE done < ?", (now - MATCHES_MAX_AGE_DAYS * 86400,))
            self._db.commit()


accounts = AccountStore()
