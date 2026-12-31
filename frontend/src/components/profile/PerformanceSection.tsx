import { useText } from '../../context/useText';
import { useState } from 'react';
import type { MatchSummary, ProfileResponse } from '../../types';
import { useWeapons } from '../../hooks/useWeapons';
import SectionTitle from './SectionTitle';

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
export default function PerformanceSection({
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
