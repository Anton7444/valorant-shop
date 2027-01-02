import AgentPortrait from '../../components/AgentPortrait';
import { tencentBoard, type ScoreRow } from '../../utils/scoreboard';
import { matchAgent, matchMap, mobileMap } from '../../utils/matchAssets';
import { useText, type Translate } from '../../context/useText';
import { normalizeQueue } from '../../context/translate';
import { useEffect, useState } from 'react';
import * as api from '../../api/client';
import type { CNPlayer, MatchSummary, TeamSummary } from '../../types';
import { useBackgroundBrightness } from '../../utils/backgroundArt';
import { useRankIcons } from '../../hooks/useRankIcons';
import { useLanguage } from '../../context/useLanguage';
import { localizedName } from '../../context/languageNames';
import ScrollFade from '../../components/ScrollFade';
import { staggerStyle, trackPointer } from '../../utils/spotlight';

const COLUMNS: { key: string; label: string; render: (p: ScoreRow) => React.ReactNode }[] = [
  { key: 'acs', label: 'ACS', render: (p) => p.acs },
  { key: 'k', label: 'K', render: (p) => p.kills },
  { key: 'd', label: 'D', render: (p) => p.deaths },
  { key: 'a', label: 'A', render: (p) => p.assists },
  {
    key: 'pm',
    label: '+/-',
    render: (p) => p.plus_minus == null ? null : (
      <span className={p.plus_minus > 0 ? 'text-accent-teal' : p.plus_minus < 0 ? 'text-accent-red' : ''}>
        {p.plus_minus > 0 ? `+${p.plus_minus}` : p.plus_minus}
      </span>
    ),
  },
  { key: 'kd', label: 'K/D', render: (p) => p.kd?.toFixed(1) },
  {
    key: 'dda',
    label: 'DDΔ',
    render: (p) => p.dda == null ? null : (
      <span className={p.dda > 0 ? 'text-accent-teal' : p.dda < 0 ? 'text-accent-red' : ''}>
        {p.dda > 0 ? `+${p.dda}` : p.dda}
      </span>
    ),
  },
  { key: 'adr', label: 'ADR', render: (p) => p.adr == null ? null : Math.round(p.adr) },
  { key: 'hs', label: 'HS%', render: (p) => p.hs_pct == null ? null : `${Math.round(p.hs_pct)}%` },
  { key: 'fk', label: 'FK', render: (p) => p.first_kills },
  { key: 'fd', label: 'FD', render: (p) => p.first_deaths },
];

// "TEAM_1" -> "Team 1"; names like "Red" / "Blue" are kept.
function teamLabel(teamId: string, tr: Translate): string {
  const numbered = /^team_?(\d+)$/i.exec(teamId);
  return numbered ? tr('Team {0}', numbered[1]) : tr(teamId);
}

