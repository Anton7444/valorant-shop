import GameAvatar from './GameAvatar';
import { useText } from '../context/useText';
import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import * as api from '../api/client';
import { useAuth } from '../hooks/useAuth';
import type { AccountInfo, GameLink } from '../types';
import { gameName, gameRegion } from '../utils/gameLinks';
import CnQrLogin from './CnQrLogin';

const button = 'rounded border border-border px-3 py-2 text-xs font-semibold text-text-primary hover:border-accent-teal disabled:opacity-50';
const field = 'w-full rounded border border-border bg-bg-primary px-3 py-2 text-sm text-text-primary focus:border-accent-teal';
type Mode = GameLink['provider'] | null;

/** Opens Riot's own sign-in page, where the cookies to paste below come from. The address is fetched
    up front so tapping it is a plain link, which phones never block as a pop-up. */
function RiotLoginLink({ className }: { className: string }) {
  const tr = useText();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    api.getAuthUrl().then((res) => { if (active) setUrl(res.auth_url); }).catch(() => {});
    return () => { active = false; };
  }, []);
  if (!url) return null;
  return (
    <div className="space-y-1">
      <a href={url} target="_blank" rel="noopener noreferrer" className={`${className} inline-block`}>{tr('Open Riot login')}</a>
      <p className="text-xs">{tr('Tick "Stay signed in". A "can\'t connect" page after logging in is normal; then export the cookies.')}</p>
    </div>
  );
}

export default function GameAccounts({ account }: { account: AccountInfo }) {
  const tr = useText();
  const { dispatch } = useAuth();
  const [mode, setMode] = useState<Mode>(null);
  const [confirm, setConfirm] = useState('');
  const [label, setLabel] = useState('');
  const [cookies, setCookies] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = api.getStoredToken();

  function show(next: Mode) {
    setConfirm('');
    setError('');
    setMode(next);
    setLabel('');
    setCookies('');
  }

  async function change(action: () => Promise<api.AccountActionResponse>) {
    if (busy || api.getStoredToken() !== current) return;
    setBusy(true);
    setError('');
    try {
      const result = await action();
      if (api.getStoredToken() !== current) return;
      if (!result.account || result.status !== 'success') throw new Error(result.error || 'Please try again.');
      dispatch({ type: 'ACCOUNT_UPDATED', account: result.account });
      show(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update game accounts.');
    } finally {
      setBusy(false);
    }
  }

  async function linkScan(token: string) {
    setMode(null);
    try {
      await change(() => api.linkGame(token, label));
    } finally {
      // The scan created a temporary game sign-in. Keep only the encrypted Google binding.
      await api.logoutToken(token).catch(() => {});
    }
  }

  return (
    <div className="space-y-3 text-sm text-text-secondary">
      <p>{tr('Switching here changes the active game account on every device signed in with Google.')}</p>
      {account.links.map((game) => {
        const active = game.id === account.active_id;
        const expired = game.state === 'expired';
        return (
          <div key={game.id} className={`rounded-md border bg-bg-primary/60 p-3 ${active ? 'border-accent-teal/50' : 'border-border'}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 basis-36 items-center gap-3">
                <GameAvatar key={game.picture} picture={game.picture} provider={game.provider} className="size-9" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold text-text-primary" title={gameName(game)}>{gameName(game)}</div>
                  <div className="mt-1 text-xs">{tr(gameRegion(game))}
                    {expired ? <span className="text-accent-red"> {tr('· Expired')}</span> :
                      active && <span className="text-accent-teal"> {tr('· Active')}</span>}
                  </div>
                  {!expired && game.expires_at && (
                    <p className="mt-1 text-xs">{tr('Session ends')} {new Date(game.expires_at * 1000).toLocaleString(tr.locale)}</p>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {expired ? (
                  <button disabled={busy} className={button} onClick={() => { show(game.provider); setLabel(game.label); }}>{tr('Reconnect')}</button>
                ) : active ? (
                  <Link className={button} to="/shop">{tr('Open store')}</Link>
                ) : (
                  <button disabled={busy} className={button} onClick={() => void change(() => api.selectGame(game.id))}>{tr('Switch')}</button>
                )}
                <button disabled={busy} className={button} onClick={() => { show(null); setConfirm(game.id); }}>{tr('Unlink')}</button>
              </div>
            </div>
            {confirm === game.id && (
              <div className="mt-3 space-y-2 border-t border-border pt-3 text-xs">
                <p>{tr('Unlink {0} and remove its saved sign-in from your Google account on all devices?', gameName(game))}</p>
                <div className="flex gap-2">
                  <button className={button + ' text-accent-red'} disabled={busy} onClick={() => void change(() => api.unlinkGame(game.id))}>{tr('Confirm unlink')}</button>
                  <button className={button} disabled={busy} onClick={() => setConfirm('')}>{tr('Cancel')}</button>
                </div>
              </div>
            )}
          </div>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <button disabled={busy} className={button} aria-pressed={mode === 'riot'} onClick={() => show('riot')}>+ Riot</button>
        <button disabled={busy} className={button} aria-pressed={mode === 'tencent'} onClick={() => show('tencent')}>{tr('+ Tencent · QQ / WeChat')}</button>
      </div>
      {busy && <p role="status">{tr('Updating game accounts…')}</p>}
      {error && <p role="alert" className="text-accent-red">{tr(error)}</p>}
      {mode && (
        <div className="space-y-3 rounded border border-border bg-bg-primary/40 p-3">
          <div className="flex items-center justify-between gap-3">
            <strong className="text-text-primary">{mode === 'tencent' ? tr('Link Tencent account') : tr('Link Riot account with cookies')}</strong>
            <button disabled={busy} onClick={() => show(null)} className="text-xs underline">{tr('Cancel')}</button>
          </div>
          <p className="text-xs leading-relaxed">{tr('The login is stored encrypted on this server. Linking selects it on all devices. Signing in again updates the same entry.')}</p>
          <input className={field} aria-label={tr('Display nickname')} maxLength={48} placeholder={tr('Optional nickname (display only)')} value={label} onChange={(e) => setLabel(e.target.value)} />
          <p className="text-xs">{tr('This nickname is only for your list. It cannot identify or sign in to a player account.')}</p>
          {mode === 'tencent' && (
            <>
              <p className="text-xs">{tr('Scan with the QQ or WeChat account you want to link. Confirm to switch on all devices.')}</p>
              <CnQrLogin onSuccess={(token) => void linkScan(token)} onBack={() => show(null)} />
            </>
          )}
          {mode === 'riot' && <RiotLoginLink className={button} />}
          {mode === 'riot' && (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void change(() => api.linkRiot(cookies.trim(), label)); }}>
              <p className="text-xs">{tr('Only verified Riot cookies can link an account. A localhost redirect signs you in temporarily on this device.')}</p>
              <p className="text-xs">{tr('Use your own auth.riotgames.com cookies. They grant access to your account. Only use a server you trust.')}</p>
              <textarea className={field} value={cookies} onChange={(e) => setCookies(e.target.value)} aria-label={tr('Riot cookies')} rows={3} spellCheck={false} autoComplete="off" placeholder={tr('Paste exported Riot cookies')} />
              <button className={button} type="submit" disabled={busy || !cookies.trim()}>{tr('Link Riot account')}</button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
