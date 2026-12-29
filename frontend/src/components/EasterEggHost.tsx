import { useText } from '../context/useText';
import { setEasterEggActive, toggleEasterEggMuted, useEasterEgg } from '../utils/easterEgg';

export default function EasterEggHost() {
  const tr = useText();
  const { active, muted } = useEasterEgg();
  if (!active) return null;

  return (
    <div
      className="fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-full border border-accent-red/50 bg-bg-card/90 px-3 py-1.5 text-xs text-text-primary shadow-lg shadow-black/40 backdrop-blur-md"
      role="status"
      aria-live="polite"
    >
      <span className="inline-block h-2 w-2 rounded-full bg-accent-red animate-pulse" aria-hidden="true" />
      <span className="font-display tracking-wider uppercase">朋友的酒</span>
      <button
        type="button"
        onClick={toggleEasterEggMuted}
        aria-label={muted ? tr('Unmute music') : tr('Mute music')}
        title={muted ? tr('Unmute') : tr('Mute')}
        className="rounded px-1.5 py-0.5 text-text-secondary transition-colors hover:bg-bg-secondary hover:text-text-primary"
      >
        {muted ? (
          <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M11 5L6 9H2v6h4l5 4V5z" />
            <line x1="23" y1="9" x2="17" y2="15" />
            <line x1="17" y1="9" x2="23" y2="15" />
          </svg>
        ) : (
          <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M11 5L6 9H2v6h4l5 4V5z" />
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
            <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
          </svg>
        )}
      </button>
      <button
        type="button"
        onClick={() => setEasterEggActive(false)}
        aria-label={tr('Stop easter egg')}
        title={tr('Stop')}
        className="rounded px-1.5 py-0.5 text-text-secondary transition-colors hover:bg-accent-red/20 hover:text-accent-red"
      >
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </div>
  );
}
