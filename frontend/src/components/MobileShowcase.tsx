import { useText } from '../context/useText';
import type { Showcase } from '../types';

/** The mobile game's display case: player card, title and the sprays or charms on show. */
export default function MobileShowcase({ showcase }: { showcase: Showcase }) {
  const tr = useText();
  if (!showcase.card_image && !showcase.title && showcase.items.length === 0) return null;
  return (
    <section className="mb-8 rounded-lg border border-border bg-bg-card p-4">
      <h2 className="font-display text-sm uppercase tracking-[0.18em] text-text-primary">{tr('On display')}</h2>
      {(showcase.title || showcase.collection) && (
        <p className="mt-1 text-xs text-text-secondary">{[showcase.title, showcase.collection].filter(Boolean).join(' · ')}</p>
      )}
      <ul className="mt-3 flex flex-wrap gap-3">
        {showcase.card_image && (
          <li>
            <img src={showcase.card_image} alt={showcase.title ?? ''} loading="lazy" referrerPolicy="no-referrer" className="h-32 rounded-md object-contain" />
          </li>
        )}
        {showcase.items.map((item, index) => (
          <li key={`${item.name}-${index}`} className="flex w-24 flex-col items-center gap-1 text-center">
            <img src={item.icon} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-20 w-20 object-contain" />
            <span className="text-xs text-text-secondary">{item.name}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
