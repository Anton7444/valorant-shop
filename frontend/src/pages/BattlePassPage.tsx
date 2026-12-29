import { useText, type Translate } from '../context/useText';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useLanguage } from '../context/useLanguage';
import * as api from '../api/client';
import type { BattlePassResponse, FreeReward, PassLevel } from '../types';
import AppHeader from '../components/AppHeader';
import RollingNumber from '../components/RollingNumber';
import { localizedName } from '../context/languageNames';
import { staggerStyle } from '../utils/spotlight';

const KIND_LABELS: Record<string, string> = {
  skin: 'Skin',
  buddy: 'Gun buddy',
  spray: 'Spray',
  card: 'Player card',
  title: 'Title',
  currency: 'Currency',
  agent: 'Agent',
  other: 'Reward',
};

function daysLeft(endsAt: string | null, tr: Translate): string | null {
  if (!endsAt) return null;
  const ms = new Date(endsAt).getTime() - Date.now();
  if (Number.isNaN(ms)) return null;
  if (ms <= 0) return tr('Season ended');
  const days = Math.floor(ms / 86_400_000);
  return days >= 1 ? tr('{0} day{1} left', days, days === 1 ? '' : 's') : tr('Ends today');
}

// Approximate XP per game, from community guides (valorant.fandom.com/wiki/Experience,
// esports.net, bo3.gg) that disagree slightly and may lag behind patches. Round-based modes
// (Competitive, Unrated, Swiftplay) pay ~100 XP per round played + ~200 per round won, so they
// vary with the match; the values here are mid-range totals.
const MODE_XP = [
  { queue: 'competitive', xp: 3000 },
  { queue: 'unrated', xp: 3000 },
  { queue: 'swiftplay', xp: 2000 },
  { queue: 'spikerush', xp: 1000 },
  { queue: 'ggteam', xp: 900 },
  { queue: 'hurm', xp: 1000 },
  { queue: 'deathmatch', xp: 900 },
];

export default function BattlePassPage() {
  const tr = useText();
  const { dispatch } = useAuth();
  const navigate = useNavigate();
  const [pass, setPass] = useState<BattlePassResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setPass(await api.getBattlePass());
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load the battle pass';
      if (message.includes('401') || message.includes('Not authenticated') || message.includes('Session expired')) {
        dispatch({ type: 'LOGOUT' });
        navigate('/', { replace: true });
        return;
      }
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [dispatch, navigate]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="min-h-dvh">
      <AppHeader />
      <main id="main" className="mx-auto max-w-6xl px-4 py-10">
        {loading ? (
          <div className="animate-pulse space-y-6">
            <div className="h-44 rounded-lg border border-border bg-bg-card" />
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-5 lg:grid-cols-8">
              {Array.from({ length: 16 }, (_, i) => (
                <div key={i} className="h-36 rounded-lg border border-border bg-bg-card" />
              ))}
            </div>
          </div>
        ) : error === 'Battle pass data is not yet available for CN accounts.' || error === 'No battle pass found for this account.' ? (
          <section className="rounded-lg border border-border bg-bg-card p-6">
            <h2 className="font-display text-xl uppercase tracking-widest">{tr('Battle pass')}</h2>
            <p className="mt-3 text-sm text-text-secondary">{tr(error)}</p>
          </section>
        ) : error ? (
          <div className="flex flex-col items-center gap-4 py-20">
            <p className="text-accent-red">{tr(error)}</p>
            <button
              onClick={load}
              className="rounded bg-accent-red px-4 py-2 text-sm font-semibold text-white transition-colors hover:brightness-110"
            >
              {tr('Retry')}
            </button>
          </div>
        ) : pass ? (
          <PassView pass={pass} />
        ) : null}
      </main>
    </div>
  );
}

