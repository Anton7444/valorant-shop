import { useText, type Translate } from '../context/useText';
import { thumb } from '../api/client';
import CurrencyIcon from './CurrencyIcon';
import { useEffect, useRef, useState } from 'react';
import type { Bundle, BundleItem } from '../types';
import { staggerStyle, trackPointer } from '../utils/spotlight';
import SkinVideoModal from './SkinVideoModal';
import SkinImage from './SkinImage';
import PlaceholderImage from './PlaceholderImage';
import { useLanguage } from '../context/useLanguage';
import { localizedName } from '../context/languageNames';

interface BundleCardProps {
  bundle: Bundle;
}

function formatTime(totalSecs: number, tr: Translate): string {
  const d = Math.floor(totalSecs / 86400);
  const h = Math.floor((totalSecs % 86400) / 3600);
  const m = Math.floor((totalSecs % 3600) / 60);
  const s = totalSecs % 60;
  if (d > 0) return tr('{0}d {1}h {2}m', d, h, m.toString().padStart(2, '0'));
  return tr('{0}h {1}m {2}s', h, m.toString().padStart(2, '0'), s.toString().padStart(2, '0'));
}

export default function BundleCard({ bundle }: BundleCardProps) {
  const tr = useText();
  const { localizedNames } = useLanguage();
  const bundleName = localizedName(bundle.uuid, bundle.name, localizedNames);
  const [remaining, setRemaining] = useState(bundle.duration_remaining_secs);
  const [prevSecs, setPrevSecs] = useState(bundle.duration_remaining_secs);

  if (bundle.duration_remaining_secs !== prevSecs) {
    setPrevSecs(bundle.duration_remaining_secs);
    setRemaining(bundle.duration_remaining_secs);
  }

  const isExpired = remaining <= 0;

  useEffect(() => {
    if (isExpired) return;
    const interval = setInterval(() => {
      setRemaining((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(interval);
  }, [isExpired]);

  const hasDiscount = bundle.total_discounted_price < bundle.total_base_price;

  return (
    <div
      className="card-motion card-motion-lg card-spotlight group/bundle relative overflow-hidden rounded-lg border border-border bg-bg-card"
      onPointerMove={trackPointer}
      style={staggerStyle(4)}
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border px-6 py-4">
        <h3
          className="text-xl text-text-primary"
          style={{ fontFamily: "'Oswald', sans-serif", fontWeight: 700 }}
        >
          {bundleName}
        </h3>
        <div className="flex items-center gap-2 text-sm text-accent-teal">
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
          {formatTime(remaining, tr)}
        </div>
      </div>

      {/* Bundle image if available */}
      {bundle.display_icon && (
        <div className="bg-bg-primary/50 p-4">
          <PlaceholderImage
            src={thumb(bundle.display_icon, 1280)}
            loading="lazy"
            alt={bundleName}
            className="h-40 w-full"
            imgClassName="object-contain transition-[opacity,transform] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover/bundle:scale-105"
          />
        </div>
      )}

      {/* Items grid */}
      <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-4">
        {bundle.items.map((item, index) => (
          <BundleItemTile key={item.uuid} item={item} index={index} />
        ))}
      </div>

      {/* Total price */}
      <div className="flex items-center justify-end gap-3 border-t border-border px-6 py-4">
        {hasDiscount && (
          <span className="text-sm text-text-secondary line-through">
            {bundle.total_base_price.toLocaleString()} VP
          </span>
        )}
        <span className="flex items-center gap-1 text-lg font-bold text-accent-red">
          <CurrencyIcon kind="vp" className="h-5 w-5" />
          {bundle.total_discounted_price.toLocaleString()} VP
        </span>
      </div>
    </div>
  );
}

function BundleItemTile({ item, index }: { item: BundleItem; index: number }) {
  const tr = useText();
  const { localizedNames } = useLanguage();
  const name = localizedName(item.uuid, item.name, localizedNames);
  // What the item costs on its own. The bundle price can make it free (a knife that comes with the
  // bundle has a discounted price of 0), so the full price is shown when there is one.
  const itemPrice = Math.max(item.base_price, item.discounted_price);
  const levels = item.levels ?? [];
  const hasVideo = levels.some((level) => level.video_url);
  const colors = item.chromas ?? [];
  const canPreview = hasVideo || colors.length > 1;
  const imageRef = useRef<HTMLDivElement>(null);
  const [videoOrigin, setVideoOrigin] = useState<DOMRect | null>(null);

  return (
    <div
      className="card-motion card-spotlight relative flex flex-col items-center overflow-hidden rounded border border-border/50 bg-bg-secondary p-2"
      onPointerMove={trackPointer}
      style={staggerStyle(index)}
    >
      <div
        ref={imageRef}
        onClick={() => canPreview && imageRef.current && setVideoOrigin(imageRef.current.getBoundingClientRect())}
        role={canPreview ? 'button' : undefined}
        aria-label={canPreview ? tr('Preview {0}', name) : undefined}
        className="mb-2 h-16 w-full"
        style={{ cursor: canPreview ? 'pointer' : 'default' }}
      >
        {item.display_icon ? (
          <SkinImage loading="lazy" src={item.animation || item.display_icon} alts={item.alt_icons} alt={name} className="h-full w-full object-contain" />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-xs text-text-secondary">{tr('No image')}</div>
        )}
      </div>
      <p className="line-clamp-1 text-center text-xs text-text-primary">{name}</p>
      <div className="mt-1 flex items-center gap-1 text-xs text-text-secondary">
        {itemPrice > 0 ? (
          <>
            <CurrencyIcon kind="vp" className="h-3.5 w-3.5" />
            {itemPrice.toLocaleString()}
          </>
        ) : (
          <span>{tr('Included')}</span>
        )}
      </div>
      {videoOrigin && canPreview && (
        <SkinVideoModal
          levels={levels}
          chromas={colors}
          fallbackIcon={item.display_icon}
          name={name}
          skinUuid={item.uuid}
          originRect={videoOrigin}
          onClose={() => setVideoOrigin(null)}
        />
      )}
    </div>
  );
}
