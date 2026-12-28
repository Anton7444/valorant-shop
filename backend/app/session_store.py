import hashlib
import json
import logging
import sqlite3
import threading
import uuid
from datetime import datetime, timedelta, timezone

from app.config import settings
from app.models.auth import SessionData

logger = logging.getLogger(__name__)

ACCESS_TOKEN_TTL = timedelta(hours=3)
CN_SESSION_TTL = timedelta(days=30)


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class SessionStore:
    def __init__(self) -> None:
        self._sessions: dict[str, SessionData] = {}
        self._lock = threading.Lock()
        self._db: sqlite3.Connection | None = None
        self._fernet = None
        self._db_ready = False

    def _ensure_cn_db(self) -> tuple[sqlite3.Connection | None, object]:
        """Lazily open the encrypted SQLite table used to persist CN (QQ/WeChat) sessions."""
        if self._db_ready:
            return self._db, self._fernet
        self._db_ready = True
        try:
            from app.accounts import _fernet as load_fernet

            self._fernet = load_fernet()
            conn = sqlite3.connect(settings.ACCOUNT_DB, check_same_thread=False)
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS cn_sessions (
                    token_hash TEXT PRIMARY KEY,
                    payload BLOB NOT NULL,
                    expires_at REAL NOT NULL
                )
                """
            )
            conn.commit()
            self._db = conn
        except Exception:
            logger.warning("Could not initialize persistent CN session storage", exc_info=True)
            self._db = None
            self._fernet = None
        return self._db, self._fernet

    def _persist_cn(self, token: str, data: SessionData) -> None:
        if data.shard != "cn" or not data.cn_cookies:
            return
        db, fernet = self._ensure_cn_db()
        if db is None or fernet is None:
            return
        try:
            raw = json.dumps({
                "access_token": data.access_token,
                "puuid": data.puuid,
                "region": data.region,
                "nickname": data.nickname,
                "cn_cookies": data.cn_cookies,
                "created_at": data.created_at.isoformat(),
                "expires_at": data.expires_at.isoformat(),
            }).encode()
            blob = fernet.encrypt(raw)
            db.execute(
                "INSERT OR REPLACE INTO cn_sessions (token_hash, payload, expires_at) VALUES (?, ?, ?)",
                (_hash_token(token), blob, data.expires_at.timestamp()),
            )
            db.commit()
        except Exception:
            logger.warning("Could not persist CN session", exc_info=True)

    def _load_cn(self, token: str) -> SessionData | None:
        db, fernet = self._ensure_cn_db()
        if db is None or fernet is None:
            return None
        try:
            row = db.execute(
                "SELECT payload, expires_at FROM cn_sessions WHERE token_hash = ?",
                (_hash_token(token),),
            ).fetchone()
            if not row:
                return None
            blob, exp_ts = row
            if datetime.now(timezone.utc).timestamp() >= exp_ts:
                db.execute("DELETE FROM cn_sessions WHERE token_hash = ?", (_hash_token(token),))
                db.commit()
                return None
            parsed = json.loads(fernet.decrypt(blob).decode())
            return SessionData(
                access_token=parsed.get("access_token", ""),
                entitlements_token="",
                puuid=parsed["puuid"],
                shard="cn",
                region=parsed.get("region", "cn"),
                cn_cookies=parsed.get("cn_cookies") or {},
                nickname=parsed.get("nickname"),
                created_at=datetime.fromisoformat(parsed["created_at"]),
                expires_at=datetime.fromisoformat(parsed["expires_at"]),
            )
        except Exception:
            logger.warning("Could not restore CN session", exc_info=True)
            return None

    def _delete_cn(self, token: str) -> None:
        db, _ = self._ensure_cn_db()
        if db is None:
            return
        try:
            db.execute("DELETE FROM cn_sessions WHERE token_hash = ?", (_hash_token(token),))
            db.commit()
        except Exception:
            logger.warning("Could not delete persisted CN session", exc_info=True)

    def create(self, data: SessionData) -> str:
        token = str(uuid.uuid4())
        now = datetime.now(timezone.utc)
        data.created_at = now
        ttl = CN_SESSION_TTL if data.shard == "cn" else ACCESS_TOKEN_TTL
        data.expires_at = now + ttl
        with self._lock:
            if len(self._sessions) >= 256:  # drop expired sessions so the table cannot grow forever
                self._sessions = {
                    k: v for k, v in self._sessions.items() if v.expires_at is None or v.expires_at > now
                }
            self._sessions[token] = data
            self._persist_cn(token, data)
        return token

    def get(self, token: str) -> SessionData | None:
        with self._lock:
            return self._sessions.get(token)

    def get_valid(self, token: str) -> SessionData | None:
        """Return session data if the session is still valid, None otherwise."""
        with self._lock:
            session = self._sessions.get(token)
            if session is None:
                session = self._load_cn(token)
                if session is not None:
                    self._sessions[token] = session
            if session is None:
                return None
            if datetime.now(timezone.utc) >= session.expires_at:
                self._sessions.pop(token, None)
                self._delete_cn(token)
                return None
            return session

    def update(self, token: str, data: SessionData) -> None:
        with self._lock:
            if token in self._sessions:
                self._sessions[token] = data
            if data.shard == "cn":
                self._persist_cn(token, data)

    def delete(self, token: str) -> None:
        with self._lock:
            self._sessions.pop(token, None)
            self._delete_cn(token)


store = SessionStore()
