import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import * as api from '../api/client';
import type { InventoryResponse, OwnedSkin } from '../types';
import { useLanguage } from '../context/useLanguage';
import AppHeader from '../components/AppHeader';
import SearchInput from '../components/SearchInput';
import { CardGridSkeleton, FiltersSkeleton } from '../components/Skeletons';
import SkinFilters from '../components/SkinFilters';
import { filterSkins, sortSkins, tiersOf, toggle } from '../utils/skinFilters';
import SkinCollectionCard from '../components/SkinCollectionCard';
import CurrencyIcon from '../components/CurrencyIcon';

export default function InventoryPage() {
  const { state, dispatch } = useAuth();
  const cn = state.puuid?.startsWith('cn:');
  const navigate = useNavigate();
  const { localizedNames, language } = useLanguage();
  const [skins, setSkins] = useState<OwnedSkin[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [weapons, setWeapons] = useState<string[]>([]);
  const [totals, setTotals] = useState<Pick<InventoryResponse, 'value_vp' | 'rp_used' | 'estimated_count' | 'unpriced_count'> | null>(null);
  const [query, setQuery] = useState('');
  const [weaponFilter, setWeaponFilter] = useState<Set<string>>(new Set());
  const [tierFilter, setTierFilter] = useState<Set<string>>(new Set());

  useEffect(() => {
    api
      .getInventory()
      .then((res) => {
        setSkins(res.skins);
        setWeapons(res.weapons ?? []);
        setTotals({ value_vp: res.value_vp, rp_used: res.rp_used, estimated_count: res.estimated_count, unpriced_count: res.unpriced_count });
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : 'Failed to load inventory';
        if (message.includes('401') || message.includes('Not authenticated') || message.includes('Session expired')) {
          dispatch({ type: 'LOGOUT' });
          navigate('/', { replace: true });
          return;
        }
        setError(message);
      })
      .finally(() => setLoading(false));
  }, [dispatch, navigate]);

  const sorted = useMemo(() => sortSkins(skins), [skins]);
  const tiers = useMemo(() => tiersOf(sorted), [sorted]);
  const filtered = useMemo(
    () => filterSkins(sorted, query, weaponFilter, tierFilter, localizedNames),
    [sorted, query, weaponFilter, tierFilter, localizedNames],
  );
  const hasFilters = weaponFilter.size > 0 || tierFilter.size > 0 || query !== '';

  return (
    <div className="min-h-dvh">
      <AppHeader />

      <main id="main" className="mx-auto max-w-6xl px-4 py-10">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-xl uppercase tracking-[0.18em] text-text-primary">
            {cn ? '掌瓦展示 · Showcase' : 'My skins'} {!loading && !error && <span className="text-text-secondary">({skins.length})</span>}
          </h2>
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Search skins..."
            className="rounded-sm border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none transition-colors placeholder:text-text-secondary/50 focus:border-accent-red"
          />
        </div>

        {cn && <p className="mb-5 text-sm text-text-secondary">僅顯示目前角色在掌瓦展示的造型，可能不包含完整庫存。</p>}
        {!loading && !error && totals?.value_vp != null && (
          <div className="mb-6 grid grid-cols-3 gap-3 rounded-lg border border-border bg-bg-card p-3 text-center sm:text-left">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-text-secondary">{language === 'en-US' ? 'Inventory value' : language === 'zh-TW' ? '庫存價值' : '库存价值'}</div>
              <div
                className="mt-1 flex items-center justify-center gap-1.5 text-lg font-bold text-text-primary sm:justify-start"
                title={
                  totals.estimated_count || totals.unpriced_count
                    ? `${totals.estimated_count ?? 0} priced by edition, ${totals.unpriced_count ?? 0} without a price`
                    : undefined
                }
              >
                <CurrencyIcon kind="vp" className="h-5 w-5" />
                {totals.estimated_count || totals.unpriced_count ? '≈ ' : ''}{totals.value_vp.toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wider text-text-secondary">{language === 'en-US' ? 'RP used' : language === 'zh-TW' ? '已用R點' : '已用R点'}</div>
              <div className="mt-1 flex items-center justify-center gap-1.5 text-lg font-bold text-text-primary sm:justify-start">
                <CurrencyIcon kind="rp" className="h-5 w-5" />
                {(totals.rp_used ?? 0).toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wider text-text-secondary">{language === 'en-US' ? 'Skins' : language === 'zh-TW' ? '造型總數' : '皮肤总数'}</div>
              <div className="mt-1 text-lg font-bold text-text-primary">{skins.length.toLocaleString()}</div>
            </div>
          </div>
        )}

        {!loading && !error && (
          <SkinFilters
            weapons={weapons}
            tiers={tiers}
            weaponFilter={weaponFilter}
            tierFilter={tierFilter}
            hasFilters={hasFilters}
            onToggleWeapon={(w) => setWeaponFilter((cur) => toggle(cur, w))}
            onToggleTier={(t) => setTierFilter((cur) => toggle(cur, t))}
            onClear={() => {
              setWeaponFilter(new Set());
              setTierFilter(new Set());
              setQuery('');
            }}
          />
        )}

        {loading ? (
          <>
            <FiltersSkeleton />
            <CardGridSkeleton />
          </>
        ) : error ? (
          <div className="space-y-3 py-20 text-center">
            <p className="text-accent-red">{error}</p>
            <button onClick={() => window.location.reload()} className="text-sm text-accent-teal underline">Retry</button>
          </div>
        ) : filtered.length === 0 ? (
          <p className="py-20 text-center text-text-secondary">{cn && !hasFilters ? '這個角色尚未展示造型。' : 'No skins found.'}</p>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3">
            {filtered.map((skin, index) => (
              <SkinCollectionCard key={skin.uuid} skin={skin} index={index} />
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
