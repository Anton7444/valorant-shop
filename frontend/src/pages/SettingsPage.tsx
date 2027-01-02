import { clearLastError, readLastError } from '../utils/lastError';
import { useText } from '../context/useText';
import Wishlist from '../components/Wishlist';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import * as api from '../api/client';
import AppHeader from '../components/AppHeader';
import GameAccounts from '../components/GameAccounts';
import GoogleSignIn from '../components/GoogleSignIn';
import StorageSection from '../components/StorageSection';
import PriceEditor from '../components/PriceEditor';
import DontClick from '../components/DontClick';
import { applyAccountSettings } from '../utils/accountSettings';
import { setMetalCards, useMetalCards } from '../utils/metalCards';
import { setSkinBackgrounds, useSkinBackgrounds } from '../utils/skinBackgrounds';
import { setBackgroundBrightness, useBackgroundBrightness } from '../utils/backgroundArt';
import { setVideoViaServer, useVideoViaServer } from '../utils/videoRoute';

function Section({ title, children, onTitleClick, note }: { title: string; children: React.ReactNode; onTitleClick?: () => void; note?: string }) {
  return (
    <section className="rounded-md border border-border/70 bg-bg-secondary/90 p-6">
      <h2 onClick={onTitleClick} className="mb-4 flex items-baseline justify-between font-display text-sm uppercase tracking-[0.18em] text-text-primary">
        <span>{title}</span>
        {note && <span className="text-[10px] normal-case tracking-normal text-text-secondary/70">{note}</span>}
      </h2>
      {children}
    </section>
  );
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 py-2">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-1 h-4 w-4 accent-[var(--color-accent-red)]"
      />
      <span>
        <span className="block text-sm text-text-primary">{label}</span>
        <span className="block text-xs leading-relaxed text-text-secondary/80">{hint}</span>
      </span>
    </label>
  );
}

const buttonClass =
  'rounded-sm border border-border px-4 py-2 text-xs font-semibold uppercase tracking-wider text-text-primary transition-colors hover:border-accent-red disabled:opacity-50';

const REPO_URL = 'https://github.com/Anton7444/valorant-shop';

function CommitRow({ label, commit, date, subject }: { label: string; commit: string | null; date?: string | null; subject?: string | null }) {
  const tr = useText();
  const [copied, setCopied] = useState(false);

  async function copy() {
    if (!commit) return;
    try {
      await navigator.clipboard.writeText(commit);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable: the hash is on screen anyway
    }
  }

  return (
    <div className="py-2">
      <div className="text-[11px] uppercase tracking-widest text-text-secondary">{label}</div>
      {commit ? (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <a
            href={`${REPO_URL}/commit/${commit}`}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-sm text-text-primary underline-offset-2 hover:text-accent-red hover:underline"
            title={commit}
          >
            {commit.slice(0, 7)}
          </a>
          <button type="button" onClick={copy} className="text-xs text-text-secondary underline-offset-2 hover:text-text-primary hover:underline">
            {copied ? tr('Copied') : tr('Copy full hash')}
          </button>
          {date && <span className="text-xs text-text-secondary/80">{new Date(date).toLocaleString(tr.locale)}</span>}
        </div>
      ) : (
        <div className="mt-1 text-sm text-text-secondary">{tr('unknown')}</div>
      )}
      {subject && (
        <details className="mt-0.5 text-xs text-text-secondary/80">
          <summary className="cursor-pointer">{tr('Commit message')}</summary>
          <p className="mt-1 break-words">{subject}</p>
        </details>
      )}
    </div>
  );
}

// The site's first commit. A fixed date, so deploys and server restarts never reset the counter.
const SITE_LAUNCHED_AT = Date.parse('2026-09-18T17:30:20+10:00');

/** The last crash on this device, if any, so it can be copied and reported. */
function LastError() {
  const tr = useText();
  const [report, setReport] = useState(readLastError);
  if (!report) return null;
  return (
    <details className="mt-3 text-xs text-text-secondary">
      <summary className="cursor-pointer text-accent-red">{tr('Last error on this device')}</summary>
      <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-bg-card p-3 text-[11px]">{report}</pre>
      <div className="mt-2 flex gap-4 text-accent-teal">
        <button type="button" className="underline" onClick={() => void navigator.clipboard?.writeText(report)}>{tr('Copy error details')}</button>
        <button type="button" className="underline" onClick={() => { clearLastError(); setReport(null); }}>{tr('Clear')}</button>
      </div>
    </details>
  );
}

function SiteUptime() {
  const tr = useText();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - SITE_LAUNCHED_AT) / 1000));
  const part = (value: number, unit: string) => tr.locale === 'en-US' ? `${value} ${unit}${value === 1 ? '' : 's'}` : `${value}${tr(unit)}`;
  return (
    <p className="mt-3 text-xs text-text-secondary/70">
      {tr('This website has been running for')}{' '}
      <span className="tabular-nums text-text-primary">
        {part(Math.floor(seconds / 86400), 'day')}, {part(Math.floor(seconds / 3600) % 24, 'hour')},{' '}
        {part(Math.floor(seconds / 60) % 60, 'minute')}, {part(seconds % 60, 'second')}
      </span>
    </p>
  );
}

