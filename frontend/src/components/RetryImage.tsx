import { useState } from 'react';

/** A lazy image that tries again (a few times, with a growing pause) if the first request fails,
    for example when the server briefly refuses a burst of requests. */
export default function RetryImage({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <img
      key={attempt}
      src={attempt === 0 ? src : `${src}${src.includes('?') ? '&' : '?'}r=${attempt}`}
      alt={alt}
      loading="lazy"
      decoding="async"
      className={className}
      onError={() => {
        if (attempt < 3) window.setTimeout(() => setAttempt((n) => n + 1), 2000 * (attempt + 1));
      }}
    />
  );
}
