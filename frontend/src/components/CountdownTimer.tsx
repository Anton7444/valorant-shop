import { useText } from '../context/useText';
import { useEffect, useRef, useState } from 'react';

interface CountdownTimerProps {
  secondsRemaining: number;
  onExpire?: () => void;
  label?: string;
}

export default function CountdownTimer({ secondsRemaining, onExpire, label }: CountdownTimerProps) {
  const tr = useText();
  const [remaining, setRemaining] = useState(secondsRemaining);
  const [prevSecs, setPrevSecs] = useState(secondsRemaining);
  // The moment the countdown ends. Counting the seconds down one tick at a time drifts as soon as the
  // browser slows the timer of a background tab, so the time left is always worked out from this.
  const endsAt = useRef(0);
  const fired = useRef(false);
  const onExpireRef = useRef(onExpire);

  if (secondsRemaining !== prevSecs) {
    setPrevSecs(secondsRemaining);
    setRemaining(secondsRemaining);
  }

  useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  // A new time from the server restarts the countdown.
  useEffect(() => {
    endsAt.current = Date.now() + secondsRemaining * 1000;
    fired.current = false;
  }, [secondsRemaining]);

  // Only a timer that actually counted down to zero should report expiry; a store that
  // arrives with no time left must not trigger an endless reload loop.
  const canExpire = secondsRemaining > 0;
  const isExpired = remaining <= 0;

  useEffect(() => {
    if (isExpired) return;

    function tick() {
      const left = Math.max(0, Math.ceil((endsAt.current - Date.now()) / 1000));
      setRemaining(left);
      if (left <= 0 && canExpire && !fired.current) {
        fired.current = true;
        onExpireRef.current?.();
      }
    }

    const interval = setInterval(tick, 1000);
    // Coming back to the tab: catch up at once instead of waiting for the next (throttled) tick.
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
    };
  }, [isExpired, canExpire]);

  // Reached zero while the page was not looking (the state above only changes on a tick).
  useEffect(() => {
    if (isExpired && canExpire && !fired.current) {
      fired.current = true;
      onExpireRef.current?.();
    }
  }, [isExpired, canExpire]);

  const days = Math.floor(remaining / 86400);
  const hours = Math.floor((remaining % 86400) / 3600);
  const minutes = Math.floor((remaining % 3600) / 60);
  const seconds = remaining % 60;

  return (
    <div className="flex items-center gap-2 text-accent-teal">
      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="12" cy="12" r="10" />
        <polyline points="12 6 12 12 16 14" />
      </svg>
      <span className="text-center text-base font-semibold tracking-wide sm:text-lg">
        {label ?? tr('Store refreshes in')}{' '}
        <span className="whitespace-nowrap font-bold tabular-nums">
          {days > 0 && tr('{0}d', days) + ' '}
          {tr('{0}h {1}m {2}s', hours, minutes.toString().padStart(2, '0'), seconds.toString().padStart(2, '0'))}
        </span>
      </span>
    </div>
  );
}
