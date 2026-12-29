import AgentPortrait from '../components/AgentPortrait';
import { tencentBoard, type ScoreRow } from '../utils/scoreboard';
import { matchAgent, matchMap } from '../utils/matchAssets';
import { normalizeQueue } from '../context/translate';
import { useText, type Translate } from '../context/useText';
import RollingNumber from '../components/RollingNumber';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import * as api from '../api/client';
import type { AgentInfo, CNPlayer, MatchSummary, ProfileResponse, TeamSummary } from '../types';
import { useWeapons } from '../hooks/useWeapons';
import { useBackgroundBrightness } from '../utils/backgroundArt';
import { useRankIcons } from '../hooks/useRankIcons';
import { useLanguage } from '../context/useLanguage';
import { localizedName } from '../context/languageNames';
import AppHeader from '../components/AppHeader';
import ScrollFade from '../components/ScrollFade';
import { useRovingArrows } from '../hooks/useRovingArrows';
import { ProfileSkeleton } from '../components/Skeletons';
import { staggerStyle, trackPointer } from '../utils/spotlight';

function SectionTitle({ children, hint, index = 4 }: { children: React.ReactNode; hint?: string; index?: number }) {
  return (
    <div className="rise-in mb-4 flex items-baseline gap-3" style={staggerStyle(index)}>
      <h2 className="font-display text-xl uppercase tracking-[0.18em] text-text-primary">{children}</h2>
      {hint && <span className="text-xs text-text-secondary">{hint}</span>}
    </div>
  );
}

function Unavailable({ what }: { what: string }) {
  const tr = useText();
  return <p className="py-6 text-sm text-text-secondary">{tr('{0} could not be loaded right now.', what)}</p>;
}

function CurrencyTile({
  label,
  value,
  accent,
  index,
}: {
  label: string;
  value: number | undefined;
  accent?: string;
  index: number;
}) {
  return (
    <div className="rise-in rounded-lg border border-border bg-bg-card px-4 py-3" style={staggerStyle(index)}>
      <div className="text-[11px] uppercase tracking-widest text-text-secondary">{label}</div>
      <div className="mt-1 text-2xl font-semibold" style={{ color: accent ?? 'var(--color-text-primary)' }}>
        <RollingNumber value={value ?? 0} />
      </div>
    </div>
  );
}

const ROLE_ORDER = ['Duelist', 'Initiator', 'Controller', 'Sentinel'];

