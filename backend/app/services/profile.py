import asyncio
import logging
import time

import httpx

from app.accounts import MATCHES_KEPT, accounts
from app.models.auth import SessionData
from app.models.profile import (
    AgentInfo,
    MatchesResponse,
    MatchSummary,
    PlayerRow,
    ProfileResponse,
    IdentityResponse,
    TeamSummary,
)
from app.services import asset_cache, storefront
from app.services.asset_cache import ITEM_TYPE_AGENT, get_agent, get_map

logger = logging.getLogger(__name__)

MATCH_COUNT = 20  # matches in the first profile load
MATCH_PAGE = 10  # matches per "load more"
# Bump when MatchSummary changes shape so remembered matches are re-read from Riot.
MATCH_CACHE_VERSION = "v1"


def _pd(session: SessionData) -> str:
    return f"https://pd.{session.shard}.a.pvp.net"


def _headers(session: SessionData) -> dict[str, str]:
    return storefront._riot_headers(session.access_token, session.entitlements_token)


async def _get_json(client: httpx.AsyncClient, session: SessionData, url: str) -> dict:
    resp = await client.get(url, headers=_headers(session))
    resp.raise_for_status()
    return resp.json()


async def _lookup_names(
    client: httpx.AsyncClient, session: SessionData, puuids: list[str]
) -> dict[str, tuple[str | None, str | None]]:
    """Riot ID (name, tag) per player id via the name service."""
    names: dict[str, tuple[str | None, str | None]] = {}
    unique = list(dict.fromkeys(puuids))
    for i in range(0, len(unique), 50):
        resp = await client.put(
            f"{_pd(session)}/name-service/v2/players",
            headers=_headers(session),
            json=unique[i : i + 50],
        )
        resp.raise_for_status()
        for player in resp.json():
            names[player.get("Subject", "")] = (player.get("GameName") or None, player.get("TagLine") or None)
    return names


async def _fetch_identity(session: SessionData) -> tuple[str | None, str | None]:
    async with httpx.AsyncClient(timeout=30.0) as client:
        names = await _lookup_names(client, session, [session.puuid])
    return names.get(session.puuid, (None, None))


async def _fetch_card_icon(session: SessionData) -> str | None:
    """The player card the account used in its latest match.

    Riot's loadout endpoint answers 404 for this login, but every match's details list each player's
    card, so read it from the newest match.
    """
    async with httpx.AsyncClient(timeout=30.0) as client:
        history = await _get_json(
            client, session, f"{_pd(session)}/match-history/v1/history/{session.puuid}?startIndex=0&endIndex=1"
        )
        matches = history.get("History") or []
        if not matches:
            return None
        details = await _get_json(client, session, f"{_pd(session)}/match-details/v1/matches/{matches[0]['MatchID']}")
    me = next((p for p in details.get("players", []) if p.get("subject") == session.puuid), None)
    card = asset_cache.get_player_card((me or {}).get("playerCard", "") or "")
    return (card or {}).get("displayIcon") or None


async def get_identity(session: SessionData) -> IdentityResponse:
    """Riot name and equipped player card, for the account menu. Either part may be missing."""
    name, card = await asyncio.gather(_fetch_identity(session), _fetch_card_icon(session), return_exceptions=True)
    game_name, tag_line = (None, None) if isinstance(name, Exception) else name
    return IdentityResponse(game_name=game_name, tag_line=tag_line, card_icon=None if isinstance(card, Exception) else card)


async def _fetch_level(session: SessionData) -> int | None:
    async with httpx.AsyncClient(timeout=30.0) as client:
        data = await _get_json(client, session, f"{_pd(session)}/account-xp/v1/players/{session.puuid}")
    level = data.get("Progress", {}).get("Level")
    return int(level) if level is not None else None


async def _fetch_agents(session: SessionData) -> list[AgentInfo]:
    url = f"{_pd(session)}/store/v1/entitlements/{session.puuid}/{ITEM_TYPE_AGENT}"
    async with httpx.AsyncClient(timeout=30.0) as client:
        data = await _get_json(client, session, url)
    owned_ids = {e.get("ItemID", "").lower() for e in data.get("Entitlements", [])}
    agents = [
        AgentInfo(
            uuid=a["uuid"],
            name=a["displayName"],
            icon=a["displayIcon"],
            # The starter agents are free for everyone and not always listed.
            owned=a["uuid"] in owned_ids or a.get("isBaseContent", False),
            role=a.get("role", ""),
            role_icon=a.get("roleIcon", ""),
        )
        for a in asset_cache.all_agents()
    ]
    return sorted(agents, key=lambda a: (not a.owned, a.name.lower()))


