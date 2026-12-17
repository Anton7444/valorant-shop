const IDS = {
  vp: '85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741',
  rp: 'e59aa87c-4cbf-517a-5983-6e81511be9b7',
} as const;

/** The game's own Valorant Points / Radianite Points icon. */
export default function CurrencyIcon({ kind, className = 'h-4 w-4' }: { kind: 'vp' | 'rp'; className?: string }) {
  return (
    <img
      src={`https://media.valorant-api.com/currencies/${IDS[kind]}/displayicon.png`}
      alt={kind === 'vp' ? 'VP' : 'RP'}
      loading="lazy"
      className={`inline-block shrink-0 object-contain ${className}`}
    />
  );
}
