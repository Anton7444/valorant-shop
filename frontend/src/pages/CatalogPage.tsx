import { useText } from '../context/useText';
import {useAuth} from '../hooks/useAuth'
import {Link} from 'react-router-dom'
import {Heart} from '../components/Heart'
import {useWishlist, type Item} from '../hooks/useWishlist'
import { useEffect, useMemo, useState } from 'react';
import * as api from '../api/client';
import type { CatalogResponse } from '../types';
import { useLanguage } from '../context/useLanguage';
import AppHeader from '../components/AppHeader';
import SearchInput from '../components/SearchInput';
import { CardGridSkeleton, FiltersSkeleton } from '../components/Skeletons';
import SkinCollectionCard from '../components/SkinCollectionCard';
import SkinFilters from '../components/SkinFilters';
import { filterSkins, tiersOf, toggle } from '../utils/skinFilters';
import { localizedName } from '../context/languageNames';

const PAGE_SIZE = 60;
const EMPTY_CATALOG: CatalogResponse = { skins: [], weapons: [] };

// Public page: the catalog is static game data, so no login is needed.
export default function CatalogPage() {
  const { state: { account }, restoring } = useAuth();
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Fetch public data once, in parallel with session restoration.
  useEffect(() => {
    api.getCatalog().then(setCatalog)
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load catalog'));
  }, []);

  if (restoring) {
    return <main className="mx-auto max-w-6xl px-4 py-10"><FiltersSkeleton /><CardGridSkeleton /></main>;
  }

  return <Catalog key={account?.email} email={account?.email} catalog={catalog} error={error} />;
}

