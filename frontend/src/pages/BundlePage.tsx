import { useText } from '../context/useText';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import * as api from '../api/client';
import type { Bundle, BundleHistoryEntry } from '../types';
import AppHeader from '../components/AppHeader';
import { BundleSkeleton } from '../components/Skeletons';
import BundleCard from '../components/BundleCard';
import SearchInput from '../components/SearchInput';
import RetryImage from '../components/RetryImage';
import CnBundles from '../components/CnBundles';
import GameToggle from '../components/GameToggle';
import { useAuth } from '../hooks/useAuth';
import { isTencentId } from '../utils/platform';
import { useTencentGame } from '../utils/tencentGame';
import { useLanguage } from '../context/useLanguage';
import { localizedName } from '../context/languageNames';

type Tab = 'featured' | 'history';
const PAGE = 24;

function HistoryCard({ bundle }: { bundle: BundleHistoryEntry }) {
  const tr = useText();
  const { localizedNames } = useLanguage();
  const name = localizedName(bundle.uuid, bundle.name, localizedNames);
  return (
    <Link
      to={`/bundle/${bundle.uuid}`}
      className="card-motion card-motion-flat block overflow-hidden rounded-lg border border-border bg-bg-card"
    >
      <div className="flex aspect-[16/10] items-center justify-center bg-bg-secondary/60">
        {bundle.image ? (
          <RetryImage src={api.thumb(bundle.image, 480)} alt={name} className="h-full w-full object-contain" />
        ) : (
          <span className="text-xs text-text-secondary">{tr('No image')}</span>
        )}
      </div>
      <div className="p-3">
        <h3 className="truncate text-sm text-text-primary" style={{ fontFamily: "'Oswald', sans-serif", fontWeight: 600 }}>
          {name}
        </h3>
        {bundle.sub_text && <p className="text-[11px] uppercase tracking-wider text-text-secondary">{localizedNames['subtitle:' + bundle.uuid.toLowerCase()] || bundle.sub_text}</p>}
        {(() => {
          const tiles = [
            ...bundle.items.map((item) => ({ id: item.uuid, name: item.name, icon: item.display_icon })),
            ...(bundle.accessories ?? []).filter((a) => a.display_icon).map((a) => ({ id: a.uuid, name: a.name, icon: a.display_icon })),
          ];
          if (tiles.length === 0) return null;
          return (
            <div className="mt-2 flex flex-wrap gap-1">
              {tiles.slice(0, 5).map((tile) => (
                <div key={tile.id} className="h-9 w-14 rounded-sm bg-bg-secondary p-0.5" title={localizedName(tile.id, tile.name, localizedNames)}>
                  <RetryImage src={api.thumb(tile.icon, 160)} alt="" className="h-full w-full object-contain" />
                </div>
              ))}
              {tiles.length > 5 && <span className="self-center text-[11px] text-text-secondary">+{tiles.length - 5}</span>}
            </div>
          );
        })()}
      </div>
    </Link>
  );
}

