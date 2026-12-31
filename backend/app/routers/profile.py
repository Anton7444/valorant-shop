from typing import Literal

from fastapi import APIRouter, Query

from app.models.battlepass import BattlePassResponse
from app.models.profile import CNPlayer, IdentityResponse, MatchesResponse, ProfileResponse
from app.routers.store import StoreSession
from app.services import platforms

router = APIRouter()

Game = Literal["pc", "mobile"]  # Tencent accounts have both; Riot only "pc"


@router.get("", response_model=ProfileResponse)
async def get_profile(session: StoreSession, game: Game = "pc") -> ProfileResponse:
    return await platforms.for_session(session).profile(session, game)


@router.get("/identity", response_model=IdentityResponse)
async def get_identity(session: StoreSession) -> IdentityResponse:
    return await platforms.for_session(session).identity(session)


@router.get("/matches", response_model=MatchesResponse)
async def get_matches(
    session: StoreSession, start: int = Query(0, ge=0, le=1000), game: Game = "pc"
) -> MatchesResponse:
    return await platforms.for_session(session).matches(session, start, game)


@router.get("/matches/scoreboard", response_model=list[CNPlayer])
async def get_scoreboard(
    session: StoreSession, battle: str = Query(min_length=1, max_length=128), page: int = Query(1, ge=1, le=51),
    game: Game = "pc",
) -> list[CNPlayer]:
    return await platforms.for_session(session).scoreboard(session, battle, page, game)


@router.get("/battlepass", response_model=BattlePassResponse)
async def get_battlepass(session: StoreSession) -> BattlePassResponse:
    return await platforms.for_session(session).battlepass(session)
