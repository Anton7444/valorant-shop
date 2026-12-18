import { useState } from 'react';

/** An image inside a box whose size is fixed up front: a pulsing block holds the place until
    the picture has loaded, then the picture fades in without moving anything around it. */
export default function PlaceholderImage({
  src,
  alt,
  className = '',
  imgClassName = '',
  loading,
}: {
  src: string;
  alt: string;
  /** Sizes the box (aspect ratio / height), never the picture. */
  className?: string;
  imgClassName?: string;
  loading?: 'lazy' | 'eager';
}) {
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  return (
    <div className={`relative overflow-hidden ${className}`}>
      {state === 'loading' && <div aria-hidden="true" className="absolute inset-0 animate-pulse bg-bg-secondary/70" />}
      {state !== 'failed' && (
        <img
          src={src}
          alt={alt}
          loading={loading}
          decoding="async"
          ref={(img) => {
            // Cached pictures can finish before React attaches onLoad.
            if (img?.complete && img.naturalWidth > 0 && state === 'loading') setState('loaded');
          }}
          onLoad={() => setState('loaded')}
          onError={() => setState('failed')}
          className={`absolute inset-0 h-full w-full transition-opacity duration-300 ${state === 'loaded' ? 'opacity-100' : 'opacity-0'} ${imgClassName}`}
        />
      )}
    </div>
  );
}