function Catalog({ email, catalog, error }: {
  email?: string;
  catalog: CatalogResponse | null;
  error: string | null;
}) {
  const tr = useText();
  const loading = !catalog && !error;
  const { skins, weapons } = catalog ?? EMPTY_CATALOG;
  const {items: accountItems,pref,star,busy,error:saveError}=useWishlist(email)
  const [mode,setMode]=useState(email && location.search.includes('favorites=1')?'Favorites':'Skins')
  const [publicItems, setPublicItems] = useState<Item[] | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const items = publicItems ?? accountItems;
  const itemsReady = email ? Boolean(pref) : publicItems !== null;

  useEffect(() => {
    if (email || mode !== 'Accessories' || publicItems || catalogError) return;
    let active = true;
    api.request<Item[]>('/api/store/catalog/accessories')
      .then(data => { if (active) setPublicItems(data); })
      .catch(() => { if (active) setCatalogError(true); });
    return () => { active = false; };
  }, [email, mode, publicItems, catalogError]);

  const [kind,setKind]=useState('All')
  const { localizedNames } = useLanguage();
  const [query, setQuery] = useState('');
  const [weaponFilter, setWeaponFilter] = useState<Set<string>>(new Set());
  const [tierFilter, setTierFilter] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(PAGE_SIZE);

  const tiers = useMemo(() => tiersOf(skins), [skins]);
  const filtered = useMemo(
    () => filterSkins(skins, '', weaponFilter, tierFilter, localizedNames).filter(s=>{
      const full=[s.name,s.weapon,localizedName(s.uuid,s.name,localizedNames),localizedName(s.weapon,s.weapon,localizedNames)].join(' ').toLowerCase()
      return query.trim().toLowerCase().split(/\s+/).every(word=>full.includes(word))
    }),
    [skins, query, weaponFilter, tierFilter, localizedNames],
  );
  const hasFilters = weaponFilter.size > 0 || tierFilter.size > 0 || query !== '';

  const found=useMemo(()=>{
    if(mode==='Skins')return []
    const lookup=new Map(items.map(i=>[i[0],i]))
    const list:Item[]=mode==='Favorites'?(pref?.ids??[]).map(id=>lookup.get(id)??[id,'Unavailable',id,'']):items.filter(i=>i[1]!=='Skin')
    return list.filter(([id,type,name])=>(kind==='All'||kind===type)&&
      query.trim().toLowerCase().split(/\s+/).every(word=>(name+' '+localizedName(id,name,localizedNames)).toLowerCase().includes(word)))
  },[mode,items,pref,kind,query,localizedNames])
  const count=mode==='Skins'?filtered.length:found.length
  return (
    <div className="min-h-dvh">
      <AppHeader />

      <main id="main" className="mx-auto max-w-6xl px-4 py-10">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-xl uppercase tracking-[0.18em] text-text-primary">
            {tr(mode)} {(mode === 'Skins' ? !loading && !error : itemsReady) && <span className="text-text-secondary">({count})</span>}
          </h2>
          <SearchInput
            value={query}
            onChange={(value) => {
              setQuery(value);
              setLimit(PAGE_SIZE);
            }}
            placeholder={mode==="Skins"?tr('Search skin or weapon…'):tr('Search by name…')}
            className="rounded-sm border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none transition-colors placeholder:text-text-secondary/50 focus:border-accent-red"
          />
        </div>

        <div className="mb-5 flex flex-wrap items-center gap-2 text-sm text-text-primary">
          {(email?['Skins','Accessories','Favorites']:['Skins','Accessories']).map(tab=>
            <button key={tab} aria-pressed={tab===mode} className={'font-display inline-flex items-center rounded border px-3 py-2 text-xs uppercase tracking-widest '+(tab===mode?'border-accent-red bg-accent-red/10':'border-border hover:border-accent-red')}
              onClick={()=>{setMode(tab);setKind('All');setQuery('');setLimit(PAGE_SIZE)}}>
              {tab==='Favorites'?<> <span className="mr-1 text-accent-red"><Heart/></span>{tr('Favorites')} {pref?.ids.length??0}</>:tr(tab)}
            </button>)}
          <Link className="text-xs text-text-secondary underline" to="/settings">{email?tr('Email alerts'):tr('Sign in to save favorites')}</Link>
          <span role="status" className="text-xs text-text-secondary">{saveError|| (busy?tr('Saving…'):pref?tr('Tap the heart to save ·') + ' '+pref.ids.length+'/200':'')}</span>
        </div>
        {mode!=='Skins' && <div className="mb-6 flex flex-wrap gap-2">
          {['All',...(mode==='Favorites'?['Skin']:[]),'Buddy','Spray','Card','Title'].map(k=>
            <button key={k} aria-pressed={k===kind} className={'font-display rounded border px-3 py-2 text-xs uppercase tracking-widest '+(k===kind?'border-accent-red text-text-primary':'border-border text-text-secondary')}
              onClick={()=>{setKind(k);setLimit(PAGE_SIZE)}}>{tr(k)}</button>)}
        </div>}
        {mode==='Skins' && !loading && !error && (
          <SkinFilters
            weapons={weapons}
            tiers={tiers}
            weaponFilter={weaponFilter}
            tierFilter={tierFilter}
            hasFilters={hasFilters}
            onToggleWeapon={(w) => {
              setWeaponFilter((cur) => toggle(cur, w));
              setLimit(PAGE_SIZE);
            }}
            onToggleTier={(t) => {
              setTierFilter((cur) => toggle(cur, t));
              setLimit(PAGE_SIZE);
            }}
            onClear={() => {
              setWeaponFilter(new Set());
              setTierFilter(new Set());
              setQuery('');
              setLimit(PAGE_SIZE);
            }}
          />
        )}

        {mode!=='Skins'? <>
          {catalogError && (
            <button className="text-sm text-text-primary underline" onClick={() => setCatalogError(false)}>
              {tr('Could not load accessories. Retry')}
            </button>
          )}
          {!catalogError && !found.length && <p className="py-16 text-center text-text-secondary">{!itemsReady?(saveError||tr('Loading…')):mode==='Favorites'&&!pref?.ids.length?tr('Tap the heart on a skin or accessory to save it here.'):tr('No matching items.')}</p>}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {found.slice(0,limit).map(([id,type,name,icon])=>
              <div key={id} className="relative flex min-w-0 flex-col rounded-lg border border-border bg-bg-card p-3 text-text-primary">
                {star(id,localizedName(id,name,localizedNames))}
                <span className="text-xs uppercase tracking-widest text-text-secondary">{type === 'Unavailable' ? tr('Unavailable item') : tr(type)}</span>
                <div className="grid h-32 place-items-center pt-5">{icon?<img src={icon} alt="" loading="lazy" className="h-24 w-full object-contain"/>:<span className="text-2xl text-text-secondary">Aa</span>}</div>
                <span className="break-words text-sm font-semibold">{localizedName(id,name,localizedNames)}</span>
              </div>)}
          </div>
          {count>limit && <button className="mt-6 rounded border border-border p-3 text-text-primary" onClick={()=>setLimit(limit+PAGE_SIZE)}>{tr('Show more (')}{count-limit})</button>}
        </>:loading ? (
          <>
            <FiltersSkeleton />
            <CardGridSkeleton />
          </>
        ) : error ? (
          <p className="py-20 text-center text-accent-red">{tr(error)}</p>
        ) : filtered.length === 0 ? (
          <p className="py-20 text-center text-text-secondary">{tr('No skins found.')}</p>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3">
              {filtered.slice(0, limit).map((skin, index) => (
                <SkinCollectionCard
                  key={skin.uuid}
                  action={star(skin.uuid, localizedName(skin.uuid, skin.name, localizedNames))}
                  skin={skin}
                  index={index}
                  subtitle={localizedName(skin.weapon, skin.weapon, localizedNames)}
                />
              ))}
            </div>
            {filtered.length > limit && (
              <div className="mt-8 text-center">
                <button
                  type="button"
                  onClick={() => setLimit((n) => n + PAGE_SIZE)}
                  className="rounded-sm border border-border bg-bg-secondary px-5 py-2 text-xs font-semibold uppercase tracking-widest text-text-secondary transition-colors hover:border-accent-red hover:text-text-primary"
                >
                  {tr('Show more (')}{filtered.length - limit})
                </button>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