const ROLE_NAMES: Record<string, Record<string, string>> = {
  'zh-TW': { Duelist: '決鬥者', Initiator: '先鋒', Controller: '控場者', Sentinel: '哨衛' },
  'zh-CN': { Duelist: '决斗者', Initiator: '先锋', Controller: '控场者', Sentinel: '哨卫' },
};

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-sm border px-2.5 py-1 text-xs font-semibold uppercase tracking-wider transition-colors ${
        active
          ? 'border-accent-red bg-accent-red/10 text-text-primary'
          : 'border-border bg-bg-secondary text-text-secondary hover:text-text-primary'
      }`}
    >
      {children}
    </button>
  );
}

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
  { key: 'adr', label: 'ADR', render: (p) => p.adr?.toFixed(1) },
  { key: 'hs', label: 'HS%', render: (p) => p.hs_pct == null ? null : `${p.hs_pct}%` },
  { key: 'fk', label: 'FK', render: (p) => p.first_kills },
  { key: 'fd', label: 'FD', render: (p) => p.first_deaths },
];

// "TEAM_1" -> "Team 1"; names like "Red" / "Blue" are kept.
function teamLabel(teamId: string, tr: Translate): string {
  const numbered = /^team_?(\d+)$/i.exec(teamId);
  return numbered ? tr('Team {0}', numbered[1]) : tr(teamId);
}

function Scoreboard({ match }: { match: { players: ScoreRow[]; teams: TeamSummary[] } }) {
  const columns = match.players.some((p) => p.plants != null || p.defuses != null) ? [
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
                  <th key={c.key} title={tr(c.label)} aria-label={tr(c.label)} className="px-2 py-2 text-right font-semibold">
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
                      <td key={c.key} className="px-2 py-1.5 text-right font-semibold tabular-nums text-text-primary">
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
function RankChange({ rr, rank, after, compact = false }: { rr: number; rank?: string | null; after?: number | null; compact?: boolean }) {
  const tr = useText();
  const icons = useRankIcons();
  const icon = rank ? icons[rank.toLowerCase()] : undefined;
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
  const { cn_page, match_id } = match;
  useEffect(() => {
    if (!cn_page) return;
    let active = true;
    api.getScoreboard(match_id, cn_page).then((rows) => {
      if (!active) return;
      if (rows.length) onLoaded(match_id, rows);
      else setFailed(true);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [cn_page, match_id, attempt, onLoaded]);
  return failed ? (
    <button type="button" className="w-full py-3 text-xs text-accent-teal" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>
      {tr('Retry scoreboard')}
    </button>
  ) : <p role="status" className="py-3 text-center text-xs text-text-secondary">{tr('Loading…')}</p>;
}

function MatchRow({ match, index, board, onLoaded }: {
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
  const mapName = map?.names[tr.locale] ?? localizedName(match.map_uuid ?? '', match.map_name, localizedNames);
  const title = [mapName, agent].filter((s) => s && !/^(unknown|未知)$/i.test(s)).join(' · ');
  const rr = match.queue.toLowerCase() === 'competitive' ? match.rr_change : null;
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
        {mapArt && (
          <span aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
            <img src={cn ? api.thumb(mapArt) : mapArt} loading="lazy" decoding="async" fetchPriority="low" alt="" className="h-full w-full object-cover" style={{ opacity: artBrightness / 100 }} onError={(event) => { event.currentTarget.hidden = true; }} />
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
          {rr != null && <RankChange rr={rr} rank={match.rank_after} after={match.rr_after} />}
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
              <RankChange rr={rr} rank={match.rank_after} after={match.rr_after} compact />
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

/* Body figure with one zone lit up (head, body or legs) in place of a text label */
const FIG_HEAD = '112,66 128,60 150,65 153,98 139,120 122,120 109,100';
const FIG_BODY = '131,130 97,134 62,168 44,228 39,318 62,332 64,296 79,236 90,190 93,268 131,310';
const FIG_LEG = '84,284 124,322 106,412 94,502 94,540 60,540 68,503 76,410';
const FIG_MIRROR = 'translate(262 0) scale(-1 1)';

function BodyFigure({ zone }: { zone: 'head' | 'body' | 'legs' }) {
  const tr = useText();
  const fill = (z: string) => (z === zone ? 'var(--color-accent-red)' : '#8a9096');
  return (
    <svg viewBox="30 55 203 490" className="h-20 w-8 shrink-0" role="img" aria-label={tr(zone)}>
      <title>{tr(zone)}</title>
      <polygon points={FIG_HEAD} fill={fill('head')} />
      <g fill={fill('body')}>
        <polygon points={FIG_BODY} />
        <polygon points={FIG_BODY} transform={FIG_MIRROR} />
      </g>
      <g fill={fill('legs')}>
        <polygon points={FIG_LEG} />
        <polygon points={FIG_LEG} transform={FIG_MIRROR} />
      </g>
    </svg>
  );
}

/* Performance: shot placement, per-role record and weapon kills, all from the loaded matches. */
function PerformanceSection({
  matches,
  agents,
  roleLabel,
  language,
}: {
  matches: MatchSummary[];
  agents: ProfileResponse['agents'];
  roleLabel: (role: string) => string;
  language: string;
}) {
  const tr = useText();
  const weapons = useWeapons(language);
  const [showAllWeapons, setShowAllWeapons] = useState(false);

  const hits = matches.reduce(
    (acc, m) => ({ head: acc.head + (m.head_hits ?? 0), body: acc.body + (m.body_hits ?? 0), leg: acc.leg + (m.leg_hits ?? 0) }),
    { head: 0, body: 0, leg: 0 },
  );
  const totalHits = hits.head + hits.body + hits.leg;

  const roleOf = new Map(agents.map((a) => [a.uuid, a]));
  const roleStats = new Map<string, { games: number; wins: number; losses: number; k: number; d: number; a: number; icon: string }>();
  for (const m of matches) {
    const agent = m.agent_uuid ? roleOf.get(m.agent_uuid) : undefined;
    if (!agent?.role) continue;
    const r = roleStats.get(agent.role) ?? { games: 0, wins: 0, losses: 0, k: 0, d: 0, a: 0, icon: agent.role_icon ?? '' };
    r.games += 1;
    if (m.won === true) r.wins += 1;
    if (m.won === false) r.losses += 1;
    r.k += m.kills;
    r.d += m.deaths;
    r.a += m.assists;
    roleStats.set(agent.role, r);
  }

  const kills = new Map<string, number>();
  for (const m of matches) {
    for (const [id, n] of Object.entries(m.weapon_kills ?? {})) {
      const key = weapons[id] ? id : 'ability';
      kills.set(key, (kills.get(key) ?? 0) + n);
    }
  }
  const weaponRows = [...kills].sort((a, b) => b[1] - a[1]);
  const topKills = weaponRows[0]?.[1] ?? 1;
  const shownWeapons = showAllWeapons ? weaponRows : weaponRows.slice(0, 5);
  const pct = (n: number) => (totalHits ? ((100 * n) / totalHits).toFixed(1) : '0.0');

  if (!matches.length) return null;
  const partial = matches.some((m) => m.cn_page);
  const withHits = matches.filter((m) => m.head_hits != null && m.body_hits != null && m.leg_hits != null).length;
  const hint = partial ? tr('{0} matches · Hit data for {1}', matches.length, withHits)
    : tr('From {0} loaded matches (follows the mode filter)', matches.length);
  return (
    <section>
      <SectionTitle hint={hint}>{tr('Performance')}</SectionTitle>

      <div className="grid grid-cols-3 gap-3 rounded-lg border border-border bg-bg-card p-4">
        {([['head', hits.head], ['body', hits.body], ['legs', hits.leg]] as const).map(([zone, n]) => (
          <div key={zone} className="flex items-center gap-3 max-[420px]:flex-col max-[420px]:text-center">
            <BodyFigure zone={zone} />
            <div>
              <div className="text-2xl font-bold tabular-nums text-text-primary">{partial && !withHits ? '—' : `${pct(n)}%`}</div>
              <div className="text-xs tabular-nums text-text-secondary">{partial && !withHits ? tr(zone) : n.toLocaleString()}</div>
            </div>
          </div>
        ))}
      </div>

      {roleStats.size > 0 && (
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {[...roleStats]
            .sort((a, b) => b[1].games - a[1].games)
            .map(([role, r]) => {
              const decided = r.wins + r.losses;
              return (
                <div key={role} className="rounded-lg border border-border bg-bg-card p-3">
                  <div className="flex items-center gap-2">
                    {r.icon && <img src={r.icon} alt={roleLabel(role)} title={roleLabel(role)} className="h-8 w-8 object-contain" />}
                    <span className="text-sm font-semibold text-text-primary">{roleLabel(role)}</span>
                    <span className="flex-1" />
                    <span className="text-xs text-text-secondary">{r.games} {tr('games')}</span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-bg-secondary">
                    <div className="h-full rounded-full bg-accent-red" style={{ width: `${decided ? (100 * r.wins) / decided : 0}%` }} />
                  </div>
                  <dl className="mt-3 grid grid-cols-3 text-center">
                    <div><dd className="font-semibold tabular-nums text-text-primary">{decided ? Math.round((100 * r.wins) / decided) : 0}%</dd><dt className="text-[11px] text-text-secondary">{tr('Win rate')}</dt></div>
                    <div><dd className="font-semibold tabular-nums text-text-primary">{r.wins}-{r.losses}</dd><dt className="text-[11px] text-text-secondary">{tr('W-L')}</dt></div>
                    <div><dd className="font-semibold tabular-nums text-text-primary">{((r.k + r.a) / (r.d || 1)).toFixed(2)}</dd><dt className="text-[11px] text-text-secondary">KDA</dt></div>
                  </dl>
                </div>
              );
            })}
        </div>
      )}

      {weaponRows.length > 0 && (
        <div className="mt-4 rounded-lg border border-border bg-bg-card p-4">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-text-secondary">{tr('Kills by weapon')}</h3>
          <ul className="space-y-2">
            {shownWeapons.map(([id, n]) => {
              const w = weapons[id];
              return (
                <li key={id} className="flex items-center gap-3">
                  <div className="flex h-10 w-20 shrink-0 items-center justify-center rounded-sm bg-bg-secondary">
                    {w?.icon ? (
                      <img src={w.icon} alt="" loading="lazy" className="max-h-8 max-w-[4.5rem] object-contain" />
                    ) : (
                      <svg viewBox="0 0 24 24" className="h-6 w-6 text-text-secondary" fill="none" stroke="currentColor" strokeWidth="1.6" role="img" aria-label={tr('Abilities')}>
                        <path d="M13 2 4 14h7l-1 8 9-12h-7z" strokeLinejoin="round" />
                      </svg>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2 text-sm">
                      <span className="truncate text-text-primary">{w?.name ?? tr('Abilities')}</span>
                      <span className="font-semibold tabular-nums text-text-primary">{n}</span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-bg-secondary">
                      <div className="h-full rounded-full bg-accent-red" style={{ width: `${(100 * n) / topKills}%` }} />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          {weaponRows.length > 5 && (
            <button type="button" onClick={() => setShowAllWeapons((v) => !v)} className="mt-3 w-full rounded-sm bg-bg-secondary py-2 text-xs text-text-secondary transition-colors hover:text-text-primary">
              {showAllWeapons ? tr('Show less') : tr('All weapons')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export default function ProfilePage() {
  const tr = useText();
  const { state, dispatch } = useAuth();
  const cn = state.puuid?.startsWith('cn:');
  const navigate = useNavigate();
  const { localizedNames } = useLanguage();
  const [profile, setProfile] = useState<ProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [attempt, setAttempt] = useState(0);
  function retry() {
    setLoading(true);
    setError(null);
    setAttempt((n) => n + 1);
  }

  useEffect(() => {
    let current = true;
    api
      .getProfile()
      .then((res) => { if (current) setProfile(res); })
      .catch((err) => {
        if (!current) return;
        const message = err instanceof Error ? err.message : 'Failed to load profile';
        if (message.includes('401') || message.includes('Not authenticated') || message.includes('Session expired')) {
          dispatch({ type: 'LOGOUT' });
          navigate('/', { replace: true });
          return;
        }
        setError(message);
      })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [attempt, dispatch, navigate]);

  // Older matches fetched with "Load more" (the first 20 come with the profile).
  const [moreMatches, setMoreMatches] = useState<MatchSummary[]>([]);
  const [nextStart, setNextStart] = useState(20);
  const [hasMore, setHasMore] = useState<boolean | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const canLoadMore = hasMore ?? profile?.has_more_matches ?? false;
  const [details, setDetails] = useState(new Map<string, CNPlayer[]>());
  const onLoaded = useCallback((id: string, rows: CNPlayer[]) => {
    setDetails((prev) => new Map(prev).set(id, rows));
  }, []);
  const allMatches = useMemo(() => [...(profile?.matches ?? []), ...moreMatches], [profile, moreMatches]);

  function loadMore() {
    setLoadingMore(true);
    setMoreError(null);
    api
      .getMatches(nextStart)
      .then((res) => {
        setMoreMatches((cur) => {
          const seen = new Set(cur.map((m) => m.match_id).concat((profile?.matches ?? []).map((m) => m.match_id)));
          return [...cur, ...res.matches.filter((m) => !seen.has(m.match_id))];
        });
        setNextStart((n) => n + (cn ? 20 : 10));
        setHasMore(res.has_more && (!cn || res.matches.some((m) => !allMatches.some((old) => old.match_id === m.match_id))));
      })
      .catch((err) => setMoreError(err instanceof Error ? err.message : 'Failed to load more matches'))
      .finally(() => setLoadingMore(false));
  }

  const roleRowRef = useRovingArrows<HTMLDivElement>();
  const modeRowRef = useRovingArrows<HTMLDivElement>();
  const [queueFilter, setQueueFilter] = useState<Set<string>>(new Set());
  // Game modes that actually appear in the loaded matches, most played first.
  const queues = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of allMatches) {
      const q = normalizeQueue(m.queue);
      counts.set(q, (counts.get(q) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1]);
  }, [allMatches]);
  const visibleMatches = allMatches.filter(
    (m) => queueFilter.size === 0 || queueFilter.has(normalizeQueue(m.queue)),
  );
  const boards = useMemo(() => {
    const result = new Map<string, ReturnType<typeof tencentBoard>>();
    for (const match of allMatches) {
      const rows = details.get(match.match_id);
      if (rows) result.set(match.match_id, tencentBoard(match, rows));
    }
    return result;
  }, [details, allMatches]);
  const performanceMatches = visibleMatches.map((m) => {
    if (!m.cn_page) return m;
    const me = boards.get(m.match_id)?.mine;
    const hasHits = me?.head_hits != null && me.body_hits != null && me.leg_hits != null;
    return {
      ...m, agent_uuid: matchAgent(m.agent_name, m.agent_uuid)?.uuid ?? m.agent_uuid,
      head_hits: hasHits ? me.head_hits! : undefined,
      body_hits: hasHits ? me.body_hits! : undefined,
      leg_hits: hasHits ? me.leg_hits! : undefined,
    };
  });
  const [roleFilter, setRoleFilter] = useState<Set<string>>(new Set());
  const { language } = useLanguage();
  const agents = useMemo(() => {
    if (!cn || profile?.agents.length) return profile?.agents ?? [];
    // A match proves that an agent was played, not that the account owns it.
    const recent = new Map<string, AgentInfo>();
    for (const m of allMatches) {
      const hero = matchAgent(m.agent_name, m.agent_uuid);
      if (!hero || recent.has(hero.uuid)) continue;
      recent.set(hero.uuid, {
        uuid: hero.uuid, role: hero.role, name: hero.names[language], owned: null,
        icon: `https://media.valorant-api.com/agents/${hero.uuid}/displayicon.png`,
      });
    }
    return [...recent.values()];
  }, [profile, allMatches, language, cn]);
  const roles = useMemo(() => {
    const present = new Set(agents.map((a) => a.role).filter(Boolean));
    return [...ROLE_ORDER.filter((r) => present.has(r)), ...[...present].filter((r) => !ROLE_ORDER.includes(r))];
  }, [agents]);
  const visibleAgents = agents.filter((a) => roleFilter.size === 0 || roleFilter.has(a.role));
  const roleLabel = (role: string) => ROLE_NAMES[language]?.[role] ?? role;
  const ownedCount = profile?.agents.filter((a) => a.owned).length ?? 0;
  const unavailable = new Set(profile?.unavailable ?? []);

  return (
    <div className="min-h-dvh">
      <AppHeader wallet={profile?.wallet} />

      <main id="main" className="mx-auto max-w-6xl space-y-12 px-4 py-10">
        {loading ? (
          <ProfileSkeleton />
        ) : error || !profile ? (
          <div className="space-y-3 py-20 text-center">
            <p role="alert" className="text-accent-red">{tr(error ?? 'Failed to load profile')}</p>
            <button onClick={retry} className="px-3 py-2 text-sm text-accent-teal hover:underline">{tr('Retry')}</button>
          </div>
        ) : (
          <>
            <section>
              <div className="rise-in mb-6" style={staggerStyle(0)}>
                <h1 className="font-display wrap-anywhere text-3xl tracking-wider text-text-primary">
                  {profile.game_name ? (
                    <>
                      {profile.game_name}
                      {profile.tag_line && <span className="text-text-secondary">#{profile.tag_line}</span>}
                    </>
                  ) : (
                    tr('Player')
                  )}
                </h1>
                <p className="mt-1 text-xs text-text-secondary">
                  {profile.level !== null ? tr('Level {0} ·', profile.level) + ' ' : ''}
                  {cn ? <span className="text-accent-teal">{tr('Tencent · PC')} {profile.rank && `· ${tr.rank(profile.rank)}`}</span> :
                    <span className="font-mono">{profile.puuid.slice(0, 8)}</span>}
                </p>
              </div>
              {unavailable.has('wallet') || !profile.wallet ? (
                <Unavailable what={tr('Your balances')} />
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <CurrencyTile label={tr('Valorant Points')} value={profile.wallet.valorant_points} index={1} />
                  <CurrencyTile label={tr('Radianite')} value={profile.wallet.radianite_points} accent="var(--color-accent-teal)" index={2} />
                  <CurrencyTile label={tr('Kingdom Credits')} value={profile.wallet.kingdom_credits} accent="#e8c15a" index={3} />
                </div>
              )}
            </section>

            <section>
              <SectionTitle hint={profile.agents.length ? tr('{0} / {1} unlocked', ownedCount, profile.agents.length) : agents.length ? tr('Recently played') : undefined}>
                {tr('Agents')}
              </SectionTitle>
              {!agents.length && unavailable.has('agents') ? (
                <Unavailable what={tr('Your agent roster')} />
              ) : (
                <>
                <div className="rise-in mb-4 flex items-start gap-3" style={staggerStyle(5)}>
                  <span className="shrink-0 whitespace-nowrap py-1.5 text-[11px] uppercase tracking-widest text-text-secondary">{tr('Role')}</span>
                  <div ref={roleRowRef} className="flex flex-wrap items-center gap-2">
                    {roles.map((role) => (
                      <Chip
                        key={role}
                        active={roleFilter.has(role)}
                        onClick={() =>
                          setRoleFilter((cur) => {
                            const next = new Set(cur);
                            if (!next.delete(role)) next.add(role);
                            return next;
                          })
                        }
                      >
                        {roleLabel(role)}
                      </Chip>
                    ))}
                    {roleFilter.size > 0 && (
                      <button
                        type="button"
                        onClick={() => setRoleFilter(new Set())}
                        className="ml-2 text-xs text-text-secondary underline-offset-2 hover:text-text-primary hover:underline"
                      >
                        {tr('Clear')}
                      </button>
                    )}
                  </div>
                </div>
                <div
                  // Keyed by the filter so choosing or clearing roles remounts the tiles and replays the entrance animation.
                  key={[...roleFilter].sort().join(',')}
                  className="grid grid-cols-3 gap-3 sm:grid-cols-5 md:grid-cols-7 lg:grid-cols-9"
                >
                  {visibleAgents.map((agent, agentIndex) => {
                    const name = localizedName(agent.uuid, agent.name, localizedNames);
                    return (
                      // The entrance animation drives opacity and filter on this element, so the
                      // locked (dimmed, grey) look lives on the inner card to be there from frame one.
                      <div key={agent.uuid} title={agent.owned !== false ? name : tr('{0} (locked)', name)} className="rise-in" style={staggerStyle(5 + agentIndex)}>
                        <div
                          className={`overflow-hidden rounded-lg border border-border bg-bg-card text-center ${
                            agent.owned !== false ? '' : 'opacity-35 grayscale'
                          }`}
                        >
                          <AgentIcon src={agent.icon} alt={name} />
                          <div className="truncate px-1 py-1.5 text-[11px] text-text-primary">{name}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                </>
              )}
            </section>

            {!unavailable.has('matches') && (
              <PerformanceSection matches={performanceMatches} agents={agents} roleLabel={roleLabel} language={language} />
            )}

            <section>
              <SectionTitle hint={cn ? undefined : tr('Click a match for the full scoreboard')}>
                {cn ? tr('Recent matches') : tr('Match history')}
              </SectionTitle>
              {unavailable.has('matches') ? (
                cn ? (
                  <div className="space-y-2">
                    <p role="alert" className="text-sm text-text-secondary">{tr('Could not load PC match history. Try again.')}</p>
                    <button onClick={retry} className="py-2 text-sm text-accent-teal hover:underline">{tr('Retry')}</button>
                  </div>
                ) :
                  <Unavailable what={tr('Your match history')} />
              ) : profile.matches.length === 0 ? (
                <p className="py-6 text-sm text-text-secondary">{tr('No recent matches found.')}</p>
              ) : (
                <>
                  <div className="rise-in mb-4 flex items-start gap-3" style={staggerStyle(5)}>
                    <span className="shrink-0 whitespace-nowrap py-1.5 text-[11px] uppercase tracking-widest text-text-secondary">{tr('Mode')}</span>
                    <div ref={modeRowRef} className="flex flex-wrap items-center gap-2">
                      {queues.map(([queue, count]) => (
                        <Chip
                          key={queue}
                          active={queueFilter.has(queue)}
                          onClick={() =>
                            setQueueFilter((cur) => {
                              const next = new Set(cur);
                              if (!next.delete(queue)) next.add(queue);
                              return next;
                            })
                          }
                        >
                          {tr.mode(queue)} <span className="ml-1 opacity-60">{count}</span>
                        </Chip>
                      ))}
                      {queueFilter.size > 0 && (
                        <button
                          type="button"
                          onClick={() => setQueueFilter(new Set())}
                          className="ml-2 text-xs text-text-secondary underline-offset-2 hover:text-text-primary hover:underline"
                        >
                          {tr('Clear')}
                        </button>
                      )}
                    </div>
                  </div>
                  <ul key={[...queueFilter].sort().join(',')} className="space-y-3">
                    {visibleMatches.map((match, index) => (
                      <MatchRow key={match.match_id} match={match} index={index} board={boards.get(match.match_id)} onLoaded={onLoaded} />
                    ))}
                  </ul>
                  {canLoadMore && (
                    <div className="mt-6 text-center">
                      <button
                        type="button"
                        onClick={loadMore}
                        disabled={loadingMore}
                        className="rounded-sm border border-border bg-bg-secondary px-5 py-2 text-xs font-semibold uppercase tracking-widest text-text-secondary transition-colors hover:border-accent-red hover:text-text-primary disabled:opacity-60"
                      >
                        {loadingMore ? tr('Loading...') : tr('Load more matches')}
                      </button>
                      {moreError && <p className="mt-2 text-xs text-accent-red">{tr(moreError)}</p>}
                    </div>
                  )}
                </>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}

/* Square icon with a shimmering placeholder that fades out once the picture has arrived */
function AgentIcon({ src, alt }: { src: string; alt: string }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <div className={`relative aspect-square w-full ${loaded ? '' : 'skeleton !border-0'}`}>
      <img
        src={src}
        alt={alt}
        decoding="async"
        onLoad={() => setLoaded(true)}
        onError={(e) => {
          if (e.currentTarget.src === src && api.thumb(src, 160) !== src) e.currentTarget.src = api.thumb(src, 160);
          else setLoaded(true);
        }}
        ref={(img) => { if (img?.complete) setLoaded(true); }}
        className={`h-full w-full object-cover transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'}`}
      />
    </div>
  );
}
