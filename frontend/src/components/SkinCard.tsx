import { useText } from '../context/useText';
import CurrencyIcon from './CurrencyIcon';
import SkinImage from './SkinImage';
import { thumb } from '../api/client';
import { useMetalCards } from '../utils/metalCards';
import { useSkinBackgrounds } from '../utils/skinBackgrounds';
import { useBackgroundBrightness } from '../utils/backgroundArt';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { SkinOffer } from '../types';
import { useLanguage } from '../context/useLanguage';
import { localizedName } from '../context/languageNames';
import SkinVideoModal from './SkinVideoModal';
import LimitedBadge from './LimitedBadge';
import { isLimitedEdition } from '../utils/limited';
import ColorDots from './ColorDots';
import { staggerStyle, trackPointer } from '../utils/spotlight';

const ReflectiveLayer = lazy(() =>
  import('./reflective/ReflectiveLayer').catch(() => ({ default: () => <></> })),
);

// A WebGL context and shader compilation per card can hold up the first paint.
// Start the decorative layer only once its card has reached the viewport.
function CardReflection() {
  const marker = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const target = marker.current;
    if (!target) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      setVisible(true);
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  if (!visible) return <span ref={marker} aria-hidden="true" className="pointer-events-none absolute inset-0" />;
  return (
    <Suspense fallback={null}>
      <ReflectiveLayer
        radius={8}
        intensity={0.4}
        className="pointer-events-none absolute inset-0 z-10 h-full w-full opacity-35 mix-blend-soft-light"
      />
    </Suspense>
  );
}

const TIER_COLOR_MAP: Record<string, string> = {
  select: 'var(--color-tier-select)',
  deluxe: 'var(--color-tier-deluxe)',
  premium: 'var(--color-tier-premium)',
  ultra: 'var(--color-tier-ultra)',
  exclusive: 'var(--color-tier-exclusive)',
};

function getTierColor(tierName: string, apiColor: string): string {
  const key = tierName.toLowerCase().replace(/\s*edition$/i, '');
  return TIER_COLOR_MAP[key] || (apiColor ? `#${apiColor.slice(0, 6)}` : 'var(--color-text-secondary)');
}

interface SkinCardProps {
  skin: SkinOffer;
  startRevealed?: boolean;
  index?: number;
  /** Night Market: the sale price and discount, shown next to the struck-through regular price. */
  discountedCost?: number;
  discountPercent?: number;
}

