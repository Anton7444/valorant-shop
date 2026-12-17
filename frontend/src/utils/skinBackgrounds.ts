import { useSyncExternalStore } from 'react';

// Whether store cards show the skin's wallpaper / collection art behind the picture (on by default).
const KEY = 'skin-backgrounds';
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0';
  } catch {
    return true;
  }
}

export function setSkinBackgrounds(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    // Storage unavailable: the choice just won't persist.
  }
  listeners.forEach((fn) => fn());
}

export function useSkinBackgrounds(): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    read,
    () => true,
  );
}