_RANK_NAMES = ["Iron", "Bronze", "Silver", "Gold", "Platinum", "Diamond", "Ascendant", "Immortal"]


def _rank_name(tier: int) -> str:
    """Competitive tier number -> label (3..26 are Iron 1..Immortal 3, 27 Radiant)."""
    if tier >= 27:
        return "Radiant"
    if tier < 3:
        return "Unranked"
    return f"{_RANK_NAMES[(tier - 3) // 3]} {(tier - 3) % 3 + 1}"


def _round_stats(details: dict) -> dict[str, dict[str, int]]:
    """Per-player damage, headshot, first-kill numbers computed from the round results."""
    stats: dict[str, dict[str, int]] = {}

    def row(puuid: str) -> dict[str, int]:
        return stats.setdefault(
            puuid,
            {"dealt": 0, "received": 0, "head": 0, "body": 0, "leg": 0, "shots": 0, "fk": 0, "fd": 0},
        )

    for rnd in details.get("roundResults") or []:
        kills: list[dict] = []
        for player in rnd.get("playerStats") or []:
            subject = player.get("subject", "")
            kills.extend(player.get("kills") or [])
            for hit in player.get("damage") or []:
                dmg = hit.get("damage", 0)
                row(subject)["dealt"] += dmg
                row(hit.get("receiver", ""))["received"] += dmg
                head = hit.get("headshots", 0)
                row(subject)["head"] += head
                row(subject)["body"] += hit.get("bodyshots", 0)
                row(subject)["leg"] += hit.get("legshots", 0)
                row(subject)["shots"] += head + hit.get("bodyshots", 0) + hit.get("legshots", 0)
        if kills:
            first = min(kills, key=lambda k: k.get("timeSinceRoundStartMillis", 0))
            row(first.get("killer", ""))["fk"] += 1
            row(first.get("victim", ""))["fd"] += 1
    return stats


def _placeholder_icon() -> str:
    """Icon shown when a mode has no agent (e.g. Ability Draft Arena): KAY/O."""
    for agent in asset_cache.all_agents():
        if agent["displayName"].lower() == "kay/o":
            return agent["displayIcon"]
    return ""


