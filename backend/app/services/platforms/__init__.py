"""One interface for both games' backends.

The routers ask `for_session(session)` for a platform and call it; everything that differs between Riot's
international servers and Tencent's China servers lives behind that interface, so no route has to branch on it.
"""

from app.models.auth import SessionData
from app.services.platforms.base import Platform
from app.services.platforms.riot import RiotPlatform
from app.services.platforms.tencent import TencentPlatform

_RIOT = RiotPlatform()
_TENCENT = TencentPlatform()


def for_session(session: SessionData) -> Platform:
    return _TENCENT if session.is_tencent else _RIOT


__all__ = ["Platform", "for_session"]
