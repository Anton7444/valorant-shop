import { useState } from 'react';
import type { GameLink } from '../types';

/** A linked game account's picture, or a coloured initial (R / T) when it has none. */
export default function GameAvatar({
  picture,
  provider,
  className = 'size-8',
}: {
  picture?: string | null;
  provider: GameLink['provider'];
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  return picture && !failed ? (
    <img src={picture} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)}
      className={`${className} shrink-0 rounded-full object-cover`} />
  ) : (
    <span aria-hidden="true" className={`grid ${className} shrink-0 place-items-center rounded-lg font-display ${provider === 'tencent' ? 'bg-sky-400/15 text-sky-300' : 'bg-accent-red/15 text-rose-300'}`}>
      {provider === 'tencent' ? 'T' : 'R'}
    </span>
  );
}
