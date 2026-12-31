import type { GameLink } from '../types';

export function gameName(game: GameLink) {
  const platform = game.provider === 'tencent' ? 'Tencent' : 'Riot';
  return game.label || `${platform} · ${game.id.slice(0, 6)}`;
}

export function gameRegion(game: GameLink) {
  if (game.provider !== 'tencent') return ['Riot', game.region.toUpperCase()].filter(Boolean).join(' · ');
  return game.channel === 'qq' ? 'Tencent · QQ' : game.channel === 'wechat' ? 'Tencent · WeChat' : 'Tencent · CN';
}
