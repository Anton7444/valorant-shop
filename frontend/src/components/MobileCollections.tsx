import { useState } from 'react';
import { useText } from '../context/useText';
import type { Collection } from '../types';

const TITLES: Record<Collection['key'], string> = {
  card: 'Player cards', spray: 'Sprays', charm: 'Charms', totem: 'Totems', title: 'Titles',
};
const PREVIEW = 10;

function Section({ collection }: { collection: Collection }) {
  const tr = useText();
  const [all, setAll] = useState(false);
  const items = all ? collection.items : collection.items.slice(0, PREVIEW);
  const tall = collection.key === 'card';
  return (
    <section className="mt-10">
      <h2 className="mb-4 font-display text-base uppercase tracking-[0.18em] text-text-primary">
        {tr(TITLES[collection.key])} <span className="text-text-secondary">({collection.items.length})</span>
      </h2>
      <ul className="grid grid-cols-3 gap-3 sm:grid-cols-5 lg:grid-cols-8">
        {items.map((item, index) => (
          <li key={`${item.name}-${index}`} className="flex flex-col items-center gap-1 rounded-lg border border-border bg-bg-card p-2 text-center">
            <img src={item.icon} alt="" loading="lazy" referrerPolicy="no-referrer" className={`w-full object-contain ${tall ? 'h-32' : 'h-16'}`} />
            <span className="text-xs text-text-secondary wrap-anywhere">{item.name}</span>
          </li>
        ))}
      </ul>
      {!all && collection.items.length > PREVIEW && (
        <button type="button" onClick={() => setAll(true)} className="mt-3 text-xs text-accent-teal hover:underline">
          {tr('Show all {0}', collection.items.length)}
        </button>
      )}
    </section>
  );
}

/** Everything a Tencent mobile player owns besides weapon skins. */
export default function MobileCollections({ collections }: { collections: Collection[] }) {
  return collections.map((c) => <Section key={c.key} collection={c} />);
}