function Scoreboard({ match }: { match: { players: ScoreRow[]; teams: TeamSummary[] } }) {
  const allColumns = match.players.some((p) => p.plants != null || p.defuses != null) ? [
    ...COLUMNS,
    { key: 'plants', label: 'Plants', render: (p: ScoreRow) => p.plants },
    { key: 'defuses', label: 'Defuses', render: (p: ScoreRow) => p.defuses },
  ] : COLUMNS;
  const tr = useText();
  const { localizedNames } = useLanguage();
  const rankIcons = useRankIcons();
  // Group players by team (a mode without teams is one group), best team first:
  // winners, then rounds won, then the team's combined score.
  const grouped = match.teams.length
    ? match.teams
        .map((team) => {
          const players = match.players.filter((p) => p.team_id === team.team_id);
          return { team, players, total: players.reduce((sum, p) => sum + (p.score ?? 0), 0) };
        })
        .sort(
          (a, b) =>
            Number(b.team.won === true) - Number(a.team.won === true) ||
            (b.team.rounds_won ?? 0) - (a.team.rounds_won ?? 0) ||
            b.total - a.total,
        )
    : [{ team: null, players: match.players, total: 0 }];
  // A statistic nobody has (Tencent sends no DDΔ or first deaths) would only be a column of dashes.
  const columns = allColumns.filter((c) => match.players.some((p) => c.render(p) != null));

  // Free-for-all modes (e.g. Ability Draft Arena) make every player their own "team" with a
  // player-id as its name; show one ranked list instead of a header per player.
  const freeForAll = grouped.length > 2 && grouped.every((g) => g.players.length <= 1);
  const groups = freeForAll
    ? [{ team: null, players: grouped.flatMap((g) => g.players), total: 0 }]
    : grouped;
  // In a free-for-all every player is their own team: show their placement, green for the winner.
  const placements = new Map<string, { place: number; won: boolean | null }>();
  if (freeForAll) {
    grouped.forEach((g, i) => g.players.forEach((p) => placements.set(p.puuid, { place: i + 1, won: g.team?.won ?? null })));
  }

  const noRounds = match.teams.every((t) => !t.rounds_won);

  return (
    <ScrollFade className="border-t border-border bg-bg-primary/40">
      {groups.map(({ team, players }, groupIndex) => {
        const color =
          team?.won === true ? 'var(--color-accent-teal)' : team?.won === false ? 'var(--color-accent-red)' : 'var(--color-text-secondary)';
        return (
          <table key={team?.team_id ?? groupIndex} className="w-full min-w-[820px] table-fixed border-collapse text-sm">
            {/* Fixed widths keep both teams' columns lined up */}
            <colgroup>
              <col className="w-[30%]" />
              <col className="w-[7%]" />
              {columns.map((c) => <col key={c.key} />)}
            </colgroup>
            <thead>
              <tr className="text-[11px] uppercase tracking-wider text-text-secondary" style={{ backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)` }}>
                <th className="px-3 py-2 text-left font-semibold" style={{ color }}>
                  {team
                    ? `${groups.length > 2 ? `#${groupIndex + 1} · ` : ''}${teamLabel(team.team_id, tr)}${team.rounds_won !== null && !noRounds ? ` · ${team.rounds_won}` : ''}`
                    : tr('Players')}
                </th>
                <th className="px-2 py-2 text-left font-semibold">{tr('Rank')}</th>
                {columns.map((c) => (
                  <th key={c.key} title={tr(c.label)} aria-label={tr(c.label)} className="whitespace-nowrap px-1.5 py-2 text-right font-semibold">
                    {c.label.length > 3 ? tr(c.label) : c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {players.map((player) => {
                const fallback = matchAgent(player.agent_name, player.agent_uuid)?.names[tr.locale] ?? player.agent_name;
                const agent = player.agent_uuid ? localizedName(player.agent_uuid, fallback, localizedNames) : player.agent_name;
                return (
                  <tr key={player.puuid} className={player.is_me ? 'bg-white/5' : ''}>
                    <td className="px-3 py-1.5">
                      <div className="flex items-center gap-2.5">
                        {placements.has(player.puuid) && (
                          <span
                            className="w-7 shrink-0 text-right text-xs font-bold"
                            style={{
                              color:
                                placements.get(player.puuid)!.won === true
                                  ? 'var(--color-accent-teal)'
                                  : placements.get(player.puuid)!.won === false
                                    ? 'var(--color-accent-red)'
                                    : 'var(--color-text-secondary)',
                            }}
                          >
                            #{placements.get(player.puuid)!.place}
                          </span>
                        )}
                        <div className="relative shrink-0">
                          {player.agent_icon ? (
                            <img src={player.agent_icon} alt={agent} onError={(e) => {
                              if (e.currentTarget.src === player.agent_icon) e.currentTarget.src = api.thumb(player.agent_icon, 160);
                            }} loading="lazy" className="h-9 w-9 rounded-sm bg-bg-secondary object-cover" />
                          ) : (
                            <div className="h-9 w-9 rounded-sm bg-bg-secondary" />
                          )}
                          {player.level !== null && (
                            <span className="absolute -bottom-1 left-0 rounded-sm bg-black/70 px-1 text-[9px] leading-tight text-white">
                              {player.level}
                            </span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-text-primary">
                            {player.game_name ?? <span className="text-text-secondary">{tr('Hidden')}</span>}
                            {player.tag_line && <span className="ml-1 text-xs text-text-secondary">#{player.tag_line}</span>}
                          </div>
                          {player.agent_uuid && <div className="truncate text-[11px] text-text-secondary">{agent}</div>}
                        </div>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-xs text-text-secondary">
                      {rankIcons[player.rank.toLowerCase()] ? (
                        <img src={rankIcons[player.rank.toLowerCase()]} alt={tr.rank(player.rank)} title={tr.rank(player.rank)} className="h-8 w-8 object-contain" />
                      ) : (
                        tr.rank(player.rank)
                      )}
                    </td>
                    {columns.map((c) => (
                      <td key={c.key} className="whitespace-nowrap px-1.5 py-1.5 text-right font-semibold tabular-nums text-text-primary">
                        {c.render(player) ?? '–'}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        );
      })}
    </ScrollFade>
  );
}

/* Rank change of a ranked match: the rank badge in a ring that fills to the rating after the match,
   a green up / red down arrow on top and the points gained or lost. */
function RankChange({ rr, rank, after, image, compact = false }: { rr: number; rank?: string | null; after?: number | null; image?: string | null; compact?: boolean }) {
  const tr = useText();
  const icons = useRankIcons();
  const icon = image || (rank ? icons[rank.toLowerCase()] : undefined);
  const color = rr > 0 ? '#34d399' : rr < 0 ? '#fb7185' : '#cbd5e1';
  const radius = 19;
  const circumference = 2 * Math.PI * radius;
  const filled = after != null ? Math.min(1, Math.max(0, after / 100)) : 1;
  return (
    <div className="flex shrink-0 items-center gap-1.5" title={rank ? `${tr.rank(rank)}${after != null ? ` · ${after} RR` : ''}` : undefined}>
      <div className={`relative ${compact ? 'h-9 w-9' : 'h-12 w-12'}`}>
        <svg viewBox="0 0 48 48" className="h-full w-full -rotate-90" aria-hidden="true">
          <circle cx="24" cy="24" r={radius} fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="3" />
          <circle
            cx="24" cy="24" r={radius} fill="none" stroke={color} strokeWidth="3" strokeLinecap="round"
            strokeDasharray={`${circumference * filled} ${circumference}`}
          />
        </svg>
        {icon && <img src={icon} alt={rank ?? ''} className={`absolute object-contain ${compact ? 'inset-[7px] h-[22px] w-[22px]' : 'inset-[9px] h-[30px] w-[30px]'}`} />}
        <svg viewBox="0 0 12 12" className="absolute -top-1 left-1/2 h-3.5 w-3.5 -translate-x-1/2 rounded-full bg-slate-950 p-px" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={rr >= 0 ? 'M2.5 7.5L6 4l3.5 3.5' : 'M2.5 4.5L6 8l3.5-3.5'} />
        </svg>
      </div>
      <div className="leading-none">
        <div className={`${compact ? 'text-base' : 'text-xl'} font-bold tabular-nums`} style={{ color }}>{rr > 0 ? '+' : ''}{rr}</div>
        <div className="mt-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-300">RR</div>
      </div>
    </div>
  );
}

function MatchBoard({ match, onLoaded }: { match: MatchSummary; onLoaded: (id: string, rows: CNPlayer[]) => void }) {
  const tr = useText();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const { cn_page, match_id, cn_game } = match;
  useEffect(() => {
    if (!cn_page) return;
    let active = true;
    api.getScoreboard(match_id, cn_page, cn_game ?? 'pc').then((rows) => {
      if (!active) return;
      if (rows.length) onLoaded(match_id, rows);
      else setFailed(true);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [cn_page, match_id, cn_game, attempt, onLoaded]);
  return failed ? (
    <button type="button" className="w-full py-3 text-xs text-accent-teal" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>
      {tr('Retry scoreboard')}
    </button>
  ) : <p role="status" className="py-3 text-center text-xs text-text-secondary">{tr('Loading…')}</p>;
}

export default function MatchRow({ match, index, board, onLoaded }: {
  match: MatchSummary;
  index: number;
  board?: ReturnType<typeof tencentBoard>;
  onLoaded: (id: string, rows: CNPlayer[]) => void;
}) {
  const cn = !!match.cn_page;
  const tr = useText();
  const { localizedNames } = useLanguage();
  const artBrightness = useBackgroundBrightness();
  const me = (board ?? match).players.find((p) => p.is_me);
  // Modes without round wins (e.g. Ability Draft Arena) report 0:0 for everyone.
  const noRounds = match.rounds_won === 0 && match.rounds_lost === 0;
  const result = noRounds || (match.won === null && match.rounds_won === null) ? 'Match' : match.won === true ? 'Win' : match.won === false ? 'Loss' : 'Draw';
  const color =
    match.won === true ? 'var(--color-accent-teal)' : match.won === false ? 'var(--color-accent-red)' : 'var(--color-text-secondary)';
  const hero = cn ? matchAgent(match.agent_name, match.agent_uuid) : undefined;
  const map = cn ? matchMap(match.map_name, match.map_uuid) : undefined;
  const agent = hero?.names[tr.locale] ?? localizedName(match.agent_uuid ?? '', match.agent_name, localizedNames);
  const phoneMap = cn ? mobileMap(match.map_name, tr.locale) : undefined;
  const mapName = phoneMap?.name ?? map?.names[tr.locale] ?? localizedName(match.map_uuid ?? '', match.map_name, localizedNames);
  const title = [mapName, agent].filter((s) => s && !/^(unknown|未知)$/i.test(s)).join(' · ');
  const rr = normalizeQueue(match.queue).toLowerCase() === 'competitive' ? match.rr_change : null;
  const mapId = map?.uuid ?? match.map_uuid;
  const mapArt = mapId ? `https://media.valorant-api.com/maps/${mapId}/splash.png` : null;
  const expandable = cn || match.players.length > 0;
  const minutes = Math.round(match.length_secs / 60);
  const kd = match.deaths === 0 ? match.kills.toFixed(1) : (match.kills / match.deaths).toFixed(2);
  const [open, setOpen] = useState(false);
  // The scoreboard is built the first time a match is opened, then kept so it can animate shut.
  const [built, setBuilt] = useState(false);

  function toggle() {
    if (open) {
      setOpen(false);
      return;
    }
    if (built) {
      setOpen(true);
      return;
    }
    // Mount it collapsed first, then open on a later frame so the height can animate.
    setBuilt(true);
    requestAnimationFrame(() => requestAnimationFrame(() => setOpen(true)));
  }

  return (
    <li
      className="card-motion card-motion-flat card-spotlight overflow-hidden rounded-lg border border-border bg-bg-card"
      onPointerMove={trackPointer}
      style={staggerStyle(index < 20 ? 6 + index : 0)}
    >
      <button
        type="button"
        onClick={toggle}
        disabled={!expandable}
        aria-expanded={expandable ? open : undefined}
        className="no-press relative isolate flex w-full items-center gap-2 overflow-hidden p-2.5 text-left sm:gap-4 sm:p-3"
      >
        {(mapArt || phoneMap) && (
          <span aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
            <img src={phoneMap?.image ?? (cn ? api.thumb(mapArt!) : mapArt!)} referrerPolicy={phoneMap ? 'no-referrer' : undefined} loading="lazy" decoding="async" fetchPriority="low" alt="" className={`h-full w-full ${phoneMap ? 'object-contain' : 'object-cover'}`} style={{ opacity: artBrightness / 100 }} onError={(event) => { event.currentTarget.hidden = true; }} />
            <span className="absolute inset-0 bg-[linear-gradient(90deg,#0b1521eb_0%,#0b1521bc_28%,#0b152152_53%,#0b1521d9_78%,#0b1521f2_100%)] max-sm:bg-black/35" />
          </span>
        )}
        <div className="h-10 w-0.5 shrink-0 self-stretch rounded-full" style={{ backgroundColor: color }} />
        <AgentPortrait name={agent} icon={match.agent_icon} uuid={hero?.uuid ?? match.agent_uuid} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-display text-sm uppercase tracking-widest" style={{ color }}>
              {tr(result)}
            </span>
            {!noRounds && match.rounds_won !== null && match.rounds_lost !== null && (
              <span className="whitespace-nowrap text-sm font-semibold text-text-primary">
                {match.rounds_won} : {match.rounds_lost}
              </span>
            )}
          </div>
          <div className="text-xs text-slate-200 sm:truncate">
            {title && <span className="block sm:inline">{title}<span className="hidden sm:inline"> · </span></span>}
            {tr.mode(match.queue)}
          </div>
        </div>
        {/* Date and rank change share one fixed-width block: a match without a rank change has its date
            moved over to the right, next to the stats, instead of leaving a gap */}
        <div className="hidden shrink-0 items-center justify-end gap-2 sm:flex md:w-[13.5rem]">
          <div className="hidden w-28 shrink-0 text-right text-xs text-slate-200 sm:block">
            <div>{match.started_at > 0 && new Date(match.started_at).toLocaleString(tr.locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
            {minutes > 0 && <div>{minutes} {tr('min')}</div>}
          </div>
          {rr != null && <RankChange rr={rr} rank={match.rank_after} after={match.rr_after} image={match.rank_icon} />}
        </div>
        <div className="hidden w-[8.5rem] shrink-0 items-center justify-between text-center md:flex">
          {me && !noRounds &&
            [
              ['ACS', me.acs || '–'],
              ['ADR', me.adr ? me.adr.toFixed(0) : '–'],
              ['HS%', me.hs_pct ? `${me.hs_pct}%` : '–'],
            ].map(([label, value]) => (
              <div key={label} className="w-10">
                <div className="text-sm font-bold tabular-nums text-text-primary">{value}</div>
                <div className="text-[10px] uppercase tracking-wider text-slate-300">{label}</div>
              </div>
            ))}
        </div>
        <div className="shrink-0 text-right sm:w-24">
          <div className="text-sm font-semibold text-text-primary">
            {match.kills} / {match.deaths} / {match.assists}
          </div>
          <div className="text-[11px] text-slate-200">K/D {kd}</div>
          {/* Phones have no room for the rank change in its own column, so it sits under the stats */}
          {rr != null && (
            <div className="mt-1 flex justify-end sm:hidden">
              <RankChange rr={rr} rank={match.rank_after} after={match.rr_after} image={match.rank_icon} compact />
            </div>
          )}
        </div>
        {expandable && <svg
          className={`h-4 w-4 shrink-0 text-text-secondary transition-transform ${open ? 'rotate-180' : ''}`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>}
      </button>
      {built && expandable && (
        // 0fr -> 1fr animates the height without measuring it
        <div
          inert={!open}
          className={`grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] ${
            open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
          }`}
        >
          <div className="min-h-0 overflow-hidden">
            {match.cn_page && !board
              ? <MatchBoard match={match} onLoaded={onLoaded} />
              : <Scoreboard match={board ?? match} />}
          </div>
        </div>
      )}
    </li>
  );
}
