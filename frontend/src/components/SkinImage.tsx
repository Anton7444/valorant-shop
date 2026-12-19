import { useRef, useState } from 'react';

// Some skins' main icon is a square grey "X" placeholder instead of the weapon.
// Real weapon art is wide, so a near-square (or failed) image moves on to the
// next picture of the same skin; if every picture is square the last one stays.
const MIN_ASPECT = 1.15;

function SkinImageInner({
  src,
  alts = [],
  alt,
  className,
  loading,
  fetchPriority,
}: {
  src: string;
  alts?: string[];
  alt: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  fetchPriority?: 'high' | 'low' | 'auto';
}) {
  const candidates = [src, ...alts];
  const [index, setIndex] = useState(0);
  const [broken, setBroken] = useState(false);
  // Index of the most recent picture that actually loaded (even a square one), so a
  // failing last candidate falls back to it rather than showing the browser's broken-image icon.
  const loadedIndex = useRef(-1);
  const settled = useRef(false);
  const last = candidates.length - 1;

  if (broken) return <div className={`${className ?? ''} flex items-center justify-center text-sm text-text-secondary`}>{alt}</div>;

  return (
    <img
      src={candidates[Math.min(index, last)]}
      alt={alt}
      loading={loading}
      fetchPriority={fetchPriority}
      decoding="async"
      className={className}
      onLoad={(event) => {
        const { naturalWidth, naturalHeight } = event.currentTarget;
        loadedIndex.current = Math.min(index, last);
        if (!settled.current && index < last && naturalHeight > 0 && naturalWidth / naturalHeight < MIN_ASPECT) {
          setIndex(index + 1);
        }
      }}
      onError={() => {
        if (index < last) setIndex(index + 1);
        else if (loadedIndex.current >= 0 && loadedIndex.current < index) {
          settled.current = true;
          setIndex(loadedIndex.current);
        }
        else setBroken(true);
      }}
    />
  );
}

// Start over whenever the main picture changes (e.g. a card re-used after filtering).
export default function SkinImage(props: Parameters<typeof SkinImageInner>[0]) {
  return <SkinImageInner key={props.src} {...props} />;
}
