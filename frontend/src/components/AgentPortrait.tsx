import { useState } from 'react';
import { thumb } from '../api/client';

export default function AgentPortrait({ name, uuid, icon, small = false, tile = false }: {
  name: string;
  uuid?: string | null;
  icon?: string;
  small?: boolean;
  tile?: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const asset = uuid ? `https://media.valorant-api.com/agents/${uuid}/displayicon.png` : '';
  const sources = [...new Set([asset && thumb(asset, 160), asset, icon?.startsWith('https://') && icon].filter(Boolean))];
  const src = sources[attempt];
  const size = tile ? 'aspect-square w-full' : small ? 'h-8 w-8' : 'h-11 w-11 sm:h-12 sm:w-12';
  return (
    <span className={`grid ${size} shrink-0 place-items-center overflow-hidden rounded-sm bg-black/35`}>
      {src ? (
        <img src={src} alt={name} referrerPolicy="no-referrer" loading="lazy" className="h-full w-full object-cover"
          onError={() => setAttempt((n) => n + 1)} />
      ) : (
        <span aria-hidden="true" className="text-sm font-bold text-slate-300">{name.charAt(0) || '?'}</span>
      )}
    </span>
  );
}