function AboutSection({ admin }: { admin: boolean }) {
  const tr = useText();
  const frontendCommit = __APP_COMMIT__ || null;
  const [backend, setBackend] = useState<{ commit: string | null; date: string | null; subject: string | null } | null | 'error'>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getBackendVersion()
      .then((v) => !cancelled && setBackend(v))
      .catch(() => !cancelled && setBackend('error'));
    return () => {
      cancelled = true;
    };
  }, []);

  // Owner only: seven quick taps on the title switch a site-wide flag on or off.
  const taps = useRef<{ n: number; last: number }>({ n: 0, last: 0 });
  const [note, setNote] = useState('');
  function onTitleClick() {
    if (!admin) return;
    const now = Date.now();
    taps.current = { n: now - taps.current.last < 1500 ? taps.current.n + 1 : 1, last: now };
    if (taps.current.n < 7) return;
    taps.current = { n: 0, last: 0 };
    api
      .toggleSiteFlag('swap')
      .then((res) => setNote(res.on ? 'on' : 'off'))
      .catch(() => setNote('failed'))
      .finally(() => window.setTimeout(() => setNote(''), 2500));
  }

  const backendCommit = backend && backend !== 'error' ? backend.commit : null;
  const inSync = frontendCommit && backendCommit ? frontendCommit === backendCommit : null;

  return (
    <Section title={tr('About')} onTitleClick={onTitleClick} note={tr(note)}>
      <CommitRow label={tr('Website')} commit={frontendCommit} date={__APP_COMMIT_DATE__ || null} subject={__APP_COMMIT_SUBJECT__ || null} />
      <div className="text-xs text-text-secondary/70">{tr('Built')} {new Date(__APP_BUILT_AT__).toLocaleString(tr.locale)}</div>
      <div className="my-2 border-t border-border/60" />
      {backend === null ? (
        <div className="py-2 text-sm text-text-secondary">{tr('Checking the server…')}</div>
      ) : backend === 'error' ? (
        <div className="py-2 text-sm text-text-secondary">{tr('The server\'s version could not be read.')}</div>
      ) : (
        <CommitRow label={tr('Server')} commit={backend.commit} date={backend.date} subject={backend.subject} />
      )}
      {inSync !== null && (
        <p className={`mt-1 text-xs ${inSync ? 'text-accent-teal' : 'text-text-secondary'}`}>
          {inSync
            ? tr('The website and the server are on the same commit.')
            : tr('The website and the server are on different commits (one of them has not finished updating yet).')}
        </p>
      )}
      <LastError />
      <SiteUptime />
      <p className="mt-3 text-xs text-text-secondary/70">
        {tr('Source code:')} <a href={REPO_URL} target="_blank" rel="noreferrer" className="underline-offset-2 hover:text-accent-red hover:underline">github.com/Anton7444/valorant-shop</a>
      </p>
    </Section>
  );
}