// Public page: the featured bundle (the last one a signed-in player loaded, so no login is needed to
// look at it) and every bundle ever released.
export default function BundlePage() {
  const tr = useText();
  const { language, localizedNames } = useLanguage();
  const [searchParams] = useSearchParams();
  const [chosenTab, setTab] = useState<Tab>(searchParams.get('tab') === 'history' ? 'history' : 'featured');
  // Tencent accounts see their own shop's bundles here, for either game. The history is PC data only.
  const { state } = useAuth();
  const cn = isTencentId(state.puuid);
  const [game, setGame] = useTencentGame();
  const mobile = cn && game === 'mobile';
  const tab: Tab = mobile ? 'featured' : chosenTab;
  const [showOther, setShowOther] = useState(false);
  const [bundles, setBundles] = useState<Bundle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<BundleHistoryEntry[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    api
      .getPublicBundles()
      .then((res) => setBundles(res.bundles))
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load the featured bundle'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (tab !== 'history' || history) return;
    api
      .getAllBundles()
      .then((res) => setHistory(res.bundles))
      .catch((err) => setHistoryError(err instanceof Error ? err.message : 'Failed to load the bundles'));
  }, [tab, history]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!history) return [];
    return q
      ? history.filter((b) => `${b.name} ${localizedName(b.uuid, b.name, localizedNames)}`.toLowerCase().includes(q))
      : history;
  }, [history, query, localizedNames]);

  // Skin bundles first; the many team capsules and the packs that hold no skins go under a fold at the end.
  const hasContent = (b: BundleHistoryEntry) => b.items.length > 0 || (b.accessories?.length ?? 0) > 0;
  const main = filtered.filter((b) => !b.capsule && hasContent(b));
  const other = filtered.filter((b) => b.capsule || !hasContent(b));

  const label = (en: string, zhTW: string, zhCN: string) => (language === 'en-US' ? en : language === 'zh-TW' ? zhTW : zhCN);

  return (
    <div className="min-h-dvh">
      <AppHeader />

      <main id="main" className="mx-auto max-w-6xl px-4 py-10">
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <h2 className="font-display text-xl uppercase tracking-[0.18em] text-text-primary">{label('Bundles', '組合包', '套装')}</h2>
          {cn && <GameToggle game={game} onChange={setGame} />}
          <div className={`flex gap-2 ${mobile ? 'hidden' : ''}`} role="tablist">
            {([['featured', label('On sale now', '當前上架', '当前上架')], ['history', label('All bundles', '歷史組合包', '历史套装')]] as const).map(([id, text]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={`rounded-sm border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  tab === id ? 'border-accent-red/70 bg-accent-red/10 text-text-primary' : 'border-border text-text-secondary hover:text-text-primary'
                }`}
              >
                {text}
              </button>
            ))}
          </div>
        </div>

        {tab === 'featured' && cn ? (
          <CnBundles key={game} game={game} />
        ) : tab === 'featured' ? (
          loading ? (
            <BundleSkeleton />
          ) : error ? (
            <p className="py-20 text-center text-accent-red">{tr(error)}</p>
          ) : bundles.length === 0 ? (
            <p className="mx-auto max-w-md py-20 text-center text-sm leading-relaxed text-text-secondary">
              {tr('The featured bundle isn\'t available right now. It shows up here after anyone signs in and opens the store.')}
            </p>
          ) : (
            <div className="space-y-4">
              {bundles.map((bundle) => (
                <BundleCard key={bundle.uuid} bundle={bundle} />
              ))}
            </div>
          )
        ) : historyError ? (
          <p className="py-20 text-center text-accent-red">{tr(historyError)}</p>
        ) : !history ? (
          <BundleSkeleton />
        ) : (
          <>
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <SearchInput
                value={query}
                onChange={(v) => {
                  setQuery(v);
                  setShown(PAGE);
                }}
                placeholder={label('Search bundles...', '搜尋組合包...', '搜索套装...')}
                className="rounded-sm border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none transition-colors placeholder:text-text-secondary/50 focus:border-accent-red"
              />
              <span className="text-xs text-text-secondary">{filtered.length} {label('bundles', '個組合包', '个套装')}</span>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {main.slice(0, shown).map((bundle) => (
                <HistoryCard key={bundle.uuid} bundle={bundle} />
              ))}
            </div>
            {main.length > shown && (
              <div className="mt-6 text-center">
                <button
                  type="button"
                  onClick={() => setShown((n) => n + PAGE)}
                  className="rounded-sm border border-border bg-bg-secondary px-5 py-2 text-xs font-semibold uppercase tracking-widest text-text-secondary transition-colors hover:border-accent-red hover:text-text-primary"
                >
                  {label('Show more', '顯示更多', '显示更多')}
                </button>
              </div>
            )}
            {other.length > 0 && (
              <section className="mt-10">
                <button
                  type="button"
                  onClick={() => setShowOther((v) => !v)}
                  aria-expanded={showOther}
                  className="flex w-full items-center justify-between rounded-lg border border-border bg-bg-card px-4 py-3 text-left text-sm text-text-primary transition-colors hover:border-accent-red/60"
                >
                  <span>
                    {label('Team capsules and accessory packs', '戰隊膠囊與配件包', '战队胶囊与配件包')}
                    <span className="ml-2 text-text-secondary">{other.length}</span>
                  </span>
                  <span className="text-text-secondary">{showOther ? '−' : '+'}</span>
                </button>
                {showOther && (
                  <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {other.map((bundle) => (
                      <HistoryCard key={bundle.uuid} bundle={bundle} />
                    ))}
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