export default function SkinCard({ skin, startRevealed = false, index = 0, discountedCost, discountPercent }: SkinCardProps) {
  const tr = useText();
  const { localizedNames } = useLanguage();
  const metal = useMetalCards();
  const artBrightness = useBackgroundBrightness();
  const background = useSkinBackgrounds() && skin.background;
  const name = localizedName(skin.uuid, skin.name, localizedNames);
  const tierColor = getTierColor(skin.content_tier_name, skin.content_tier_color);

  const [revealed, setRevealed] = useState(startRevealed);
  const [bursting, setBursting] = useState(false);
  const [videoOrigin, setVideoOrigin] = useState<DOMRect | null>(null);
  const imageWrapRef = useRef<HTMLDivElement>(null);
  const hasVideo = !skin.owned && skin.levels.some((level) => level.video_url);
  const colors = skin.chromas ?? [];
  const [colorIndex, setColorIndex] = useState(0);
  const shownIcon = colorIndex > 0 && colors[colorIndex] ? colors[colorIndex].display_icon : skin.display_icon;
  const canPreview = !skin.owned && (hasVideo || colors.length > 1);

  function handleReveal() {
    if (revealed) return;
    setRevealed(true);
    setBursting(true);
    setTimeout(() => setBursting(false), 600);
  }

  function handleOpenVideo() {
    if (!canPreview || !imageWrapRef.current) return;
    setVideoOrigin(imageWrapRef.current.getBoundingClientRect());
  }

  return (
    <div
      className="card-motion card-spotlight group relative overflow-hidden rounded-lg border border-border bg-bg-card"
      onPointerMove={trackPointer}
      style={{
        ...staggerStyle(index),
        '--glow-color': tierColor,
      } as React.CSSProperties}
    >
      {metal && <CardReflection />}

      {/* Tier accent line at top -- visible even before reveal as a rarity hint */}
      <div className="h-0.5" style={{ backgroundColor: tierColor }} />

      {/* Reveal burst */}
      {bursting && (
        <div
          className="animate-reveal-burst pointer-events-none absolute inset-0 z-20 rounded-lg"
          style={{ background: `radial-gradient(circle, ${tierColor}80 0%, transparent 70%)` }}
        />
      )}

      <div className="[perspective:1200px]">
        <div className="grid">
          {/* WebKit can paint animated descendants through a rotated backface.
              Turn each side only to the edge and discard the spent cover. */}
          {(!revealed || bursting) && (
            <button
              type="button"
              onClick={handleReveal}
              disabled={revealed}
              aria-label={tr('Click to reveal skin')}
              className={`no-press block w-full text-left [grid-area:1/1] ${revealed ? 'skin-cover-out' : ''}`}
              style={{ cursor: revealed ? 'default' : 'pointer' }}
            >
              <div className="flex aspect-video items-center justify-center p-4">
                <div className="animate-mystery-pulse flex flex-col items-center gap-2">
                  <svg
                    className="h-10 w-10"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke={tierColor}
                    strokeWidth="1.5"
                  >
                    <path d="M12 2L2 12l10 10 10-10L12 2z" />
                  </svg>
                  <span className="text-[11px] font-semibold uppercase tracking-widest text-text-secondary">
                    {tr('Click to Reveal')}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-border p-4">
                <div className="min-w-0 space-y-1.5">
                  <div className="h-4 w-28 rounded bg-bg-secondary/70" />
                  <div
                    className="h-3.5 w-16 rounded-full"
                    style={{ backgroundColor: `${tierColor}33` }}
                  />
                </div>
                <div className="h-4 w-14 shrink-0 rounded bg-bg-secondary/70" />
              </div>
            </button>
          )}

          <div
            className={`[grid-area:1/1] ${!revealed ? 'invisible' : bursting ? 'skin-face-in' : ''}`}
            inert={!revealed}
          >
            <div className={bursting ? 'animate-reveal-pop' : undefined}>
              {/* Skin image */}
              <div
                ref={imageWrapRef}
                onClick={handleOpenVideo}
                role={canPreview ? 'button' : undefined}
                aria-label={canPreview ? tr('Preview {0}', name) : undefined}
                className="relative flex aspect-video items-center justify-center p-4"
                style={{ cursor: canPreview ? 'pointer' : 'default' }}
              >
                {background && (
                  <img
                    alt=""
                    src={thumb(background)}
                    loading="lazy"
                    fetchPriority="low"
                    decoding="async"
                    onError={(e) => {
                      if (e.currentTarget.getAttribute('src') !== background) e.currentTarget.src = background;
                    }}
                    className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                    style={{
                      opacity: artBrightness / 100,
                      maskImage: 'linear-gradient(to bottom, #000 55%, transparent)',
                      WebkitMaskImage: 'linear-gradient(to bottom, #000 55%, transparent)',
                    }}
                  />
                )}
                {skin.display_icon ? (
                  <SkinImage
                    src={shownIcon}
                    loading={discountedCost == null ? 'eager' : 'lazy'}
                    fetchPriority={discountedCost == null ? 'high' : 'auto'}
                    alts={colorIndex > 0 ? undefined : skin.alt_icons}
                    alt={name}
                    className="relative h-full w-full object-contain drop-shadow-lg transition-transform duration-500 ease-[cubic-bezier(0.34,1.56,0.64,1)] group-hover:-translate-y-0.5 group-hover:scale-105"
                  />
                ) : (
                  <div className="text-sm text-text-secondary">{tr('No image')}</div>
                )}

                {skin.owned && (
                  <div
                    className="animate-purchased-fade pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2"
                    style={{ background: 'rgba(10, 16, 24, 0.72)' }}
                    role="img"
                    aria-label={tr('Purchased')}
                  >
                    <svg className="h-12 w-12" viewBox="0 0 56 56" fill="none">
                      <circle cx="28" cy="28" r="24" stroke="var(--color-accent-teal)" strokeOpacity="0.18" strokeWidth="2" />
                      <circle
                        className="purchased-ring"
                        cx="28"
                        cy="28"
                        r="24"
                        stroke="var(--color-accent-teal)"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        transform="rotate(-90 28 28)"
                      />
                      <path
                        className="purchased-check"
                        d="M17 29.5l7.5 7.5L39 20"
                        stroke="var(--color-accent-teal)"
                        strokeWidth="3.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span
                      className="text-xs tracking-[0.35em] text-accent-teal"
                      style={{ fontFamily: "'Oswald', sans-serif", fontWeight: 600 }}
                    >
                      {tr('PURCHASED')}
                    </span>
                  </div>
                )}
        {colors.length > 1 && !skin.owned && <ColorDots colors={colors} index={colorIndex} onChange={setColorIndex} />}
                {canPreview && (
                  <div
                    className="pointer-events-none absolute inset-0 rounded-t-md opacity-0 transition-opacity duration-200 group-hover:opacity-100"
                    style={{ boxShadow: 'inset 0 0 0 2px var(--glow-color), inset 0 0 18px -6px var(--glow-color)' }}
                  />
                )}
              </div>

              {/* Info */}
              <div className="relative flex items-center justify-between border-t border-border bg-bg-card p-4">
                <div className="min-w-0">
                  <h3
                    className="truncate text-base text-text-primary"
                    style={{ fontFamily: "'Oswald', sans-serif", fontWeight: 600 }}
                  >
                    {name}
                  </h3>
                  {/* Tier badge */}
                  <span
                    className="mt-1 inline-block rounded-sm px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white"
                    style={{ backgroundColor: tierColor }}
                  >
                    {tr.tier(skin.content_tier_name)}
                  </span>
                  {isLimitedEdition(skin.name) && <LimitedBadge className="ml-1.5" />}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-0.5 text-text-primary">
                  {discountedCost != null && (
                    <div className="flex items-center gap-1.5">
                      {discountPercent ? (
                        <span className="rounded-sm bg-accent-red px-1.5 py-0.5 text-[10px] font-bold text-white">-{discountPercent}%</span>
                      ) : null}
                      <span className="text-xs text-text-secondary line-through">{skin.cost.toLocaleString()}</span>
                    </div>
                  )}
                  <div className="flex items-center gap-1">
                    <CurrencyIcon kind="vp" className="h-4 w-4" />
                    <span className="text-sm font-semibold">{(discountedCost ?? skin.cost).toLocaleString()}</span>
                    <span className="text-xs text-text-secondary">VP</span>
                  </div>
                </div>
                {skin.owned && (
                  <div className="pointer-events-none absolute inset-0" style={{ background: 'rgba(10, 16, 24, 0.72)' }} />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Hover glow */}
      <div
        className="pointer-events-none absolute inset-0 rounded-lg opacity-0 transition-opacity duration-200 group-hover:opacity-100"
        style={{
          boxShadow: `inset 0 0 0 1px ${tierColor}40, 0 0 20px ${tierColor}15`,
        }}
      />

      {videoOrigin && canPreview && (
        <SkinVideoModal
          levels={skin.levels}
          chromas={colors}
          initialColor={colorIndex}
          fallbackIcon={skin.display_icon}
          name={name}
          limited={isLimitedEdition(skin.name)}
          skinUuid={skin.uuid}
          originRect={videoOrigin}
          onClose={() => setVideoOrigin(null)}
        />
      )}
    </div>
  );
}

