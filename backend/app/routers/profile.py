import httpx
from fastapi import APIRouter, Depends, HTTPException, Query

from app.models.auth import SessionData
from app.models.battlepass import BattlePassResponse
from app.models.profile import IdentityResponse, MatchesResponse, ProfileResponse
from app.routers.store import _handle_riot_error, get_session
from app.services import battlepass, cn_store, profile

router = APIRouter()


@router.get("", response_model=ProfileResponse)
async def get_profile(session: SessionData = Depends(get_session)) -> ProfileResponse:
    if session.shard == "cn":
        return await cn_store.get_cn_profile(session.cn_cookies or {}, session.puuid, session.nickname)
    try:
        return await profile.get_profile(session)
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)


@router.get("/identity", response_model=IdentityResponse)
async def get_identity(session: SessionData = Depends(get_session)) -> IdentityResponse:
    if session.shard == "cn":
        identity = await cn_store.get_cn_identity(session.cn_cookies or {}, session.nickname)
        if identity.game_name and not session.nickname:
            session.nickname = identity.game_name
        return identity
    return await profile.get_identity(session)


@router.get("/matches", response_model=MatchesResponse)
async def get_matches(start: int = Query(0, ge=0, le=1000), session: SessionData = Depends(get_session)) -> MatchesResponse:
    if session.shard == "cn":
        page_no = (start // 20) + 1
        return await cn_store.get_cn_matches(session.cn_cookies or {}, page_no=page_no, page_size=20)
    try:
        return await profile.get_matches(session, start)
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)


@router.get("/battlepass", response_model=BattlePassResponse)
async def get_battlepass(session: SessionData = Depends(get_session)) -> BattlePassResponse:
    if session.shard == "cn":
        raise HTTPException(status_code=404, detail="Battle pass data is not yet available for CN accounts.")
    try:
        result = await battlepass.get_battlepass(session)
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)
    if result is None:
        raise HTTPException(status_code=404, detail="No battle pass found for this account.")
    return result
