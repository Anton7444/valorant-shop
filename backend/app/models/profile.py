from pydantic import BaseModel

from app.models.store import Fund, Wallet


class IdentityResponse(BaseModel):
    game_name: str | None = None
    tag_line: str | None = None
    card_icon: str | None = None  # the equipped player card's small picture


class AgentInfo(BaseModel):
    uuid: str
    name: str
    icon: str
    owned: bool
    role: str = ""
    role_icon: str = ""


class PlayerRow(BaseModel):
    puuid: str
    game_name: str | None = None
    tag_line: str | None = None
    team_id: str = ""
    agent_uuid: str | None = None
    agent_name: str = ""
    agent_icon: str = ""
    level: int | None = None
    rank: str = ""
    score: int = 0
    acs: int = 0
    kills: int = 0
    deaths: int = 0
    assists: int = 0
    plus_minus: int = 0
    kd: float = 0.0
    dda: int = 0  # average damage dealt minus received per round
    adr: float = 0.0
    hs_pct: int = 0
    first_kills: int = 0
    first_deaths: int = 0
    is_me: bool = False


class TeamSummary(BaseModel):
    team_id: str
    won: bool | None = None
    rounds_won: int | None = None


class CNPlayer(BaseModel):
    name: str
    team: str
    agent: str
    rank: str
    is_me: bool
    kills: int | None
    deaths: int | None
    assists: int | None
    acs: int | None
    hs_pct: float | None
    head_hits: int | None
    body_hits: int | None
    leg_hits: int | None
    first_kills: int | None
    plants: int | None
    defuses: int | None
    adr: int | None = None  # damage per round; only the mobile scoreboard has it


class MatchSummary(BaseModel):
    cn_page: int | None = None
    cn_game: str | None = None  # "mobile" for Tencent's mobile game, else unset
    rank_icon: str | None = None  # Tencent mobile: picture of the rank after the match
    acs: int | None = None
    match_id: str
    map_uuid: str | None = None
    rr_change: int | None = None
    rank_after: str | None = None  # rank name after the match, e.g. "Gold 2" (competitive only)
    rr_after: int | None = None  # rating points (0-99) after the match
    map_name: str
    queue: str
    head_hits: int = 0
    body_hits: int = 0
    leg_hits: int = 0
    weapon_kills: dict[str, int] = {}  # weapon uuid (or ability slot) -> my kills
    started_at: int  # epoch milliseconds
    length_secs: int
    agent_uuid: str | None = None
    agent_name: str
    agent_icon: str
    kills: int
    deaths: int
    assists: int
    score: int
    won: bool | None = None  # None for draws / modes without teams
    rounds_won: int | None = None
    rounds_lost: int | None = None
    teams: list[TeamSummary] = []
    players: list[PlayerRow] = []


class MatchesResponse(BaseModel):
    matches: list[MatchSummary]
    has_more: bool


class ProfileResponse(BaseModel):
    puuid: str
    game_name: str | None = None
    tag_line: str | None = None
    level: int | None = None
    rank: str | None = None
    wallet: Wallet | None = None
    agents: list[AgentInfo] = []
    funds: list[Fund] = []  # Tencent mobile only
    matches: list[MatchSummary] = []
    has_more_matches: bool = False
    # Sections Riot did not return (shown as unavailable instead of failing the page).
    unavailable: list[str] = []
