import { useText } from '../context/useText';
import type { TencentGame } from '../utils/tencentGame';
import AppHeader from './AppHeader';
import CnBundles from './CnBundles';
import GameToggle from './GameToggle';

/** The mobile game's shop: Tencent offers bundles there, not a daily rotation. */
export default function MobileShop({ onGame }: { onGame: (game: TencentGame) => void }) {
  const tr = useText();
  return (
    <div className="min-h-dvh">
      <AppHeader />
      <main id="main" className="mx-auto max-w-6xl px-4 py-6 sm:py-10">
        <div className="mb-5">
          <GameToggle game="mobile" onChange={onGame} />
        </div>
        <h2 className="mb-6 font-display text-xl uppercase tracking-[0.18em] text-text-primary">{tr('Bundle store')}</h2>
        <CnBundles game="mobile" />
      </main>
    </div>
  );
}
