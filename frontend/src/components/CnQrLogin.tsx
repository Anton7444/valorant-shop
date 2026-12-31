import { useText } from '../context/useText';
import { useCallback, useEffect, useRef, useState } from 'react';
import * as api from '../api/client';
import type { CNQrProvider } from '../api/client';

interface CnQrLoginProps {
  onSuccess: (sessionToken: string, puuid: string) => void;
  onBack: () => void;
}

type QrStatus = 'loading' | 'waiting' | 'scanned' | 'expired' | 'error';

export default function CnQrLogin({ onSuccess, onBack }: CnQrLoginProps) {
  const tr = useText();
  const [provider, setProvider] = useState<CNQrProvider>('qq');
  const [remaining, setRemaining] = useState(0);
  const [qrImage, setQrImage] = useState<string | null>(null);
  const [appLink, setAppLink] = useState<string | null>(null);
  // Only a phone or tablet has the QQ app to jump to.
  const [touch] = useState(() => window.matchMedia('(pointer: coarse)').matches);
  const [qrStatus, setQrStatus] = useState<QrStatus>('loading');
  const [message, setMessage] = useState('Generating QR code…');

  // Cookie fallback
  const [cnCookie, setCnCookie] = useState('');
  const [cookieBusy, setCookieBusy] = useState(false);
  const [cookieError, setCookieError] = useState<string | null>(null);

  const runIdRef = useRef(0);
  const onSuccessRef = useRef(onSuccess);
  useEffect(() => {
    onSuccessRef.current = onSuccess;
  }, [onSuccess]);

  const startQr = useCallback(async (target: CNQrProvider) => {
    const runId = ++runIdRef.current;
    setQrImage(null);
    setAppLink(null);
    setQrStatus('loading');
    setMessage(target === 'wechat' ? 'Generating WeChat QR code…' : 'Generating QQ QR code…');

    try {
      const start = await api.startCnQr(target);
      if (runId !== runIdRef.current) return;
      if (start.status !== 'ok' || !start.qr_id || !start.qr_image) {
        setQrStatus('error');
        setMessage(start.error ?? 'Failed to generate QR code. Try again.');
        return;
      }

      setQrImage(start.qr_image);
      setAppLink(start.app_link ?? null);
      setQrStatus('waiting');
      setMessage(target === 'wechat' ? 'Scan with WeChat on your phone' : 'Scan with QQ on your phone');

      const qrId = start.qr_id;
      const deadline = Date.now() + (start.expires_in ?? 120) * 1000;
      let failures = 0;
      while (runId === runIdRef.current) {
        const left = Math.ceil((deadline - Date.now()) / 1000);
        if (left <= 0) {
          setQrStatus('expired');
          setMessage('QR code expired. Refresh and scan again.');
          return;
        }
        setRemaining(left);
        // QQ polls quickly; WeChat uses long-polling on the backend so keep delay small.
        await new Promise((resolve) => setTimeout(resolve, target === 'qq' ? 2000 : 400));
        if (runId !== runIdRef.current) return;

        let poll: api.CNQrPollResponse;
        try {
          poll = await api.pollCnQr(qrId);
          failures = 0;
        } catch {
          if (runId !== runIdRef.current) return;
          if (++failures >= 3) {
            setQrStatus('error');
            setMessage('Connection failed. Refresh the QR code to retry.');
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 1500));
          continue;
        }
        if (runId !== runIdRef.current) return;

        if (poll.status === 'success' && poll.session_token && poll.puuid) {
          onSuccessRef.current(poll.session_token, poll.puuid);
          return;
        }
        if (poll.status === 'scanned') {
          setQrStatus('scanned');
          setMessage(poll.message ?? 'Scanned. Confirm sign-in on your phone.');
        } else if (poll.status === 'expired') {
          setQrStatus('expired');
          setMessage(poll.message ?? 'QR code expired. Get a new code.');
          return;
        } else if (poll.status === 'error') {
          setQrStatus('error');
          setMessage(poll.message ?? 'Sign-in failed. Try again.');
          return;
        } else {
          setQrStatus('waiting');
          setMessage(
            poll.message ?? (target === 'wechat' ? 'Scan with WeChat on your phone' : 'Scan with QQ on your phone')
          );
        }
      }
    } catch (err) {
      if (runId !== runIdRef.current) return;
      setQrStatus('error');
      setMessage(err instanceof Error ? err.message : 'Failed to generate QR code. Try again.');
    }
  }, []);

  useEffect(() => {
    // Defer the first request so a Strict Mode remount does not consume two QR attempts.
    const timer = window.setTimeout(() => void startQr(provider), 0);
    return () => {
      window.clearTimeout(timer);
      runIdRef.current += 1;
    };
  }, [provider, startQr]);

  async function handleCookieSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!cnCookie.trim()) return;
    const run = ++runIdRef.current;
    setQrStatus('expired');
    setMessage('Scanning paused. Refresh the QR code to retry.');
    setCookieBusy(true);
    setCookieError(null);
    try {
      const res = await api.submitCnCookie(cnCookie.trim());
      if (run !== runIdRef.current) return;
      if (res.status === 'success' && res.session_token && res.puuid) {
        onSuccessRef.current(res.session_token, res.puuid);
      } else {
        setCookieError(res.error ?? 'CN authentication failed');
        setCookieBusy(false);
      }
    } catch (err) {
      if (run !== runIdRef.current) return;
      setCookieError(err instanceof Error ? err.message : 'Failed to authenticate CN account');
      setCookieBusy(false);
    }
  }

  return (
    <div className="animate-slide-in space-y-4">
      <div className="grid grid-cols-2 gap-1 rounded border border-border/80 bg-bg-primary/70 p-1">
        {([
          { id: 'qq', label: 'Scan with QQ' },
          { id: 'wechat', label: 'Scan with WeChat' },
        ] as const).map((tab) => {
          const active = provider === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              disabled={cookieBusy}
              onClick={() => setProvider(tab.id)}
              className={`rounded py-2 text-xs font-semibold tracking-wider transition-colors ${
                active
                  ? tab.id === 'wechat'
                    ? 'bg-[#07c160] text-white'
                    : 'bg-accent-red text-white'
                  : 'text-text-secondary hover:text-text-primary'
              }`}
            >
              {tr(tab.label)}
            </button>
          );
        })}
      </div>

      <div className="flex flex-col items-center gap-3 rounded border border-border/70 bg-bg-primary/60 p-5">
        <div className="relative flex h-44 w-44 items-center justify-center rounded-md bg-white p-2 shadow-inner">
          {qrImage ? (
            <img
              src={qrImage}
              alt={provider === 'wechat' ? tr('WeChat QR Code') : tr('QQ QR Code')}
              className="h-full w-full object-contain"
              style={provider === 'qq' ? { imageRendering: 'pixelated' } : undefined}
            />
          ) : (
            <div className="flex flex-col items-center gap-2 text-xs text-slate-500">
              {qrStatus === 'loading' ? (
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-slate-700" />
              ) : (
                <span>{tr('Failed to load')}</span>
              )}
            </div>
          )}

          {(qrStatus === 'expired' || qrStatus === 'error') && (
            <button
              type="button"
              disabled={cookieBusy} onClick={() => void startQr(provider)}
              className="absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-md bg-black/75 text-xs font-semibold text-white backdrop-blur-[1px] transition-opacity hover:bg-black/85"
            >
              <span>{qrStatus === 'expired' ? tr('QR code expired') : tr('Request failed')}</span>
              <span className="rounded bg-accent-red px-2.5 py-1 text-[11px] tracking-wide">
                {tr('Tap to refresh')}
              </span>
            </button>
          )}
        </div>

        <p
          className={`text-center text-xs ${
            qrStatus === 'scanned'
              ? 'font-medium text-accent-teal'
              : qrStatus === 'error' || qrStatus === 'expired'
                ? 'text-accent-red'
                : 'text-text-secondary'
          }`}
        >
          {tr.qr(message)}
          {qrStatus === 'waiting' && remaining > 0 && <span className="ml-2 tabular-nums">{tr('{0}s', remaining)}</span>}
        </p>

        {touch && appLink && (qrStatus === 'waiting' || qrStatus === 'scanned') && (
          <>
            <a href={appLink} className="rounded bg-[#12b7f5] px-4 py-2.5 text-xs font-semibold text-white">
              {tr('Open QQ to sign in')}
            </a>
            <p className="text-center text-[11px] text-text-secondary">{tr('Confirm in QQ, then come back to this page.')}</p>
          </>
        )}

        {qrStatus !== 'loading' && (
          <button
            type="button"
            disabled={cookieBusy} onClick={() => void startQr(provider)}
            className="text-[11px] text-text-secondary/80 underline underline-offset-2 transition-colors hover:text-text-primary"
          >
            {tr('Refresh QR code')}
          </button>
        )}
      </div>

      <details className="rounded border border-border/60 bg-bg-primary/40 px-3 py-2 text-xs text-text-secondary">
        <summary className="cursor-pointer select-none text-[11px] hover:text-text-primary">
          {tr('Sign in manually with a cookie (backup)')}
        </summary>
        <form onSubmit={handleCookieSubmit} className="mt-3 space-y-2">
          <textarea
            autoComplete="off" spellCheck={false}
            value={cnCookie}
            onChange={(e) => setCnCookie(e.target.value)}
            placeholder="userId=...; openid=...; acctype=qc; ct=...; tid=..."
            rows={3}
            className="w-full resize-none rounded border border-border bg-bg-primary px-2.5 py-2 text-xs text-text-primary placeholder-text-secondary/50 outline-none focus:border-accent-red"
          />
          <button
            type="submit"
            disabled={cookieBusy || !cnCookie.trim()}
            className="w-full rounded border border-border bg-bg-secondary py-2 text-[11px] font-semibold uppercase tracking-widest text-text-primary transition-colors hover:border-accent-red disabled:cursor-not-allowed disabled:opacity-50"
          >
            {cookieBusy ? tr('Verifying…') : tr('Sign in with cookie')}
          </button>
          {cookieError && <p className="text-center text-[11px] text-accent-red">{tr(cookieError)}</p>}
        </form>
      </details>

      <button
        type="button"
        onClick={onBack}
        className="mx-auto block text-xs uppercase tracking-widest text-text-secondary transition-colors hover:text-text-primary"
        style={{ fontFamily: "'Oswald', sans-serif" }}
      >
        {tr('Start over')}
      </button>
    </div>
  );
}
