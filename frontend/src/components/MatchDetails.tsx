import { useEffect, useState } from 'react';
import { getScoreboard } from '../api/client';
import { useText } from '../context/useText';
import type { CNPlayer, MatchSummary } from '../types';
import { matchAgent } from '../utils/matchAssets';
import AgentPortrait from './AgentPortrait';

import { useRankIcons } from '../hooks/useRankIcons';
import { scoreboard, type BoardPlayer } from '../utils/scoreboard';
import ScrollFade from './ScrollFade';

const extraColumns: [string, (p: BoardPlayer) => number | null | undefined][] = [
  ['+/-', (p) => p.kills != null && p.deaths != null ? p.kills - p.deaths : null],
  ['K/D', (p) => p.kd ?? (p.kills != null && p.deaths != null ? p.kills / Math.max(1, p.deaths) : null)],
  ['DDΔ', (p) => p.dda],
  ['ADR', (p) => p.adr],
  ['FK', (p) => p.first_kills],
  ['FD', (p) => p.first_deaths],
  ['Plants', (p) => p.plants],
  ['Defuses', (p) => p.defuses],
];

function TeamTables({ board }: { board: ReturnType<typeof scoreboard> }) {
  const tr = useText();
  const rankIcons = useRankIcons();
  const [expanded, setExpanded] = useState(false);
  const { groups, players, solo } = board;
  const columns = extraColumns.filter(([, read]) => players.some((p) => read(p) != null));
  const rows = solo ? [{ team: null, players: groups.flatMap((g) => g.players) }] : groups;
  const extra = expanded ? '' : 'hidden md:table-cell';
  const rounds = groups.some((g) => g.team.rounds_won);
  return (
    <>
      {columns.length > 0 && <button type="button" aria-expanded={expanded}
        className="block w-full border-t border-border py-2 text-xs text-accent-teal md:hidden"
        onClick={() => setExpanded(!expanded)}>{expanded ? tr('Show less') : tr('More stats')}</button>}
      <ScrollFade>
        {rows.map(({ team, players: members }, index) => {
          const color = team?.won === true ? 'text-accent-teal' : team?.won === false ? 'text-accent-red' : '';
          const numbered = /^team_?(\d+)$/i.exec(team?.team_id ?? '');
          const label = numbered ? tr('Team {0}', numbered[1]) : tr(team?.team_id || 'Players');
          return (
            <table key={team?.team_id ?? index} className={`w-full border-collapse text-right text-xs tabular-nums md:min-w-[790px] md:text-sm ${expanded ? 'min-w-[720px]' : ''}`}>
              <thead className="bg-black/20 text-[11px] text-text-secondary">
                <tr>
                  <th className={`px-2 py-2 text-left ${color}`}>
                    {!solo && groups.length > 2 && `#${index + 1} · `}{label}{rounds && team?.rounds_won != null && ` · ${team.rounds_won}`}
                  </th>
                  <th className="hidden px-1 text-left md:table-cell">{tr('Rank')}</th>
                  <th className="px-1" title={tr('ACS')}>ACS</th>
                  <th className="px-1" title={['K', 'D', 'A'].map((k) => tr(k)).join(' / ')}>K/D/A</th>
                  <th className="px-2" title={tr('HS%')}>HS%</th>
                  {columns.map(([key]) => <th key={key} title={tr(key)} className={`px-1 ${extra}`}>{key.length > 3 ? tr(key) : key}</th>)}
                </tr>
              </thead>
              <tbody>
                {members.map((p, i) => {
                  const agent = matchAgent(p.agent, p.uuid);
                  const name = agent?.names[tr.locale] ?? p.agent;
                  const rank = tr.rank(p.rank);
                  const rankIcon = rankIcons[p.rank.toLowerCase()];
                  return (
                    <tr key={i} className={p.is_me ? 'bg-accent-teal/10' : 'border-b border-border'}>
                      <td className="max-w-0 py-2 pl-2 text-left">
                        <div className="flex items-center gap-1.5">
                          {solo && <span className="text-[10px]">#{i + 1}</span>}
                          <div className="relative shrink-0">
                            <AgentPortrait uuid={agent?.uuid ?? p.uuid} icon={p.icon} name={name} small />
                            {p.level != null && <span className="absolute -bottom-1 left-0 rounded-sm bg-black/70 px-1 text-[9px] text-white">{p.level}</span>}
                          </div>
                          <div className="min-w-0">
                            <div className={`truncate ${p.is_me ? 'font-bold text-accent-teal' : ''}`} title={p.name}>{p.name || tr('Hidden')}</div>
                            <div className="truncate text-[10px] text-text-secondary">{name}<span className="md:hidden">{rank && ` · ${rank}`}</span></div>
                          </div>
                        </div>
                      </td>
                      <td className="hidden w-20 px-1 text-left text-xs md:table-cell">
                        {rankIcon ? <img src={rankIcon} alt={rank} title={rank} className="size-8 object-contain" /> : rank}
                      </td>
                      <td className="w-10 px-1 font-bold sm:w-16">{p.acs ?? '–'}</td>
                      <td className="w-16 whitespace-nowrap px-1 sm:w-24">{[p.kills, p.deaths, p.assists].map((v) => v ?? '–').join('/')}</td>
                      <td className="w-12 px-2 sm:w-16">{p.hs_pct == null ? '–' : `${Math.round(p.hs_pct)}%`}</td>
                      {columns.map(([key, read]) => {
                        const n = read(p);
                        const signed = key === '+/-' || key === 'DDΔ';
                        const tone = !signed || !n ? '' : n > 0 ? 'text-accent-teal' : 'text-accent-red';
                        return <td key={key} className={`w-14 px-1 ${extra} ${tone}`}>
                          {signed && n != null && n > 0 && '+'}{n == null ? '–' : key === 'K/D' || key === 'ADR' ? n.toFixed(1) : n}
                        </td>;
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          );
        })}
      </ScrollFade>
    </>
  );
}

export default function MatchDetails({ match }: { match: MatchSummary }) {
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

  const board = scoreboard(match, players);
  const { me } = board;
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
    ['ADR', me?.adr?.toFixed(1)],
    [tr('FD'), me?.first_deaths],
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
      {board.players.length > 0 && <TeamTables board={board} />}
    </div>
  );
}
