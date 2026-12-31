from dataclasses import dataclass, field
from datetime import UTC, datetime


@dataclass
class SessionData:
    access_token: str
    entitlements_token: str
    puuid: str
    shard: str
    region: str
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    expires_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    account_sub: str | None = None  # only set by the linked Google account path
    cn_cookies: dict[str, str] | None = None  # only set by CN (掌上无畏契约) sessions
    nickname: str | None = None  # bound game role nickname for CN sessions

    link_id: str | None = None
    link_version: str | None = None

    @property
    def is_tencent(self) -> bool:
        """China (Tencent) sign-in rather than an international Riot one."""
        return self.shard == "cn"
