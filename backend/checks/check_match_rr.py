"""Isolated profile RR checks. No connection to Riot or production accounts."""
import asyncio
import os
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from cryptography.fernet import Fernet

os.environ.update(ACCOUNT_DB=":memory:", ACCOUNT_KEY=Fernet.generate_key().decode(),
                  ENCRYPTION_KEY=Fernet.generate_key().decode())
from app.services import profile


def game(mid, queue="competitive"):
    return profile.MatchSummary(
        match_id=mid, queue=queue, map_name="Ascent", started_at=123,
        length_secs=1200, agent_name="Cypher", agent_icon="", kills=13,
        deaths=9, assists=6, score=3000,
    )


async def run():
    assert profile.accounts._db.execute("PRAGMA database_list").fetchone()[2] == ""
    session = SimpleNamespace(puuid="player", shard="ap")
    matches = [game("A"), game("B"), game("C"), game("D", "unrated"), game("E")]
    data = {"Matches": [
        # A cached match needs both the change and the resulting tier to skip a refresh.
        {"MatchID": mid, "RankedRatingEarnedThisMatch": rr, "TierAfterUpdate": 3}
        for mid, rr in [("c", 0), ("a", 21), ("d", 19), ("b", -17), ("e", None)]
    ]}
    with patch.object(profile, "_get_json", AsyncMock(return_value=data)) as fetch:
        await profile._add_rank_changes(None, session, matches, 0)
        assert [m.rr_change for m in matches] == [21, -17, 0, None, None]
        cached = profile._stored_matches("player", ["A", "B", "C"])
        assert cached["A"].rr_change == 21 and cached["C"].rr_change == 0
        assert cached["A"].rank_after == "Iron 1"
        assert not profile._stored_matches("other", ["A"])
        await profile._add_rank_changes(None, session, matches[:4], 0)
        assert fetch.await_count == 1
        fetch.side_effect = httpx.ReadTimeout("mock")
        await profile._add_rank_changes(None, session, matches, 0)
        assert matches[-1].rr_change is None
        fetch.side_effect = [{"Matches": [{}] * 20}, data]
        older = game("B")
        await profile._add_rank_changes(None, session, [older], 20)
        assert older.rr_change == -17
    print("PASS match ID, RR signs, queue, cache isolation, missing data, timeout, pagination")


if __name__ == "__main__":
    asyncio.run(run())
