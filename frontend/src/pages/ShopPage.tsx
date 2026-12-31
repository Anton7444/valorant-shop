import GameToggle from '../components/GameToggle';
import MobileShop from '../components/MobileShop';
import CnBundles from '../components/CnBundles';
import { useTencentGame, type TencentGame } from '../utils/tencentGame';
import { isTencentId } from '../utils/platform';
import { useText } from '../context/useText';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import * as api from '../api/client';
import type { Bundle, NightMarketOffer, SkinOffer, Wallet } from '../types';
import CountdownTimer from '../components/CountdownTimer';
import AppHeader from '../components/AppHeader';
import SkinCard from '../components/SkinCard';
import BundleCard from '../components/BundleCard';

const STORE_SEEN_KEY = 'valshop:lastSeenStoreKey';
const NIGHT_SEEN_KEY = 'valshop:lastSeenNightKey';

export default function ShopPage() {
  const [game, setGame] = useTencentGame();
  const { state } = useAuth();
  // Only Tencent accounts play two games; everyone else always gets the PC store.
  return isTencentId(state.puuid) && game === 'mobile' ? <MobileShop onGame={setGame} /> : <PcShop onGame={setGame} />;
}

function PcShop({ onGame }: { onGame: (game: TencentGame) => void }) {
  const tr = useText();
  const { state, dispatch } = useAuth();
  const puuid = state.puuid ?? 'default';
  const navigate = useNavigate();

  const [offers, setOffers] = useState<SkinOffer[]>([]);
  const [secondsRemaining, setSecondsRemaining] = useState(0);
  const [bundles, setBundles] = useState<Bundle[]>([]);
  const [nightOffers, setNightOffers] = useState<NightMarketOffer[]>([]);
  const [nightSeconds, setNightSeconds] = useState(0);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isNewStore, setIsNewStore] = useState(true);
  const [isNewNight, setIsNewNight] = useState(true);

  const [revision, setRevision] = useState(0);

  function refresh() {
    setLoading(true);
    setError(null);
    setNightOffers([]);
    setBundles([]);
    setRevision((n) => n + 1);
  }

  useEffect(() => {
    const token = api.getStoredToken();
    let active = true;
    const current = () => active && token === api.getStoredToken();

    // Keep reveal state per player and per rotation. A late response must never
    // mark a store seen on a different account, or after leaving the page.
    function alreadySeen(kind: 'store' | 'night', items: SkinOffer[]) {
      const key = items.map((offer) => offer.uuid).sort().join(',');
      const storageKey = `${kind === 'store' ? STORE_SEEN_KEY : NIGHT_SEEN_KEY}:${puuid}`;
      const synced = state.account?.seen?.[kind] === key;
      if (key && state.account && !synced) void api.putSeen({ [kind]: key }).catch(() => {});
      try {
        const seen = synced || localStorage.getItem(storageKey) === key;
        if (key) localStorage.setItem(storageKey, key);
        return seen;
      } catch {
        return synced;
      }
    }

    async function load() {
      const daily = api.getDailyStore();
      const night = api.getNightMarket().catch(() => null);
      if (!isTencentId(puuid)) void api.getWallet().then((balance) => {
        if (current()) setWallet(balance);
      }).catch(() => {});
      void api.getBundles().then((res) => {
        if (current()) setBundles(res.bundles);
      }).catch(() => {});

      // Only daily offers are required for the first paint.
      const dailyRes = await daily;
      if (!current()) return;
      setIsNewStore(!alreadySeen('store', dailyRes.offers));
      setOffers(dailyRes.offers);
      setSecondsRemaining(dailyRes.seconds_remaining);
      setLoading(false);

      // A prepared rotation can paint before the fresh ownership check. Update
      // the cards in place so a flip in progress is never started a second time.
      if (dailyRes.preview) {
        void api.refreshDailyStore().then((fresh) => {
          if (!current()) return;
          const changed = fresh.offers.length !== dailyRes.offers.length ||
            fresh.offers.some((offer, i) => offer.uuid !== dailyRes.offers[i].uuid);
          if (changed) {
            setIsNewStore(!alreadySeen('store', fresh.offers));
            setSecondsRemaining(fresh.seconds_remaining);
          }
          setOffers(fresh.offers);
        }).catch(() => {});
      }

      const nightRes = await night;
      if (!current() || !nightRes?.offers.length) return;
      setIsNewNight(!alreadySeen('night', nightRes.offers));
      setNightOffers(nightRes.offers);
      setNightSeconds(nightRes.seconds_remaining);
    }

    void load().catch((err) => {
      if (!current()) return;
      const message = err instanceof Error ? err.message : 'Failed to load store';
      if (message.includes('401') || message.includes('Not authenticated') || message.includes('Session expired')) {
        dispatch({ type: 'LOGOUT' });
        navigate('/', { replace: true });
        return;
      }
      setError(message);
      setLoading(false);
    });
    return () => { active = false; };
  }, [dispatch, navigate, puuid, state.account, revision]);

  return (
    <div className="min-h-dvh">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-sm focus:bg-accent-red focus:px-3 focus:py-2 focus:text-sm focus:text-white">{tr('Skip to content')}</a>
      <AppHeader wallet={wallet} />

      {/* Main content */}
      <main id="main" className="mx-auto max-w-6xl px-4 py-6 sm:py-10">
        {isTencentId(puuid) && (
          <div className="mb-5">
            <GameToggle game="pc" onChange={onGame} />
          </div>
        )}
        {loading ? (
          <LoadingSkeleton />
        ) : error ? (
          <div className="flex flex-col items-center gap-4 py-20">
            <p className="text-accent-red">{tr(error)}</p>
            {isTencentId(puuid) && (
              <button className="text-sm text-accent-teal underline" onClick={() => navigate(state.account ? '/settings' : '/?add=1')}>{tr('Scan again or switch accounts')}</button>
            )}
            <button
              onClick={refresh}
              className="rounded bg-accent-red px-4 py-2 text-sm font-semibold text-white transition-colors hover:brightness-110"
            >
              {tr('Retry')}
            </button>
          </div>
        ) : (
          <>
            {/* Countdown */}
            {secondsRemaining > 0 && (
              <div className="mb-5 flex justify-center sm:mb-8">
                <CountdownTimer
                  label={tr('Store refreshes in')}
                  secondsRemaining={secondsRemaining}
                  onExpire={refresh}
                />
              </div>
            )}

            {/* Daily Store */}
            <section className="mb-12">
              <SectionHeading>{tr('Daily store')}</SectionHeading>
              <div className={`grid grid-cols-1 gap-4 md:grid-cols-2 ${offers.length === 0 ? 'animate-pulse' : ''}`}>
                {offers.length > 0
                  ? offers.map((skin, index) => (
                      <SkinCard key={skin.uuid} skin={skin} startRevealed={!isNewStore} index={index} />
                    ))
                  : [0, 1, 2, 3].map((i) => <SkinCardSkeleton key={i} />)}
              </div>
            </section>

            {/* Night Market (only while it is open) */}
            {nightOffers.length > 0 && (
              <section className="mb-12">
                <SectionHeading>{tr('Night market')}</SectionHeading>
                <div className="mb-6 flex justify-center">
                  <CountdownTimer
                    secondsRemaining={nightSeconds}
                    onExpire={refresh}
                    label={tr('Night market ends in')}
                  />
                </div>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {nightOffers.map((skin, index) => (
                    <SkinCard
                      key={skin.uuid}
                      skin={skin}
                      startRevealed={!isNewNight}
                      index={index}
                      discountedCost={skin.discounted_cost}
                      discountPercent={skin.discount_percent}
                    />
                  ))}
                </div>
              </section>
            )}

            {/* Tencent has its own bundle shop; the featured bundle below is the international one */}
            {isTencentId(puuid) && (
              <section>
                <SectionHeading>{tr('Bundle store')}</SectionHeading>
                <CnBundles game="pc" />
              </section>
            )}

            {/* Featured Bundle */}
            {!isTencentId(puuid) && bundles.length > 0 && (
              <section>
                <SectionHeading>{tr('Featured bundle')}</SectionHeading>
                <div className="space-y-4">
                  {bundles.map((bundle) => (
                    <BundleCard key={bundle.uuid} bundle={bundle} />
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-6 flex items-center gap-3">
      <span className="h-5 w-1 bg-accent-red" aria-hidden="true" />
      <h2 className="font-display text-xl uppercase tracking-[0.18em] text-text-primary">{children}</h2>
      <span className="h-px flex-1 bg-gradient-to-r from-border to-transparent" aria-hidden="true" />
    </div>
  );
}

function SkinCardSkeleton() {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-bg-card">
      <div className="h-0.5 bg-bg-secondary" />
      <div className="flex aspect-video items-center justify-center p-4">
        <div className="h-3/4 w-3/4 rounded bg-bg-secondary/50" />
      </div>
      <div className="flex items-end justify-between border-t border-border p-4">
        <div className="space-y-2">
          <div className="h-5 w-32 rounded bg-bg-secondary" />
          <div className="h-4 w-16 rounded-sm bg-bg-secondary" />
        </div>
        <div className="h-5 w-20 rounded bg-bg-secondary" />
      </div>
    </div>
  );
}

function BundleCardSkeleton() {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-bg-card">
      <div className="flex items-center justify-between border-b border-border px-6 py-4">
        <div className="h-6 w-40 rounded bg-bg-secondary" />
        <div className="h-5 w-24 rounded bg-bg-secondary" />
      </div>
      <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex flex-col items-center rounded border border-border/50 bg-bg-secondary p-2">
            <div className="mb-2 h-16 w-full rounded bg-bg-primary/30" />
            <div className="h-3 w-20 rounded bg-bg-primary/30" />
            <div className="mt-1 h-3 w-12 rounded bg-bg-primary/30" />
          </div>
        ))}
      </div>
      <div className="flex justify-end border-t border-border px-6 py-4">
        <div className="h-6 w-28 rounded bg-bg-secondary" />
      </div>
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="animate-pulse">
      {/* Countdown placeholder */}
      <div className="mb-5 flex justify-center sm:mb-8">
        <div className="h-7 w-72 rounded bg-bg-card" />
      </div>

      {/* Section heading */}
      <div className="mb-6 h-8 w-40 rounded bg-bg-card" />

      {/* Skin cards grid */}
      <div className="mb-12 grid grid-cols-1 gap-4 md:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <SkinCardSkeleton key={i} />
        ))}
      </div>

      {/* Bundle heading */}
      <div className="mb-6 h-8 w-52 rounded bg-bg-card" />

      {/* Bundle card */}
      <BundleCardSkeleton />
    </div>
  );
}
