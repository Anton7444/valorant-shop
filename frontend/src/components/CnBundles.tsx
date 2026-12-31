import { useEffect, useState } from 'react';
import * as api from '../api/client';
import { useText } from '../context/useText';
import type { CnBundle } from '../types';
import type { TencentGame } from '../utils/tencentGame';
import CurrencyIcon from './CurrencyIcon';
import { CardGridSkeleton } from './Skeletons';

const PAGE = 12;

/** Tencent's bundle shop, for either game. */
export default function CnBundles({ game }: { game: TencentGame }) {
  const tr = useText();
  const [bundles, setBundles] = useState<CnBundle[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    let active = true;
    api.getCnBundles(game)
      .then((res) => { if (active) setBundles(res.bundles); })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : 'Could not load the bundle store. Try again.'); });
    return () => { active = false; };
  }, [game, attempt]);

  if (error) {
    return (
      <div className="space-y-3 py-10 text-center">
        <p role="alert" className="text-accent-red">{tr(error)}</p>
        <button onClick={() => { setError(null); setAttempt((n) => n + 1); }} className="text-sm text-accent-teal underline">{tr('Retry')}</button>
      </div>
    );
  }
  if (!bundles) return <CardGridSkeleton />;
  return (
    <>
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {bundles.slice(0, shown).map((bundle) => (
          <li key={bundle.id} className="overflow-hidden rounded-lg border border-border bg-bg-card">
            <img src={bundle.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="aspect-video w-full bg-bg-secondary object-contain" />
            <div className="space-y-2 p-3">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-semibold text-text-primary">{bundle.name}</h3>
                {bundle.owned ? (
                  <span className="shrink-0 text-xs text-accent-teal">{tr('Owned')}</span>
                ) : bundle.price != null && (
                  <span className="flex shrink-0 items-center gap-1 text-sm font-semibold text-text-primary">
                    <CurrencyIcon kind="vp" className="h-4 w-4" />
                    {bundle.price.toLocaleString()}
                  </span>
                )}
              </div>
              {bundle.tag && <span className="inline-block rounded-sm bg-accent-red/15 px-2 py-0.5 text-xs text-rose-300">{bundle.tag}</span>}
              <ul className="flex flex-wrap gap-2">
                {bundle.items.map((item, index) => (
                  <li key={`${item.name}-${index}`} title={item.name}>
                    <img src={item.icon} alt={item.name} loading="lazy" referrerPolicy="no-referrer" className="h-11 w-14 rounded-sm bg-bg-secondary object-contain" />
                  </li>
                ))}
              </ul>
            </div>
          </li>
        ))}
      </ul>
      {shown < bundles.length && (
        <button type="button" onClick={() => setShown((n) => n + PAGE * 2)} className="mt-4 w-full rounded border border-border py-2 text-xs text-accent-teal">
          {tr('Show all {0}', bundles.length)}
        </button>
      )}
    </>
  );
}
