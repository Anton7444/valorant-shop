import AgentPortrait from '../components/AgentPortrait';
import MatchDetails from '../components/MatchDetails';
import { matchAgent, matchMap } from '../utils/matchAssets';
import { normalizeQueue } from '../context/translate';
import { useText } from '../context/useText';
import RollingNumber from '../components/RollingNumber';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import * as api from '../api/client';
import type { AgentInfo, MatchSummary, ProfileResponse } from '../types';
import { useWeapons } from '../hooks/useWeapons';
import { useBackgroundBrightness } from '../utils/backgroundArt';
import { useRankIcons } from '../hooks/useRankIcons';
import { useLanguage } from '../context/useLanguage';
import { localizedName } from '../context/languageNames';
import AppHeader from '../components/AppHeader';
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

function ProfileSection({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  // Leave recent matches within reach on a phone. Keep the desktop layout expanded.
  const [expanded, setExpanded] = useState(() => window.matchMedia('(min-width: 768px)').matches);
  return (
    <section>
      <h2>
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
          className="flex w-full items-center gap-3 border-b border-border pb-3 text-left">
          <span className="font-display text-xl uppercase tracking-[0.18em] text-text-primary">{title}</span>
          <span className="flex-1 text-xs text-text-secondary">{hint}</span>
          <svg aria-hidden="true" className={`size-4 shrink-0 text-text-secondary transition-transform ${expanded ? 'rotate-180' : ''}`}
            fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" /></svg>
        </button>
      </h2>
      <div hidden={!expanded} className="pt-4">{children}</div>
    </section>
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
    <div className="rise-in rounded-lg border border-border bg-bg-card p-2 sm:px-4 sm:py-3" style={staggerStyle(index)}>
      <div className="text-[10px] uppercase text-text-secondary sm:text-[11px] sm:tracking-widest">{label}</div>
      <div className="mt-1 text-base font-semibold sm:text-2xl" style={{ color: accent ?? 'var(--color-text-primary)' }}>
        {value == null ? '—' : <RollingNumber value={value} />}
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

function MatchRow({ match, index }: { match: MatchSummary; index: number }) {
  const tr = useText();
  const { localizedNames } = useLanguage();
  const artBrightness = useBackgroundBrightness();
  const me = match.players.find((p) => p.is_me);
  // Modes without round wins (e.g. Ability Draft Arena) report 0:0 for everyone.
  const noRounds = match.rounds_won === 0 && match.rounds_lost === 0;
  const result = noRounds || (match.won === null && match.rounds_won === null) ? 'Match' : match.won === true ? 'Win' : match.won === false ? 'Loss' : 'Draw';
  const color =
    match.won === true ? 'var(--color-accent-teal)' : match.won === false ? 'var(--color-accent-red)' : 'var(--color-text-secondary)';
  const hero = matchAgent(match.agent_name, match.agent_uuid);
  const map = matchMap(match.map_name, match.map_uuid);
  const agent = hero?.names[tr.locale] ?? localizedName(match.agent_uuid ?? '', match.agent_name, localizedNames);
  const mapName = map?.names[tr.locale] ?? localizedName(match.map_uuid ?? '', match.map_name, localizedNames);
  const title = [mapName, agent].filter((s) => s && !/^(unknown|未知)$/i.test(s)).join(' · ');
  const rr = match.queue.toLowerCase() === 'competitive' ? match.rr_change : null;
  const mapId = map?.uuid ?? match.map_uuid;
  const mapArt = mapId ? `https://media.valorant-api.com/maps/${mapId}/splash.png` : null;
  const expandable = !!match.cn_page || match.players.length > 0;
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
            <img src={api.thumb(mapArt)} loading="lazy" decoding="async" fetchPriority="low" alt="" className="h-full w-full object-cover" style={{ opacity: artBrightness / 100 }} onError={(event) => { event.currentTarget.hidden = true; }} />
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
          {(me || match.acs != null) && !noRounds &&
            [
              ['ACS', me?.acs ?? match.acs ?? '–'],
              ['ADR', me?.adr != null ? me.adr.toFixed(0) : '–'],
              ['HS%', me?.hs_pct != null ? `${me.hs_pct}%` : '–'],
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
            <MatchDetails match={match} />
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
    (acc, m) => m.cn_page ? acc : ({ head: acc.head + (m.head_hits ?? 0), body: acc.body + (m.body_hits ?? 0), leg: acc.leg + (m.leg_hits ?? 0) }),
    { head: 0, body: 0, leg: 0 },
  );
  const totalHits = hits.head + hits.body + hits.leg;

  const roleOf = new Map(agents.map((a) => [a.uuid, a]));
  const roleStats = new Map<string, { games: number; wins: number; losses: number; k: number; d: number; a: number; icon: string }>();
  for (const m of matches) {
    const uuid = m.agent_uuid || matchAgent(m.agent_name)?.uuid;
    const agent = uuid ? roleOf.get(uuid) : undefined;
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

  if (!totalHits && !roleStats.size && !weaponRows.length) return null;
  return (
    <ProfileSection title={tr('Performance')} hint={tr('{0} matches', matches.length)}>

      {totalHits > 0 && <div className="grid grid-cols-3 gap-3 rounded-lg border border-border bg-bg-card p-4">
        {([['head', hits.head], ['body', hits.body], ['legs', hits.leg]] as const).map(([zone, n]) => (
          <div key={zone} className="flex items-center gap-3 max-[420px]:flex-col max-[420px]:text-center">
            <BodyFigure zone={zone} />
            <div>
              <div className="text-2xl font-bold tabular-nums text-text-primary">{pct(n)}%</div>
              <div className="text-xs tabular-nums text-text-secondary">{n.toLocaleString()}</div>
            </div>
          </div>
        ))}
      </div>}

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
    </ProfileSection>
  );
}

function MatchStats({ matches }: { matches: MatchSummary[] }) {
  const tr = useText();
  if (!matches.length) return null;
  const wins = matches.filter((m) => m.won === true).length;
  const losses = matches.filter((m) => m.won === false).length;
  const kills = matches.reduce((sum, m) => sum + m.kills, 0);
  const deaths = matches.reduce((sum, m) => sum + m.deaths, 0);
  const stats = [
    ['W-L', `${wins} / ${losses}`],
    ['Win rate', wins + losses ? `${Math.round(100 * wins / (wins + losses))}%` : '—'],
    ['K/D', deaths ? (kills / deaths).toFixed(2) : '—'],
  ];
  return (
    <div>
      <dl className="grid grid-cols-3 gap-2">
        {stats.map(([label, value]) => (
          <div key={label} className="rounded-lg border border-border bg-bg-card p-3">
            <dt className="text-xs text-text-secondary">{tr(label)}</dt>
            <dd className="mt-2 text-xl font-semibold tabular-nums text-text-primary">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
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
  const [roleFilter, setRoleFilter] = useState<Set<string>>(new Set());
  const { language } = useLanguage();
  const agents = useMemo(() => {
    if (profile?.agents.length) return profile.agents;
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
  }, [profile, allMatches, language]);
  const roles = useMemo(() => {
    const present = new Set(agents.map((a) => a.role).filter(Boolean));
    return [...ROLE_ORDER.filter((r) => present.has(r)), ...[...present].filter((r) => !ROLE_ORDER.includes(r))];
  }, [agents]);
  const visibleAgents = agents.filter((a) => roleFilter.size === 0 || roleFilter.has(a.role));
  const roleLabel = (role: string) => ROLE_NAMES[language]?.[role] ?? role;
  const ownedCount = profile?.agents.filter((a) => a.owned).length ?? 0;
  const unavailable = new Set(profile?.unavailable ?? []);
  const rank = profile?.rank || allMatches.find((m) => m.rank_after)?.rank_after;

  return (
    <div className="min-h-dvh">
      <AppHeader wallet={profile?.wallet} />

      <main id="main" className="mx-auto max-w-6xl space-y-6 px-4 py-6 md:space-y-12 md:py-10">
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
                  <span className="text-accent-teal">
                    {cn ? tr('Tencent · PC') : 'Riot'}{rank && ` · ${tr.rank(rank)}`}
                  </span>
                </p>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <CurrencyTile label={tr('Valorant Points')} value={profile.wallet?.valorant_points} index={1} />
                <CurrencyTile label={tr('Radianite')} value={profile.wallet?.radianite_points} accent="var(--color-accent-teal)" index={2} />
                <CurrencyTile label={tr('Kingdom Credits')} value={profile.wallet?.kingdom_credits} accent="#e8c15a" index={3} />
              </div>
            </section>

            <ProfileSection title={tr('Agents')} hint={profile.agents.length
              ? tr('{0} / {1} unlocked', ownedCount, profile.agents.length)
              : agents.length ? tr('Recently played') : undefined}>
              {!agents.length ? (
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
                          <AgentPortrait uuid={agent.uuid} icon={agent.icon} name={name} tile />
                          <div className="truncate px-1 py-1.5 text-[11px] text-text-primary">{name}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                </>
              )}
            </ProfileSection>

            {!unavailable.has('matches') && (
              <PerformanceSection matches={visibleMatches} agents={agents} roleLabel={roleLabel} language={language} />
            )}

            <section>
              <SectionTitle>{tr('Recent matches')}</SectionTitle>
              {unavailable.has('matches') ? (
                <div className="space-y-2">
                  <Unavailable what={tr('Your match history')} />
                  <button onClick={retry} className="py-2 text-sm text-accent-teal hover:underline">{tr('Retry')}</button>
                </div>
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
                  <div className="mb-4"><MatchStats matches={visibleMatches} /></div>
                  <ul key={[...queueFilter].sort().join(',')} className="space-y-3">
                    {visibleMatches.map((match, index) => (
                      <MatchRow key={match.match_id} match={match} index={index} />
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
