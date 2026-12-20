import { useSyncExternalStore } from 'react';
import BGM_URL from '../assets/valshop-egg.mp3';

const REQUIRED_CLICKS = 7;
const CLICK_RESET_MS = 2500;

// Measured from the trimmed track (starts right on the pickup into "哦耶耶 桃花"):
// ~130 BPM (0.4615s per beat) with the first kick drum landing at 0.10s.
const BEAT_PERIOD_SEC = 60 / 130;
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
let rafId: number | null = null;
let fallbackStartMs = 0;

function emit() {
  listeners.forEach((fn) => fn());
}

function getAudio(): HTMLAudioElement {
  if (!audio) {
    audio = new Audio(BGM_URL);
    audio.loop = true;
    audio.preload = 'auto';
    audio.volume = 0.55;
  }
  return audio;
}

function clearBeatVars() {
  const root = document.documentElement;
  root.classList.remove('valshop-egg-active');
  root.style.removeProperty('--egg-sx');
  root.style.removeProperty('--egg-sy');
  root.style.removeProperty('--egg-ty');
  root.style.removeProperty('--egg-beat');
}

function tickBeat() {
  if (!state.active) {
    rafId = null;
    return;
  }

  const timeSec =
    audio && !audio.paused && audio.currentTime > 0
      ? audio.currentTime
      : (performance.now() - fallbackStartMs) / 1000;

  const raw = (timeSec - BEAT_OFFSET_SEC) / BEAT_PERIOD_SEC;
  const phase = raw - Math.floor(raw); // 0..1, 0 = downbeat kick
  // Squash flat & wide on the kick, snap tall & hop up between beats.
  const height = Math.pow(Math.max(0, Math.sin(Math.PI * phase)), 0.72);
  const scaleY = 0.58 + 0.48 * height;
  const scaleX = 1.1 - 0.14 * height;
  const translateY = -10 * height;

  const root = document.documentElement;
  root.style.setProperty('--egg-sx', scaleX.toFixed(4));
  root.style.setProperty('--egg-sy', scaleY.toFixed(4));
  root.style.setProperty('--egg-ty', `${translateY.toFixed(2)}px`);
  root.style.setProperty('--egg-beat', height.toFixed(3));

  rafId = requestAnimationFrame(tickBeat);
}

function startBeatSync() {
  if (rafId !== null) cancelAnimationFrame(rafId);
  fallbackStartMs = performance.now();
  document.documentElement.classList.add('valshop-egg-active');
  rafId = requestAnimationFrame(tickBeat);
}

function stopBeatSync() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  clearBeatVars();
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
