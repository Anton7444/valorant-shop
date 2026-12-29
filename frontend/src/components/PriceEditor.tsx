import { useLanguage } from '../context/useLanguage';
import { localizedName } from '../context/languageNames';
import { useText } from '../context/useText';
import { useEffect, useState } from 'react';
import * as api from '../api/client';
import CurrencyIcon from './CurrencyIcon';
import SearchInput from './SearchInput';
import type { AdminPriceRow, PriceSource } from '../types';

const SOURCE_LABEL: Record<PriceSource, string> = {
  manual: 'Manual',
  store: 'Store',
  wiki: 'Wiki list',
  edition: 'By edition',
  estimate: 'Estimate',
  none: 'No price',
};

const chip = (on: boolean) =>
  `rounded-sm border px-2.5 py-1 text-xs uppercase tracking-wider transition-colors ${
    on ? 'border-accent-red bg-accent-red/15 text-text-primary' : 'border-border text-text-secondary hover:text-text-primary'
  }`;

function PriceRow({ row, onSaved }: { row: AdminPriceRow; onSaved: () => void }) {
  const tr = useText();
  const { localizedNames } = useLanguage();
  const name = localizedName(row.uuid, row.name, localizedNames);
  const [value, setValue] = useState(row.manual != null ? String(row.manual) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(price: number | null) {
    setBusy(true);
    setError('');
    try {
      await api.setAdminPrice(row.uuid, price);
      if (price == null) setValue('');
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  const parsed = value.trim() === '' ? null : Number(value);
  const valid = parsed !== null && Number.isInteger(parsed) && parsed >= 0;
  const unchanged = parsed === row.manual;

  return (
    <li className="flex flex-wrap items-center gap-3 border-t border-border/60 py-2.5 first:border-t-0">
      <div className="flex h-10 w-20 shrink-0 items-center justify-center rounded-sm bg-bg-primary/50">
        {row.icon && <img src={api.thumb(row.icon, 160)} alt="" loading="lazy" className="max-h-full max-w-full object-contain" />}
      </div>
      <div className="min-w-0 flex-1 basis-40">
        <p className="truncate text-sm text-text-primary">{name}</p>
        <p className="flex items-center gap-1.5 text-xs text-text-secondary">
          {row.price != null ? (
            <>
              <CurrencyIcon kind="vp" className="h-3.5 w-3.5" />
              <span className="tabular-nums text-text-primary">{row.price.toLocaleString()}</span>
            </>
          ) : (
            <span>—</span>
          )}
          <span className={row.source === 'none' || row.source === 'estimate' ? 'text-accent-red' : ''}>· {tr(SOURCE_LABEL[row.source])}</span>
        </p>
      </div>
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void save(parsed);
        }}
      >
        <input
          type="number"
          inputMode="numeric"
          min={0}
          step={50}
          value={value}
          placeholder="VP"
          onChange={(e) => setValue(e.target.value)}
          aria-label={tr('Manual price for {0}', name)}
          className="w-24 rounded-sm border border-border bg-bg-primary/60 px-2 py-1 text-sm tabular-nums text-text-primary outline-none focus:border-accent-red"
        />
        <button
          type="submit"
          disabled={busy || !valid || unchanged}
          className="rounded-sm border border-border px-2.5 py-1 text-xs uppercase tracking-wider text-text-primary transition-colors hover:border-accent-red disabled:opacity-40"
        >
          {tr('Save')}
        </button>
        {row.manual != null && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void save(null)}
            className="px-1.5 py-1 text-xs text-text-secondary underline-offset-2 hover:text-accent-red hover:underline disabled:opacity-40"
          >
            {tr('Clear')}
          </button>
        )}
      </form>
      {error && <p className="w-full text-xs text-accent-red">{tr(error)}</p>}
    </li>
  );
}

/** Settings > Skin prices (site owner only): fill in or correct the VP price of a knife or any other skin. */
export default function PriceEditor() {
  const tr = useText();
  const [kind, setKind] = useState<'knife' | 'other'>('knife');
  const [only, setOnly] = useState<'all' | 'missing' | 'manual'>('missing');
  const [q, setQ] = useState('');
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<{ key: string; rows: AdminPriceRow[]; total: number; error: string } | null>(null);
  const [more, setMore] = useState(false);

  const key = `${kind}|${only}|${q}|${version}`;
  const loading = data?.key !== key;
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;

  useEffect(() => {
    let live = true;
    api
      .getAdminPrices({ kind, q, only, offset: 0 })
      .then((res) => live && setData({ key, rows: res.skins, total: res.total, error: '' }))
      .catch((e) => live && setData({ key, rows: [], total: 0, error: e instanceof Error ? e.message : 'Could not load prices' }));
    return () => {
      live = false;
    };
  }, [kind, q, only, key]);

  function showMore() {
    setMore(true);
    api
      .getAdminPrices({ kind, q, only, offset: rows.length })
      .then((res) => setData((d) => (d && d.key === key ? { ...d, rows: [...d.rows, ...res.skins], total: res.total } : d)))
      .catch(() => undefined)
      .finally(() => setMore(false));
  }

  // After a save, fetch the list again so the row shows what the site now uses.
  const saved = () => setVersion((v) => v + 1);
  const error = data?.error ?? '';

  return (
    <div className="space-y-4">
      <p className="text-xs leading-relaxed text-text-secondary/80">
        {tr('A manual price overrides every other source on the bundle pages and in the inventory value. Only your account can see and change this.')}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={chip(kind === 'knife')} onClick={() => setKind('knife')}>{tr('Knives')}</button>
        <button type="button" className={chip(kind === 'other')} onClick={() => setKind('other')}>{tr('Other skins')}</button>
        <span className="mx-1 h-4 w-px bg-border" />
        <button type="button" className={chip(only === 'missing')} onClick={() => setOnly('missing')}>{tr('No firm price')}</button>
        <button type="button" className={chip(only === 'manual')} onClick={() => setOnly('manual')}>{tr('Manual')}</button>
        <button type="button" className={chip(only === 'all')} onClick={() => setOnly('all')}>{tr('All')}</button>
      </div>
      <SearchInput
        value={q}
        onChange={setQ}
        placeholder={tr('Search by name or weapon')}
        className="w-full rounded-sm border border-border bg-bg-primary/60 px-3 py-2 text-sm text-text-primary outline-none focus:border-accent-red"
      />
      {error && <p className="text-sm text-accent-red">{tr(error)}</p>}
      <ul>
        {rows.map((row) => (
          <PriceRow key={`${row.uuid}:${row.manual ?? ''}`} row={row} onSaved={saved} />
        ))}
      </ul>
      {!loading && rows.length === 0 && !error && <p className="text-sm text-text-secondary">{tr('Nothing here.')}</p>}
      <div className="flex items-center justify-between text-xs text-text-secondary">
        <span>{loading ? tr('Loading…') : tr('{0} of {1}', rows.length, total)}</span>
        {!loading && rows.length < total && (
          <button type="button" className="underline-offset-2 hover:text-text-primary hover:underline" disabled={more}
            onClick={showMore}>
            {tr('Show more')}
          </button>
        )}
      </div>
    </div>
  );
}
