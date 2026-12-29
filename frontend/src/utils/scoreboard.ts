import type { CNPlayer, MatchSummary, PlayerRow, TeamSummary } from '../types';

export interface BoardPlayer extends CNPlayer {
  uuid?: string | null;
  icon?: string;
  level?: number | null;
  score?: number;
  kd?: number;
  adr?: number;
  dda?: number;
  first_deaths?: number;
}

function fromRiot(player: PlayerRow, match: MatchSummary): BoardPlayer {
  return {
    ...player,
    name: [player.game_name, player.tag_line].filter(Boolean).join('#'),
    team: player.team_id,
    agent: player.agent_name,
    uuid: player.agent_uuid,
    icon: player.agent_icon,
    plants: null,
    defuses: null,
    head_hits: player.is_me ? match.head_hits ?? null : null,
    body_hits: player.is_me ? match.body_hits ?? null : null,
    leg_hits: player.is_me ? match.leg_hits ?? null : null,
  };
}

export function scoreboard(match: MatchSummary, fetched: CNPlayer[] | null) {
  const players: BoardPlayer[] = fetched ?? match.players.map((p) => fromRiot(p, match));
  const me = players.find((p) => p.is_me);
  const teams = new Map(match.teams.map((t) => [t.team_id, t]));
  const ids = [...new Set(players.map((p) => p.team))];
  const groups = ids.map((id) => {
    const members = players.filter((p) => p.team === id);
    const own = id === me?.team;
    const paired = ids.length === 2 && !!me?.team;
    const team: TeamSummary = teams.get(id) ?? {
      team_id: id,
      won: paired && match.won != null ? (own ? match.won : !match.won) : null,
      rounds_won: paired ? (own ? match.rounds_won : match.rounds_lost) : null,
    };
    return { team, players: members, total: members.reduce((sum, p) => sum + (p.score ?? 0), 0) };
  }).sort((a, b) => Number(b.team.won === true) - Number(a.team.won === true)
    || (b.team.rounds_won ?? 0) - (a.team.rounds_won ?? 0) || b.total - a.total);
  const solo = groups.length > 2 && groups.every((g) => g.players.length === 1);
  return { me, players, groups, solo };
}
