import type { CNPlayer, MatchSummary, PlayerRow, TeamSummary } from '../types';
import { matchAgent } from './matchAssets.ts';

// The international scoreboard expects a roster and team results. Keep absent
// statistics null so they can't be mistaken for real zeros.
export type ScoreRow = {
  [K in keyof PlayerRow]: PlayerRow[K] extends number ? number | null : PlayerRow[K];
} & Pick<Partial<CNPlayer>, 'plants' | 'defuses'>;

export function tencentBoard(match: MatchSummary, rows: CNPlayer[]) {
  const players: ScoreRow[] = rows.map((p, index) => {
    const hero = matchAgent(p.agent);
    const [name, tag] = p.name.split('#');
    const { kills, deaths } = p;
    return {
      puuid: String(index), game_name: name || null, tag_line: tag || null,
      team_id: p.team, is_me: p.is_me, agent_name: p.agent, agent_uuid: hero?.uuid ?? null,
      agent_icon: hero ? `https://media.valorant-api.com/agents/${hero.uuid}/displayicon.png` : '',
      level: null, rank: p.rank, score: null, acs: p.acs, kills, deaths, assists: p.assists,
      plus_minus: kills != null && deaths != null ? kills - deaths : null,
      kd: kills != null && deaths != null ? kills / Math.max(deaths, 1) : null,
      dda: null, adr: p.adr ?? null, hs_pct: p.hs_pct, first_kills: p.first_kills,
      first_deaths: null, plants: p.plants, defuses: p.defuses,
    };
  });
  const mine = rows.find((p) => p.is_me);
  const ids = [...new Set(rows.map((p) => p.team))];
  const paired = ids.length === 2 && !!mine?.team && !ids.includes('');
  const teams: TeamSummary[] = ids.filter(Boolean).length === ids.length ? ids.map((team_id) => {
    const own = team_id === mine?.team;
    return {
      team_id,
      won: paired && match.won != null ? (own ? match.won : !match.won) : null,
      rounds_won: paired ? (own ? match.rounds_won : match.rounds_lost) : null,
    };
  }) : [];
  return { players, teams, mine };
}
