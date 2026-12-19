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
