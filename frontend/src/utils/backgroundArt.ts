import { useSyncExternalStore } from 'react';

// How bright the background pictures are (match history maps, store card wallpapers), 10-100 %.
const KEY = 'background-art-brightness';
export const DEFAULT_BRIGHTNESS = 45;
const listeners = new Set<() => void>();

function read(): number {
  try {
    const n = Number(localStorage.getItem(KEY));
    return localStorage.getItem(KEY) !== null && n >= 10 && n <= 100 ? n : DEFAULT_BRIGHTNESS;
  } catch {
    return DEFAULT_BRIGHTNESS;
  }
}

export function setBackgroundBrightness(value: number): void {
  try {
    localStorage.setItem(KEY, String(Math.min(100, Math.max(10, Math.round(value)))));
  } catch {
    // Storage unavailable: the choice just won't persist.
  }
  listeners.forEach((fn) => fn());
}

/** Brightness of the background pictures as a percentage. */
export function useBackgroundBrightness(): number {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    read,
    () => DEFAULT_BRIGHTNESS,
  );
}
