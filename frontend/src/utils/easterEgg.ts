import { useSyncExternalStore } from 'react';
import BGM_URL from '../assets/valshop-egg.mp3';

const REQUIRED_CLICKS = 7;
const CLICK_RESET_MS = 2500;

// Measured from the trimmed track (starts right on the pickup into "哦耶耶 桃花"):
// ~130 BPM (0.461538s per beat) with the first kick drum landing at 0.10s.
const BEAT_PERIOD_SEC = 60 / 130;
const BEAT_PERIOD_MS = BEAT_PERIOD_SEC * 1000;
const BEAT_OFFSET_SEC = 0.1;

interface EasterEggState {
  active: boolean;
  muted: boolean;
}

const listeners = new Set<() => void>();
let state: EasterEggState = { active: false, muted: false };
let clickCount = 0;
let clickTimer: number | null = null;
let audio: HTMLAudioElement | null = null;
let syncTimer: number | null = null;

function emit() {
  listeners.forEach((fn) => fn());
}

function getBeatPhaseMs(): number {
  if (!audio || audio.paused || audio.currentTime <= 0) return 0;
  const raw = (audio.currentTime - BEAT_OFFSET_SEC) / BEAT_PERIOD_SEC;
  const phase = raw - Math.floor(raw); // 0..1, 0 = downbeat kick
  return phase * BEAT_PERIOD_MS;
}

// Re-align the GPU-composited CSS @keyframes animation to audio.currentTime
// without mutating :root CSS variables on every frame.
function syncEggAnimations(force = false) {
  if (!state.active || document.hidden || typeof document.getAnimations !== 'function') return;
  const targetMs = getBeatPhaseMs();
  for (const anim of document.getAnimations()) {
    if (anim instanceof CSSAnimation && anim.animationName === 'egg-bounce') {
      const cur = typeof anim.currentTime === 'number' ? ((anim.currentTime % BEAT_PERIOD_MS) + BEAT_PERIOD_MS) % BEAT_PERIOD_MS : 0;
      const delta = Math.abs(cur - targetMs);
      const wrapDelta = Math.min(delta, BEAT_PERIOD_MS - delta);
      if (force || wrapDelta > 30) {
        anim.currentTime = targetMs;
      }
    }
  }
}

function onVisibilityChange() {
  if (!document.hidden && state.active) syncEggAnimations(true);
}

function getAudio(): HTMLAudioElement {
  if (!audio) {
    audio = new Audio(BGM_URL);
    audio.loop = true;
    audio.preload = 'auto';
    audio.volume = 0.55;
    audio.addEventListener('playing', () => syncEggAnimations(true));
    audio.addEventListener('seeked', () => syncEggAnimations(true));
  }
  return audio;
}

function startBeatSync() {
  document.documentElement.classList.add('valshop-egg-active');
  document.addEventListener('visibilitychange', onVisibilityChange);
  if (syncTimer !== null) window.clearInterval(syncTimer);
  // Low-frequency drift check (and keeps newly mounted cards after navigation in phase).
  syncTimer = window.setInterval(() => syncEggAnimations(false), 1500);
  requestAnimationFrame(() => syncEggAnimations(true));
}

function stopBeatSync() {
  document.documentElement.classList.remove('valshop-egg-active');
  document.removeEventListener('visibilitychange', onVisibilityChange);
  if (syncTimer !== null) {
    window.clearInterval(syncTimer);
    syncTimer = null;
  }
}

export function setEasterEggActive(on: boolean): void {
  if (state.active === on) return;
  state = { ...state, active: on };

  if (on) {
    const el = getAudio();
    el.muted = state.muted;
    if (el.readyState > 0) el.currentTime = 0;
    // Trigger playback synchronously inside the click gesture for autoplay policies.
    void el.play().catch((err) => {
      console.warn('Easter egg audio playback failed:', err);
    });
    startBeatSync();
  } else {
    if (audio) {
      audio.pause();
      if (audio.readyState > 0) audio.currentTime = 0;
    }
    stopBeatSync();
  }

  emit();
}

export function toggleEasterEggMuted(): void {
  const muted = !state.muted;
  state = { ...state, muted };
  if (audio) {
    audio.muted = muted;
    if (!muted && state.active && audio.paused) {
      void audio.play().catch((err) => {
        console.warn('Easter egg audio playback failed:', err);
      });
    }
  }
  emit();
}

export function handleValshopClick(): boolean {
  if (clickTimer !== null) window.clearTimeout(clickTimer);
  clickCount += 1;
  clickTimer = window.setTimeout(() => {
    clickCount = 0;
    clickTimer = null;
  }, CLICK_RESET_MS);

  if (clickCount >= REQUIRED_CLICKS) {
    clickCount = 0;
    if (clickTimer !== null) {
      window.clearTimeout(clickTimer);
      clickTimer = null;
    }
    setEasterEggActive(!state.active);
    return true;
  }

  return false;
}

const SERVER_SNAPSHOT: EasterEggState = { active: false, muted: false };

export function useEasterEgg(): EasterEggState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => state,
    () => SERVER_SNAPSHOT,
  );
}
