import { isTencentId } from '../utils/platform';
import GameToggle from '../components/GameToggle';
import { useTencentGame, type TencentGame } from '../utils/tencentGame';
import { tencentBoard } from '../utils/scoreboard';
import { matchAgent } from '../utils/matchAssets';
import { normalizeQueue } from '../context/translate';
import { useText } from '../context/useText';
import RollingNumber from '../components/RollingNumber';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import * as api from '../api/client';
import type { AgentInfo, CNPlayer, MatchSummary, ProfileResponse } from '../types';
import { useLanguage } from '../context/useLanguage';
import { localizedName } from '../context/languageNames';
import AppHeader from '../components/AppHeader';
import { useRovingArrows } from '../hooks/useRovingArrows';
import { ProfileSkeleton } from '../components/Skeletons';
import { staggerStyle } from '../utils/spotlight';
import MatchRow from '../components/profile/MatchRow';
import PerformanceSection from '../components/profile/PerformanceSection';
import SectionTitle from '../components/profile/SectionTitle';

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

// Each Tencent scoreboard costs a few upstream calls, so only the newest matches load by themselves.
const AUTO_SCOREBOARDS = 10;

// Agents the mobile game doesn't have.
const NOT_ON_MOBILE = new Set(['Hush']);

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

export default function ProfilePage() {
  const [game, setGame] = useTencentGame();
  const { state } = useAuth();
  const cn = isTencentId(state.puuid);
  // Keyed by game, so switching starts the page over with that game's data.
  return <Profile key={cn ? game : 'pc'} game={cn ? game : 'pc'} onGame={setGame} />;
}

function Profile({ game, onGame }: { game: TencentGame; onGame: (game: TencentGame) => void }) {
  const tr = useText();
  const { state, dispatch } = useAuth();
  const cn = isTencentId(state.puuid);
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
      .getProfile(game)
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
  }, [attempt, dispatch, navigate, game]);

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

  // Tencent's match list has no hit counts, only each match's scoreboard does. Load the latest
  // scoreboards a few at a time so "Performance" fills in without opening every match.
  const statIds = allMatches.filter((m) => m.cn_page).slice(0, AUTO_SCOREBOARDS).map((m) => `${m.cn_page}|${m.match_id}`).join(',');
  useEffect(() => {
    if (!statIds) return;
    let active = true;
    void (async () => {
      const items = statIds.split(',');
      // A few at a time: quick, without sending Tencent a burst.
      for (let start = 0; start < items.length; start += 3) {
        const results = await Promise.allSettled(items.slice(start, start + 3).map(async (item) => {
          const split = item.indexOf('|');
          const id = item.slice(split + 1);
          const rows = await api.getScoreboard(id, Number(item.slice(0, split)), game);
          if (active && rows.length) onLoaded(id, rows);
        }));
        // Tencent is refusing; opening a match still offers a retry.
        if (!active || results.some((r) => r.status === 'rejected')) return;
      }
    })();
    return () => { active = false; };
  }, [statIds, onLoaded, game]);

  function loadMore() {
    setLoadingMore(true);
    setMoreError(null);
    api
      .getMatches(nextStart, game)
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
    if (!cn) return profile?.agents ?? [];
    if (profile?.agents.length) {
      // Tencent names agents in Chinese; use the same pictures and names as everywhere else.
      return profile.agents.map((a) => {
        const hero = matchAgent(a.name);
        return hero
          ? { ...a, uuid: hero.uuid, role: hero.role, name: hero.names[language], icon: `https://media.valorant-api.com/agents/${hero.uuid}/displayicon.png` }
          : a;
      });
    }
    // Tencent doesn't say which agents the account owns, so show the whole roster, with the
    // ones in the loaded matches (newest first) at the front and nothing marked as locked.
    const played = allMatches.map((m) => matchAgent(m.agent_name, m.agent_uuid)).filter((hero) => hero !== undefined);
    const roster = game === 'mobile' ? matchAgent.all.filter((hero) => !NOT_ON_MOBILE.has(hero.names['en-US'])) : matchAgent.all;
    return [...new Set([...played, ...roster])].map((hero): AgentInfo => ({
      uuid: hero.uuid, role: hero.role, name: hero.names[language], owned: null,
      icon: `https://media.valorant-api.com/agents/${hero.uuid}/displayicon.png`,
    }));
  }, [profile, allMatches, language, cn, game]);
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
        {cn && <GameToggle game={game} onChange={onGame} />}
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
                  {cn ? <span className="text-accent-teal">{game === 'mobile' ? tr('Tencent · Mobile') : tr('Tencent · PC')} {profile.rank && `· ${tr.rank(profile.rank)}`}</span> :
                    <span className="font-mono">{profile.puuid.slice(0, 8)}</span>}
                </p>
              </div>
              {/* Tencent has no balance data at all, so say nothing rather than report a failure every time */}
              {profile.funds?.length ? (
                <div className="grid grid-cols-2 gap-4">
                  {profile.funds.map((fund, index) => (
                    <CurrencyTile key={fund.title} label={tr(fund.title)} value={fund.value} index={index + 1} />
                  ))}
                </div>
              ) : cn ? null : unavailable.has('wallet') || !profile.wallet ? (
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
              <SectionTitle hint={profile.agents.length ? tr('{0} / {1} unlocked', ownedCount, profile.agents.length) : cn ? tr('Recently played first') : undefined}>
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