def _parse_match(details: dict, puuid: str) -> MatchSummary | None:
    info = details.get("matchInfo", {})
    raw_players = details.get("players", [])
    placeholder = _placeholder_icon()
    me = next((p for p in raw_players if p.get("subject") == puuid), None)
    if not me:
        return None
    stats = me.get("stats") or {}
    agent = get_agent(me.get("characterId", "")) if me.get("characterId") else None
    game_map = get_map(info.get("mapId", ""))

    won = rounds_won = rounds_lost = None
    teams = details.get("teams") or []
    # After an early surrender Riot credits the winners a full score (e.g. 13) although fewer
    # rounds were played. Work out the real score: from the round results when they are there,
    # otherwise from how many rounds the players' stats say were played.
    round_results = details.get("roundResults") or []
    if str(info.get("completionState", "")).lower() == "surrendered":
        # Riot pads a surrendered match with fake round results up to the winners' credited score
        # (13). Real play ends at the player's roundsPlayed; the last of those is the round the
        # surrender cut short and carries a surrender result instead of a normal one.
        my_played = int((me.get("stats") or {}).get("roundsPlayed") or 0)
        real = round_results[:my_played] if my_played else round_results
        while real and any(
            "surrender" in str(real[-1].get(k, "")).lower() for k in ("roundResult", "roundResultCode")
        ):
            real = real[:-1]
        round_results = real
    played = len(round_results) or max(
        (int((p.get("stats") or {}).get("roundsPlayed") or 0) for p in raw_players), default=0
    )
    played_wins: dict[str, int] = {}
    for rnd in round_results:
        winner = rnd.get("winningTeam")
        if winner:
            played_wins[winner] = played_wins.get(winner, 0) + 1
    reported = {t.get("teamId", ""): int(t.get("roundsWon") or 0) for t in teams}

    def team_rounds(team: dict) -> int | None:
        team_id = team.get("teamId", "")
        if played and sum(played_wins.values()) == played:
            return played_wins.get(team_id, 0)
        if played and len(reported) == 2 and sum(reported.values()) > played:
            # Surrender: the losers' count is real, the winners are credited the rest of the game.
            if reported[team_id] == max(reported.values()):
                return max(0, played - min(reported.values()))
            return min(reported[team_id], played)
        return team.get("roundsWon")

    mine = next((t for t in teams if t.get("teamId") == me.get("teamId")), None)
    other = next((t for t in teams if t.get("teamId") != me.get("teamId")), None)
    if mine is not None:
        won = mine.get("won")
        rounds_won = team_rounds(mine)
        if other is not None:
            rounds_lost = team_rounds(other)
            if mine.get("roundsWon") == other.get("roundsWon"):
                won = None  # draw

    round_stats = _round_stats(details)
    my_hits = round_stats.get(puuid, {})
    weapon_kills: dict[str, int] = {}
    for rnd in details.get("roundResults") or []:
        for player in rnd.get("playerStats") or []:
            if player.get("subject") != puuid:
                continue
            for kill in player.get("kills") or []:
                item = ((kill.get("finishingDamage") or {}).get("damageItem") or "").lower()
                if item:
                    weapon_kills[item] = weapon_kills.get(item, 0) + 1
    total_rounds = len(details.get("roundResults") or [])
    rows: list[PlayerRow] = []
    for p in raw_players:
        st = p.get("stats") or {}
        rs = round_stats.get(p.get("subject", ""), {})
        rounds = st.get("roundsPlayed") or total_rounds or 1
        ag = get_agent(p.get("characterId", "")) if p.get("characterId") else None
        kills, deaths = st.get("kills", 0), st.get("deaths", 0)
        shots = rs.get("shots", 0)
        rows.append(
            PlayerRow(
                puuid=p.get("subject", ""),
                game_name=p.get("gameName") or None,
                tag_line=p.get("tagLine") or None,
                team_id=p.get("teamId", ""),
                agent_uuid=ag["uuid"] if ag else None,
                agent_name=ag["displayName"] if ag else "",
                agent_icon=ag["displayIcon"] if ag else placeholder,
                level=p.get("accountLevel"),
                rank=_rank_name(p.get("competitiveTier", 0)),
                score=st.get("score", 0),
                acs=round(st.get("score", 0) / rounds),
                kills=kills,
                deaths=deaths,
                assists=st.get("assists", 0),
                plus_minus=kills - deaths,
                kd=round(kills / deaths, 2) if deaths else float(kills),
                dda=round((rs.get("dealt", 0) - rs.get("received", 0)) / rounds),
                adr=round(rs.get("dealt", 0) / rounds, 1),
                hs_pct=round(100 * rs.get("head", 0) / shots) if shots else 0,
                first_kills=rs.get("fk", 0),
                first_deaths=rs.get("fd", 0),
                is_me=p.get("subject") == puuid,
            )
        )
    rows.sort(key=lambda r: r.acs, reverse=True)

    return MatchSummary(
        match_id=info.get("matchId", ""),
        map_uuid=game_map["uuid"] if game_map else None,
        map_name=game_map["displayName"] if game_map else "Unknown map",
        queue=info.get("queueID", ""),
        head_hits=my_hits.get("head", 0),
        body_hits=my_hits.get("body", 0),
        leg_hits=my_hits.get("leg", 0),
        weapon_kills=weapon_kills,
        started_at=int(info.get("gameStartMillis", 0)),
        length_secs=int(info.get("gameLengthMillis", 0) // 1000),
        agent_uuid=agent["uuid"] if agent else None,
        agent_name=agent["displayName"] if agent else "Unknown",
        agent_icon=agent["displayIcon"] if agent else placeholder,
        kills=stats.get("kills", 0),
        deaths=stats.get("deaths", 0),
        assists=stats.get("assists", 0),
        score=stats.get("score", 0),
        won=won,
        rounds_won=rounds_won,
        rounds_lost=rounds_lost,
        teams=[
            TeamSummary(team_id=t.get("teamId", ""), won=t.get("won"), rounds_won=team_rounds(t))
            for t in teams
        ],
        players=rows,
    )


async def _history_ids(client: httpx.AsyncClient, session: SessionData, start: int, count: int) -> list[str]:
    history = await _get_json(
        client,
        session,
        f"{_pd(session)}/match-history/v1/history/{session.puuid}?startIndex={start}&endIndex={start + count}",
    )
    return [m["MatchID"] for m in history.get("History", [])][:count]


def _stored_matches(puuid: str, match_ids: list[str]) -> dict[str, MatchSummary]:
    found: dict[str, MatchSummary] = {}
    raw = accounts.get_matches(puuid, [f"{MATCH_CACHE_VERSION}:{m}" for m in match_ids])
    for key, blob in raw.items():
        try:
            found[key.removeprefix(f"{MATCH_CACHE_VERSION}:")] = MatchSummary.model_validate_json(blob)
        except ValueError:
            logger.warning("Stored match could not be read")
    return found


async def _load_matches(
    client: httpx.AsyncClient, session: SessionData, match_ids: list[str], concurrency: int = 20
) -> list[MatchSummary]:
    """Summaries for these matches: the remembered ones, plus the rest fetched from Riot and remembered."""
    # A finished match never changes: use the stored summaries and only ask Riot for new ones.
    matches = _stored_matches(session.puuid, match_ids)
    fresh_ids = [mid for mid in match_ids if mid not in matches]
    gate = asyncio.Semaphore(concurrency)

    async def details(mid: str) -> dict:
        async with gate:
            return await _get_json(client, session, f"{_pd(session)}/match-details/v1/matches/{mid}")

    results = await asyncio.gather(*(details(mid) for mid in fresh_ids), return_exceptions=True)
    fresh: list[MatchSummary] = []
    for result in results:
        if isinstance(result, Exception):
            logger.warning("Match details failed: %s", result)
            continue
        match = _parse_match(result, session.puuid)
        if match:
            fresh.append(match)

    # Match details only carry names for some players (privacy settings), so
    # fill the gaps from the name service. If that fails, rows stay "Hidden".
    missing = [p.puuid for m in fresh for p in m.players if not p.game_name]
    names_ok = True
    if missing:
        try:
            names = await _lookup_names(client, session, missing)
        except (httpx.HTTPStatusError, httpx.RequestError) as exc:
            logger.warning("Name lookup failed: %s", exc)
            names, names_ok = {}, False
        for m in fresh:
            for p in m.players:
                if not p.game_name and p.puuid in names:
                    p.game_name, p.tag_line = names[p.puuid]
    if names_ok and fresh:  # without names the rows would be stored as "Hidden" for good
        accounts.put_matches(
            session.puuid, [(f"{MATCH_CACHE_VERSION}:{m.match_id}", float(m.started_at), m.model_dump_json()) for m in fresh]
        )
    return list(matches.values()) + fresh


async def _add_rank_changes(
    client: httpx.AsyncClient, session: SessionData, matches: list[MatchSummary], start: int
) -> None:
    """Match individual Riot rating updates by ID, including previously cached games."""
    missing = {
        m.match_id.lower(): m for m in matches
        if m.match_id and m.queue.lower() == "competitive" and (m.rr_change is None or m.rank_after is None)
    }
    if not missing:
        return
    # Queue-filtered offsets differ from the all-mode history. Walk newest first,
    # stopping once we reach the oldest requested game or the page's upper bound.
    url = f"{_pd(session)}/mmr/v1/players/{session.puuid}/competitiveupdates"
    updated = []
    try:
        async with asyncio.timeout(5):
            for offset in range(0, start + MATCH_COUNT, MATCH_COUNT):
                data = await _get_json(
                    client, session,
                    f"{url}?startIndex={offset}&endIndex={offset + MATCH_COUNT}&queue=competitive",
                )
                rows = data.get("Matches") if isinstance(data, dict) else None
                if not isinstance(rows, list):
                    break
                times = []
                for row in rows:
                    if not isinstance(row, dict):
                        continue
                    if type(row.get("MatchStartTime")) is int and row["MatchStartTime"] > 0:
                        times.append(row["MatchStartTime"])
                    mid = str(row.get("MatchID", "")).lower()
                    # Riot's field is "RankedRatingEarned"; the longer name is kept in case it is the one in use.
                    delta = row.get("RankedRatingEarned")
                    if type(delta) is not int:
                        delta = row.get("RankedRatingEarnedThisMatch")
                    if mid in missing and type(delta) is int:
                        match = missing.pop(mid)
                        match.rr_change = delta
                        tier = row.get("TierAfterUpdate")
                        rating = row.get("RankedRatingAfterUpdate")
                        if type(tier) is int and tier >= 3:
                            match.rank_after = _rank_name(tier)
                        if type(rating) is int:
                            match.rr_after = rating
                        updated.append(match)
                if rows and not any(type(r.get("RankedRatingEarned")) is int or type(r.get("RankedRatingEarnedThisMatch")) is int for r in rows if isinstance(r, dict)):
                    logger.warning("competitiveupdates rows have no rating change; keys: %s", sorted(rows[0]) if isinstance(rows[0], dict) else rows[0])
                if not missing or len(rows) < MATCH_COUNT:
                    break
                if times and min(times) < min(m.started_at for m in missing.values()):
                    break
    except (httpx.HTTPError, TimeoutError, ValueError):
        logger.warning("Rank changes unavailable for this history page")
    if updated:
        accounts.put_matches(session.puuid, [
            (f"{MATCH_CACHE_VERSION}:{m.match_id}", float(m.started_at), m.model_dump_json())
            for m in updated
        ])


async def _fetch_matches(
    session: SessionData, start: int = 0, count: int = MATCH_COUNT
) -> tuple[list[MatchSummary], bool]:
    """Matches [start, start+count) of the player's history, and whether more may exist."""
    async with httpx.AsyncClient(timeout=30.0) as client:
        match_ids = await _history_ids(client, session, start, count)
        matches = await _load_matches(client, session, match_ids)
        await _add_rank_changes(client, session, matches, start)
    has_more = len(match_ids) >= count
    return sorted(matches, key=lambda m: m.started_at, reverse=True), has_more


# --- background indexing: remember the whole history without waiting for "Load more" ---

INDEX_STEP = 20
INDEX_COOLDOWN = 600.0  # seconds before the same player is indexed again
_indexing: dict[str, float] = {}  # puuid -> when its last run started
_running: set[str] = set()
_background: set[asyncio.Task] = set()  # keeps running tasks referenced until they finish


async def index_matches(session: SessionData) -> int:
    """Walk the player's match history and remember every match not stored yet (up to MATCHES_KEPT).

    The first run goes through the whole history. After that it stops at the first page that is
    already entirely remembered, so it only picks up what is new. Returns how many matches were added.
    """
    added = 0
    indexed = accounts.is_indexed(session.puuid)
    async with httpx.AsyncClient(timeout=30.0) as client:
        start = 0
        while start < MATCHES_KEPT:
            ids = await _history_ids(client, session, start, INDEX_STEP)
            if not ids:
                break
            known = len(_stored_matches(session.puuid, ids))
            if known < len(ids):
                added += len(await _load_matches(client, session, ids, concurrency=5)) - known
            elif indexed:
                break  # everything from here back was remembered by an earlier run
            if len(ids) < INDEX_STEP:
                break
            start += INDEX_STEP
            await asyncio.sleep(1.0)  # be gentle with Riot's rate limits
    accounts.mark_indexed(session.puuid)
    return added


async def index_in_background(session: SessionData) -> None:
    """Fire-and-forget indexing, at most one run per player at a time and one per INDEX_COOLDOWN."""
    now = time.monotonic()
    if session.puuid in _running or now - _indexing.get(session.puuid, -INDEX_COOLDOWN) < INDEX_COOLDOWN:
        return
    _running.add(session.puuid)
    _indexing[session.puuid] = now
    try:
        added = await index_matches(session)
        if added:
            logger.info("indexed %d new matches for a player", added)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Match indexing stopped: %s", exc)
    finally:
        _running.discard(session.puuid)


async def get_matches(session: SessionData, start: int) -> MatchesResponse:
    matches, has_more = await _fetch_matches(session, start, MATCH_PAGE)
    return MatchesResponse(matches=matches, has_more=has_more)


async def get_profile(session: SessionData) -> ProfileResponse:
    sections = {
        "identity": _fetch_identity(session),
        "level": _fetch_level(session),
        "wallet": storefront.get_wallet(
            session.access_token, session.entitlements_token, session.puuid, session.shard
        ),
        "agents": _fetch_agents(session),
        "matches": _fetch_matches(session),
    }
    results = dict(zip(sections, await asyncio.gather(*sections.values(), return_exceptions=True)))

    failures = {k: v for k, v in results.items() if isinstance(v, Exception)}
    if len(failures) == len(results):
        # Nothing worked (e.g. Riot maintenance): let the router map the error.
        raise next(iter(failures.values()))
    for name, exc in failures.items():
        logger.warning("Profile section %s failed: %s", name, exc)

    def ok(name: str):
        return None if name in failures else results[name]

    if "matches" not in failures:
        _background.add(task := asyncio.create_task(index_in_background(session)))
        task.add_done_callback(_background.discard)
    identity = ok("identity") or (None, None)
    return ProfileResponse(
        puuid=session.puuid,
        game_name=identity[0],
        tag_line=identity[1],
        level=ok("level"),
        wallet=ok("wallet"),
        agents=ok("agents") or [],
        matches=(ok("matches") or ([], False))[0],
        has_more_matches=(ok("matches") or ([], False))[1],
        unavailable=[k for k in ("level", "wallet", "agents", "matches") if k in failures],
    )