export default function SettingsPage() {
  const tr = useText();
  const { state, dispatch } = useAuth();
  const navigate = useNavigate();
  const account = state.account;
  const location = useLocation();
  const gameAccounts = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (location.hash === '#game-accounts') gameAccounts.current?.scrollIntoView();
  }, [location, account?.email]);
  const metal = useMetalCards();
  const backgrounds = useSkinBackgrounds();
  const brightness = useBackgroundBrightness();
  const viaServer = useVideoViaServer();

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  function toggle(key: 'metal_cards' | 'video_via_server', on: boolean) {
    if (key === 'metal_cards') setMetalCards(on);
    else setVideoViaServer(on);
    if (account) {
      api
        .saveAccountSettings({ [key]: on })
        .then((info) => dispatch({ type: 'ACCOUNT_UPDATED', account: info }))
        .catch(() => setMessage({ kind: 'error', text: 'Could not save this setting to your account.' }));
    }
  }

  async function handleGoogle(credential: string) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.googleLogin(credential);
      if (res.status === 'success' && res.session_token && res.account) {
        api.storeToken(res.session_token);
        if (res.account.riot.state === 'linked') api.preloadDaily();
        applyAccountSettings(res.account.settings);
        dispatch({ type: 'LOGIN_SUCCESS', puuid: res.account.riot.puuid, account: res.account });
      } else {
        setMessage({ kind: 'error', text: res.error ?? 'Google sign-in failed' });
      }
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Google sign-in failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    await api.logout().catch(() => {});
    dispatch({ type: 'LOGOUT' });
    navigate('/', { replace: true });
  }

  async function handleDelete() {
    setBusy(true);
    try {
      await api.deleteGoogleAccount();
      dispatch({ type: 'LOGOUT' });
      navigate('/', { replace: true });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Could not delete the account' });
      setBusy(false);
    }
  }

  const riotState = account?.riot.state;

  return (
    <div className="min-h-dvh">
      <AppHeader />
      <main className="mx-auto max-w-2xl space-y-6 px-4 py-8">
        <h1 className="font-display text-2xl uppercase tracking-[0.18em] text-text-primary">{tr('Settings')}</h1>

        {message && (
          <p
            role="status"
            className={`rounded-sm border px-3 py-2 text-sm ${
              message.kind === 'ok' ? 'border-accent-teal/40 text-accent-teal' : 'border-accent-red/40 text-accent-red'
            }`}
          >
            {tr(message.text)}
          </p>
        )}

        <Section title={tr('Account')}>
          {account ? (
            <div className="space-y-4">
              <p className="text-sm text-text-secondary">
                {tr('Signed in with Google as')} <span className="text-text-primary">{account.email}</span>{tr('. Your settings and wishlist sync across devices.')}
              </p>
              <div className="flex flex-wrap gap-3">
                <button type="button" onClick={() => void handleSignOut()} className={buttonClass}>
                  {tr('Sign out')}
                </button>
                {confirmDelete ? (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDelete()}
                      className="rounded-sm border border-accent-red bg-accent-red/15 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-accent-red disabled:opacity-50"
                    >
                      {tr('Yes, delete everything')}
                    </button>
                    <button type="button" onClick={() => setConfirmDelete(false)} className={buttonClass}>
                      {tr('Cancel')}
                    </button>
                  </>
                ) : (
                  <button type="button" onClick={() => setConfirmDelete(true)} className={buttonClass}>
                    {tr('Delete account')}
                  </button>
                )}
              </div>
              {confirmDelete && (
                <p className="text-xs leading-relaxed text-text-secondary/80">
                  {tr('This deletes your account, all linked game accounts and stored sign-ins, your saved settings and signs out every device.')}
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-text-secondary">
                {tr('Sign in with Google to sync your settings and wishlist. You can then link several Riot or Tencent accounts.')}
              </p>
              <GoogleSignIn onCredential={(c) => void handleGoogle(c)} busy={busy} />
            </div>
          )}
        </Section>

        {account && (
          <div id="game-accounts" ref={gameAccounts} className="scroll-mt-32">
            <Section title={tr('Linked game accounts')} note={String(account.links.length)}>
              <GameAccounts key={account.email} account={account} />
            </Section>
          </div>
        )}

        <Section title={tr('Wishlist')}>{account ? <Wishlist key={account.email} email={account.email} linked={riotState === "linked" && account.links[0]?.provider === "riot"} /> : <p className="text-sm text-text-secondary">{tr('Sign in with Google to save skins and accessories and manage email alerts.')}</p>}</Section>
        <Section title={tr('Display')}>
          <Toggle
            label={tr('Metal card effect')}
            hint={tr('The shiny metallic look on skin cards.')}
            checked={metal}
            onChange={(on) => toggle('metal_cards', on)}
          />
          <Toggle
            label={tr('Skin background art')}
            hint={tr('Shows the skin\'s wallpaper or its collection\'s art behind the picture on store cards.')}
            checked={backgrounds}
            onChange={setSkinBackgrounds}
          />
          <div className="py-2">
            <label htmlFor="art-brightness" className="flex items-center justify-between text-sm text-text-primary">
              <span>{tr('Background art brightness')}</span>
              <span className="tabular-nums text-text-secondary">{brightness}%</span>
            </label>
            <p className="mb-2 text-xs text-text-secondary">{tr('How bright the map pictures in match history and the wallpapers on store cards are.')}</p>
            <input
              id="art-brightness"
              type="range"
              min={10}
              max={100}
              step={5}
              value={brightness}
              onChange={(e) => setBackgroundBrightness(Number(e.target.value))}
              className="w-full accent-accent-red"
            />
          </div>
          <Toggle
            label={tr('Load videos through the server')}
            hint={tr('Plays skin videos via this site\'s server instead of directly. Turn on if videos do not load on your network.')}
            checked={viaServer}
            onChange={(on) => toggle('video_via_server', on)}
          />
          {!account && (
            <p className="mt-2 text-xs text-text-secondary/70">{tr('These settings are saved in this browser. Sign in with Google to keep them on every device.')}</p>
          )}
        </Section>
        {account?.admin && (
          <Section title={tr('Skin prices')}>
            <PriceEditor />
          </Section>
        )}
        <Section title={tr('Don\'t click')}>
          <DontClick owner={!!account?.admin} />
        </Section>
        <Section title={tr('Storage')}>
          <StorageSection />
        </Section>

        <AboutSection admin={!!account?.admin} />
      </main>
    </div>
  );
}
