import httpx
from fastapi import APIRouter, HTTPException, Query

from app.accounts import accounts
from app.models.battlepass import BattlePassResponse
from app.models.profile import CNPlayer, IdentityResponse, MatchesResponse, ProfileResponse
from app.routers.store import StoreSession, _handle_riot_error
from app.services import battlepass, cn_store, profile

router = APIRouter()


@router.get("", response_model=ProfileResponse)
async def get_profile(session: StoreSession) -> ProfileResponse:
    if session.shard == "cn":
        try:
            return await cn_store.get_cn_profile(session.cn_cookies or {}, session.puuid)
        except cn_store.CNRoleError as exc:
            raise HTTPException(502, str(exc)) from exc
    try:
        return await profile.get_profile(session)
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)


@router.get("/identity", response_model=IdentityResponse)
async def get_identity(session: StoreSession) -> IdentityResponse:
    if session.shard == "cn":
        identity = await cn_store.get_cn_identity(session.cn_cookies or {})
        if identity.game_name:
            session.nickname = identity.game_name
        if session.account_sub and session.link_id and identity.card_icon:
            accounts.name_link(session.account_sub, session.link_id, picture=identity.card_icon)
        return identity
    identity = await profile.get_identity(session)
    if session.account_sub and session.link_id:
        tag = f"#{identity.tag_line}" if identity.tag_line else ""
        label = (identity.game_name + tag) if identity.game_name else ""
        if label or identity.card_icon:
            accounts.name_link(session.account_sub, session.link_id, label, identity.card_icon or "")
    return identity


@router.get("/matches", response_model=MatchesResponse)
async def get_matches(session: StoreSession, start: int = Query(0, ge=0, le=1000)) -> MatchesResponse:
    if session.shard == "cn":
        page_no = (start // 20) + 1
        try:
            return await cn_store.get_cn_matches(session.cn_cookies or {}, page_no=page_no, page_size=20)
        except cn_store.CNRoleError as exc:
            raise HTTPException(502, str(exc)) from exc
        except (cn_store.CNStoreError, httpx.HTTPError, ValueError) as exc:
            raise HTTPException(502, "Could not load PC match history. Try again.") from exc
    try:
        return await profile.get_matches(session, start)
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)


@router.get("/matches/scoreboard", response_model=list[CNPlayer])
async def get_scoreboard(
    session: StoreSession, battle: str = Query(min_length=1, max_length=128), page: int = Query(1, ge=1, le=51)
) -> list[CNPlayer]:
    if session.shard != "cn":
        raise HTTPException(404, "Scoreboard unavailable")
    try:
        return await cn_store.get_cn_scoreboard(session.cn_cookies or {}, battle, page)
    except (cn_store.CNStoreError, httpx.HTTPError, ValueError) as exc:
        raise HTTPException(502, "Scoreboard unavailable") from exc


@router.get("/battlepass", response_model=BattlePassResponse)
async def get_battlepass(session: StoreSession) -> BattlePassResponse:
    if session.shard == "cn":
        raise HTTPException(status_code=404, detail="Battle pass data is not yet available for CN accounts.")
    try:
        result = await battlepass.get_battlepass(session)
    except (httpx.HTTPStatusError, httpx.RequestError) as exc:
        raise _handle_riot_error(exc)
    if result is None:
        raise HTTPException(status_code=404, detail="No battle pass found for this account.")
    return result
