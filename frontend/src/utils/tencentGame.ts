import { useState } from 'react';

/** Tencent accounts play two games; which one the profile and inventory show is remembered here. */
export type TencentGame = 'pc' | 'mobile';

const KEY = 'tencent-game';

export function useTencentGame(): [TencentGame, (game: TencentGame) => void] {
  const [game, setGame] = useState<TencentGame>(() => {
    try {
      return localStorage.getItem(KEY) === 'mobile' ? 'mobile' : 'pc';
    } catch {
      return 'pc';
    }
  });
  function choose(next: TencentGame) {
    setGame(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // only a convenience
    }
  }
  return [game, choose];
}
