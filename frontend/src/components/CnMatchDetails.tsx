import { useEffect, useState } from 'react';
import { getScoreboard } from '../api/client';
import { useText } from '../context/useText';
import type { CNPlayer, MatchSummary } from '../types';
import { matchAgent } from '../utils/matchAssets';
import AgentPortrait from './AgentPortrait';

function TeamTable({ team, players }: { team: string; players: CNPlayer[] }) {
  const tr = useText();
  const ownTeam = players.some((p) => p.is_me);
  return (
    <table className="w-full border-collapse text-right text-xs tabular-nums">
      <thead className="bg-black/20 text-[11px] text-text-secondary">
        <tr>
          <th className={`px-2 py-2 text-left ${ownTeam ? 'text-accent-teal' : ''}`}>{tr(team || 'Players')}</th>
          <th className="px-1" title={tr('ACS')}>ACS</th>
          <th className="px-1">K/D/A</th>
          <th className="px-2" title={tr('HS%')}>HS%</th>
          <th className="hidden px-2 sm:table-cell">{tr('FK')}</th>
          <th className="hidden px-2 sm:table-cell">{tr('Plants')}</th>
          <th className="hidden px-2 sm:table-cell">{tr('Defuses')}</th>
        </tr>
      </thead>
      <tbody>
        {players.map((p, i) => {
          const agent = matchAgent(p.agent);
          const name = agent?.names[tr.locale] ?? p.agent;
          return (
            <tr key={i} className={p.is_me ? 'bg-accent-teal/10' : 'border-b border-border'}>
              <td className="max-w-0 py-2 pl-2 text-left">
                <div className="flex items-center gap-1.5">
                  <AgentPortrait uuid={agent?.uuid} name={name} small />
                  <div className="min-w-0">
                    <div className={`truncate ${p.is_me ? 'font-bold text-accent-teal' : ''}`} title={p.name}>{p.name || tr('Hidden')}</div>
                    <div className="truncate text-[10px] text-text-secondary">{[name, tr.rank(p.rank)].filter(Boolean).join(' · ')}</div>
                  </div>
                </div>
              </td>
              <td className="w-10 px-1 font-bold sm:w-20">{p.acs ?? '–'}</td>
              <td className="w-16 whitespace-nowrap px-1 sm:w-24">{[p.kills, p.deaths, p.assists].map((v) => v ?? '–').join('/')}</td>
              <td className="w-12 px-2 sm:w-20">{p.hs_pct == null ? '–' : `${Math.round(p.hs_pct)}%`}</td>
              {[p.first_kills, p.plants, p.defuses].map((n, j) => <td key={j} className="hidden w-16 px-2 sm:table-cell">{n ?? '–'}</td>)}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function CnMatchDetails({ match }: { match: MatchSummary }) {
  const tr = useText();
  const [players, setPlayers] = useState<CNPlayer[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { match_id, cn_page } = match;
  useEffect(() => {
    if (!cn_page) return;
    let current = true;
    getScoreboard(match_id, cn_page)
      .then((rows) => { if (current) setPlayers(rows); })
      .catch(() => { if (current) setPlayers([]); });
    return () => { current = false; };
  }, [match_id, cn_page, attempt]);

  const groups = new Map<string, CNPlayer[]>();
  for (const player of players ?? []) {
    if (!groups.has(player.team)) groups.set(player.team, []);
    groups.get(player.team)!.push(player);
  }
  const me = players?.find((p) => p.is_me);
  const rounds = match.rounds_won != null && match.rounds_lost != null ? match.rounds_won + match.rounds_lost : 0;
  const hits = [
    { label: tr('Head'), count: me?.head_hits, color: 'bg-accent-red' },
    { label: tr('Body'), count: me?.body_hits, color: 'bg-accent-teal' },
    { label: tr('Legs'), count: me?.leg_hits, color: 'bg-slate-400' },
  ];
  const total = hits.reduce((n, hit) => n + (hit.count ?? 0), 0);
  const diff = match.kills - match.deaths;
  const stats = [
    ['ACS', me?.acs ?? match.acs],
    ['KDA', ((match.kills + match.assists) / Math.max(1, match.deaths)).toFixed(2)],
    [tr('K–D'), diff > 0 ? `+${diff}` : diff],
    [tr('Score'), match.score || null],
    [tr('Kills per round'), rounds ? (match.kills / rounds).toFixed(2) : null],
    [tr('HS%'), me?.hs_pct != null ? `${me.hs_pct}%` : null],
    [tr('FK'), me?.first_kills],
    [tr('Plants'), me?.plants],
    [tr('Defuses'), me?.defuses],
  ].filter(([, value]) => value != null);
  return (
    <div className="border-t border-border bg-bg-primary/40">
      <div className="flex justify-between px-3 pt-2 text-xs text-text-secondary sm:hidden">
        {match.started_at > 0 && <time>{new Date(match.started_at).toLocaleString(tr.locale, { dateStyle: 'medium', timeStyle: 'short' })}</time>}
        {match.length_secs > 0 && <span>{Math.floor(match.length_secs / 60)}:{String(match.length_secs % 60).padStart(2, '0')}</span>}
      </div>
      <dl className="grid grid-cols-3 gap-y-3 py-3 text-center sm:flex sm:flex-wrap sm:justify-evenly">
        {stats.map(([label, value]) => (
          <div key={label} className="px-1">
            <dt className="text-[11px] text-text-secondary">{label}</dt>
            <dd className="text-sm font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {total > 0 && hits.every((hit) => hit.count != null) && (
        <div className="mx-auto max-w-xl px-3 pb-3">
          <div className="flex h-1 overflow-hidden rounded-full" aria-hidden="true">
            {hits.map(({ label, count, color }) => <span key={label} className={color} style={{ flex: count ?? 0 }} />)}
          </div>
          <div className="mt-2 flex justify-between text-[11px] text-slate-300">
            {hits.map(({ label, count, color }) => (
              <span key={label} className="flex items-center gap-1">
                <span className={`size-1.5 rounded-full ${color}`} />{label} {count}
              </span>
            ))}
          </div>
        </div>
      )}
      {cn_page && !players && <p role="status" className="pb-3 text-center text-xs text-text-secondary">{tr('Loading…')}</p>}
      {players?.length === 0 && (
        <button type="button" className="w-full py-3 text-xs text-accent-teal" onClick={() => { setPlayers(null); setAttempt((i) => i + 1); }}>
          {tr('Retry scoreboard')}
        </button>
      )}
      {[...groups].map(([team, rows]) => <TeamTable key={team} team={team} players={rows} />)}
    </div>
  );
}
