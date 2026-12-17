import { useEffect, useState } from 'react';
import * as api from '../api/client';

// skin uuid -> the bundle it belongs to (a regular bundle rather than a team capsule when both exist)
let cache: Promise<Map<string, string>> | null = null;

function load(): Promise<Map<string, string>> {
  cache ??= api
    .getAllBundles()
    .then((res) => {
      const map = new Map<string, string>();
      // newest first: put capsules last so a regular bundle wins
      const ordered = [...res.bundles].sort((a, b) => Number(!!a.capsule) - Number(!!b.capsule));
      for (const bundle of ordered) {
        for (const item of bundle.items) if (!map.has(item.uuid)) map.set(item.uuid, bundle.uuid);
      }
      return map;
    })
    .catch(() => {
      cache = null;
      return new Map<string, string>();
    });
  return cache;
}

/** The bundle a skin came in, if the game data names one. */
export function useBundleOfSkin(skinUuid: string | undefined): string | null {
  const [found, setFound] = useState<{ skin: string; bundle: string | null } | null>(null);
  useEffect(() => {
    if (!skinUuid) return;
    let live = true;
    void load().then((map) => { if (live) setFound({ skin: skinUuid, bundle: map.get(skinUuid.toLowerCase()) ?? null }); });
    return () => { live = false; };
  }, [skinUuid]);
  return found && found.skin === skinUuid ? found.bundle : null;
}
