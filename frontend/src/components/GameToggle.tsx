import { useText } from '../context/useText';
import type { TencentGame } from '../utils/tencentGame';

export default function GameToggle({ game, onChange }: { game: TencentGame; onChange: (game: TencentGame) => void }) {
  const tr = useText();
  return (
    <div role="group" className="inline-flex rounded-full border border-border bg-bg-secondary p-1">
      {(['pc', 'mobile'] as const).map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={game === value}
          onClick={() => onChange(value)}
          className={`rounded-full px-4 py-1.5 text-xs font-semibold transition-colors ${
            game === value ? 'bg-accent-red/15 text-text-primary' : 'text-text-secondary hover:text-text-primary'
          }`}
        >
          {value === 'pc' ? tr('PC') : tr('Mobile')}
        </button>
      ))}
    </div>
  );
}