function PassView({ pass }: { pass: BattlePassResponse }) {
  const tr = useText();
  const done = pass.xp_for_next === 0;
  const percentNext = done ? 100 : Math.min(100, Math.round((pass.xp_into_level / pass.xp_for_next) * 100));
  const percentAll = pass.max_level ? Math.round((pass.level / pass.max_level) * 100) : 0;
  const left = daysLeft(pass.ends_at, tr);
  const locked = pass.premium_owned === false;
  const chapterNumbers = [...new Set(pass.levels.map((l) => l.chapter))];
  return (
    <>
      <section className="rise-in mb-10 rounded-lg border border-border bg-bg-card p-6" style={staggerStyle(0)}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-widest text-text-secondary">{tr('Battle pass')}</p>
            <h2 className="font-display mt-1 text-2xl uppercase tracking-[0.14em] text-text-primary">{tr.passName(pass.name)}</h2>
            {left && <p className="mt-1 text-xs text-text-secondary">{left}</p>}
          </div>
          <div className="text-right">
            <p className="text-[11px] uppercase tracking-widest text-text-secondary">{tr('Tier')}</p>
            <p className="text-4xl font-semibold text-text-primary">
              <RollingNumber value={pass.level} />
              <span className="text-lg text-text-secondary"> / {pass.max_level}</span>
            </p>
          </div>
        </div>

        <div className="mt-6">
          <div className="mb-1.5 flex items-baseline justify-between text-xs text-text-secondary">
            <span>{done ? tr('Every tier reached') : tr('Tier {0}', pass.level + 1)}</span>
            <span>
              {done ? `${pass.total_xp.toLocaleString()} XP` : `${pass.xp_into_level.toLocaleString()} / ${pass.xp_for_next.toLocaleString()} XP`}
            </span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-bg-secondary" role="progressbar" aria-valuenow={percentNext} aria-valuemin={0} aria-valuemax={100} aria-label={tr('Progress to the next tier')}>
            <div className="h-full rounded-full bg-accent-red transition-[width] duration-700 ease-out" style={{ width: `${percentNext}%` }} />
          </div>
        </div>

        <dl className="mt-6 grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
          <Stat label={tr('Total XP')} value={pass.total_xp.toLocaleString()} />
          <Stat label={tr('XP left to finish')} value={pass.xp_remaining.toLocaleString()} />
          <Stat label={tr('Pass complete')} value={`${percentAll}%`} />
        </dl>

        {!done && (
          <div className="mt-5 border-t border-border pt-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-text-secondary">{tr('Games left to finish (estimate)')}</h3>
            <ul className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
              {MODE_XP.map((mode) => {
                const measured = pass.xp_by_mode?.[mode.queue];
                const real = measured && measured.games >= 3 ? measured : null;
                const perGame = real ? real.average : mode.xp;
                return (
                  <li key={mode.queue} className="flex items-baseline justify-between gap-2 rounded-sm border border-border bg-bg-secondary/40 px-3 py-2">
                    <span
                      className="truncate text-text-primary"
                      title={real ? tr('{0} XP per game, your average over {1} games', perGame.toLocaleString(), real.games) : tr('about {0} XP per game (estimate)', perGame.toLocaleString())}
                    >
                      {tr.mode(mode.queue)}{real ? '' : ' *'}
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums text-text-primary">≈ {Math.ceil(pass.xp_remaining / perGame).toLocaleString()}</span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 text-[11px] text-text-secondary">{tr('Match XP only: daily and weekly missions are not counted, so you will need fewer games. Modes marked * use a community-guide estimate; the rest use your own recent games.')}</p>
          </div>
        )}

        <p className="mt-5 border-t border-border pt-4 text-xs text-text-secondary">
          {tr('Premium pass:')}{' '}
          <span className={pass.premium_owned ? 'font-semibold text-accent-teal' : 'font-semibold text-text-primary'}>
            {pass.premium_owned === true ? tr('Owned') : pass.premium_owned === false ? tr('Not owned') : tr('Unknown')}
          </span>
          {pass.premium_owned === false && (tr.locale === 'en-US' ? ' ' : '') + tr('— you only earn the free rewards; the premium tiers below are what the pass would give.')}
          {pass.premium_owned === null && (tr.locale === 'en-US' ? ' ' : '') + tr('— it could not be worked out yet (it is detected from the premium skins you have reached).')}
        </p>
      </section>

      {chapterNumbers.map((chapter) => {
        const levels = pass.levels.filter((l) => l.chapter === chapter);
        const frees = pass.free_rewards.filter((f) => f.chapter === chapter);
        const first = levels[0]?.level;
        const last = levels[levels.length - 1]?.level;
        const doneCount = levels.filter((l) => l.reached).length;
        return (
          <section key={chapter} className="mb-8">
            <div className="mb-3 flex flex-wrap items-baseline gap-x-3">
              <h3 className="font-display text-sm uppercase tracking-[0.18em] text-text-primary">
                {levels[0]?.epilogue ? tr('Epilogue') : tr('Chapter {0}', chapter)}
              </h3>
              <span className="text-xs text-text-secondary">
                {tr('Tiers')} {first}–{last} · {doneCount}/{levels.length}
              </span>
              {locked && doneCount > 0 && <span className="text-xs text-text-secondary/70">{tr('premium locked')}</span>}
            </div>
            <div className="flex flex-col gap-3 lg:flex-row lg:items-stretch">
              <ul className="grid flex-1 grid-cols-3 gap-3 sm:grid-cols-5">
                {levels.map((level) => (
                  <LevelTile key={level.level} level={level} isNext={level.level === pass.level + 1} locked={locked} />
                ))}
              </ul>
              {frees.length > 0 && (
                <>
                  <div className="hidden w-px self-stretch bg-border lg:block" aria-hidden="true" />
                  <div className="flex items-stretch gap-3">
                    <ul className="grid grid-cols-3 gap-3 sm:grid-cols-5 lg:flex">
                      {frees.map((free, i) => (
                        <FreeTile key={i} free={free} />
                      ))}
                    </ul>
                  </div>
                </>
              )}
            </div>
          </section>
        );
      })}

      <p className="text-xs leading-relaxed text-text-secondary">
        {tr('The tier is worked out from your total XP and the pass\'s XP table. Premium ownership is detected from whether you own the premium skins of the tiers you have reached.')}
      </p>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-widest text-text-secondary">{label}</dt>
      <dd className="mt-0.5 font-semibold text-text-primary">{value}</dd>
    </div>
  );
}

function LevelTile({ level, isNext, locked }: { level: PassLevel; isNext: boolean; locked: boolean }) {
  const tr = useText();
  const { localizedNames } = useLanguage();
  const reward = level.reward;
  const name = reward ? localizedName(reward.uuid, tr(reward.name), localizedNames) : '';

  return (
    <li
      className={`rise-in relative flex flex-col overflow-hidden rounded-lg border bg-bg-card ${
        isNext ? 'border-accent-red' : level.reached && !locked ? 'border-accent-teal/50' : 'border-border'
      }`}
      style={staggerStyle(Math.min(level.level, 24))}
      title={reward ? `${name}${reward.amount > 1 ? ` ×${reward.amount}` : ''}` : undefined}
    >
      <div className="flex items-center justify-between px-2 pt-1.5 text-[10px] font-semibold uppercase tracking-wider">
        <span className={isNext ? 'text-accent-red' : level.reached && !locked ? 'text-accent-teal' : 'text-text-secondary'}>
          {level.level}
        </span>
        {level.epilogue && <span className="ml-auto mr-1 text-[9px] font-normal text-text-secondary/70">{tr('Epilogue')}</span>}
        {level.reached && locked && <LockIcon />}
        {level.reached && !locked && (
          <svg className="h-3 w-3 text-accent-teal" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" aria-label={tr('Reached')}>
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        )}
      </div>
      <div className={`flex h-20 items-center justify-center p-2 ${level.reached && !locked ? '' : 'opacity-60'}`}>
        {reward?.icon ? (
          <img src={reward.icon} alt={name} loading="lazy" className="max-h-full max-w-full object-contain" />
        ) : reward ? (
          <span className="line-clamp-3 text-center font-display text-xs uppercase tracking-wider text-text-primary">{name}</span>
        ) : null}
      </div>
      <div className="mt-auto px-2 pb-2">
        <p className="line-clamp-1 text-[11px] text-text-primary">
          {name}
          {reward && reward.amount > 1 ? ` ×${reward.amount.toLocaleString()}` : ''}
        </p>
        <p className="text-[10px] uppercase tracking-wider text-text-secondary">{reward ? tr(KIND_LABELS[reward.kind] ?? 'Reward') : ''}</p>
      </div>
    </li>
  );
}

function LockIcon() {
  const tr = useText();
  return (
    <svg className="h-3 w-3 text-text-secondary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-label={tr('Locked')}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 018 0v3" />
    </svg>
  );
}

function FreeTile({ free }: { free: FreeReward }) {
  const tr = useText();
  const { localizedNames } = useLanguage();
  const { reward } = free;
  const name = localizedName(reward.uuid, tr(reward.name), localizedNames);

  return (
    <li
      className={`rise-in relative flex flex-col overflow-hidden rounded-lg border bg-bg-card lg:w-32 ${free.reached ? 'border-accent-teal/50' : 'border-border'}`}
      style={staggerStyle(Math.min(free.chapter, 24))}
      title={`${name}${reward.amount > 1 ? ` ×${reward.amount}` : ''}`}
    >
      <div className="flex items-center justify-between px-2 pt-1.5 text-[10px] font-semibold uppercase tracking-wider">
        <span className={free.reached ? 'text-accent-teal' : 'text-text-secondary'}>{tr('Free')}</span>
        {free.reached && (
          <svg className="h-3 w-3 text-accent-teal" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" aria-label={tr('Reached')}>
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        )}
      </div>
      <div className={`flex h-20 items-center justify-center p-2 ${free.reached ? '' : 'opacity-60'}`}>
        {reward.icon ? (
          <img src={reward.icon} alt={name} loading="lazy" className="max-h-full max-w-full object-contain" />
        ) : (
          <span className="line-clamp-3 text-center font-display text-xs uppercase tracking-wider text-text-primary">{name}</span>
        )}
      </div>
      <div className="mt-auto px-2 pb-2">
        <p className="line-clamp-1 text-[11px] text-text-primary">
          {name}
          {reward.amount > 1 ? ` ×${reward.amount.toLocaleString()}` : ''}
        </p>
        <p className="text-[10px] uppercase tracking-wider text-text-secondary">{tr(KIND_LABELS[reward.kind] ?? 'Reward')}</p>
      </div>
    </li>
  );
}
