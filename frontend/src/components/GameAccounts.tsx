import { useState } from 'react';
import { Link } from 'react-router-dom';
import * as api from '../api/client';
import { useAuth } from '../hooks/useAuth';
import type { AccountInfo, GameLink } from '../types';
import { gameName, gameRegion } from '../utils/gameLinks';
import CnQrLogin from './CnQrLogin';

const button = 'rounded border border-border px-3 py-2 text-xs font-semibold text-text-primary hover:border-accent-teal disabled:opacity-50';
const field = 'w-full rounded border border-border bg-bg-primary px-3 py-2 text-sm text-text-primary focus:border-accent-teal';
type Mode = GameLink['provider'] | null;

export default function GameAccounts({ account }: { account: AccountInfo }) {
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
      <p>Switching here changes the active game account on every device signed in with Google.</p>
      {account.links.map((game) => {
        const active = game.id === account.active_id;
        const expired = game.state === 'expired';
        return (
          <div key={game.id} className={`rounded-md border bg-bg-primary/60 p-3 ${active ? 'border-accent-teal/50' : 'border-border'}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 basis-36">
                <div className="truncate font-semibold text-text-primary" title={gameName(game)}>{gameName(game)}</div>
                <div className="mt-1 text-xs">{gameRegion(game)}
                  {expired ? <span className="text-accent-red"> · Expired</span> :
                    active && <span className="text-accent-teal"> · Active</span>}
                </div>
                {!expired && game.expires_at && (
                  <p className="mt-1 text-xs">Session ends {new Date(game.expires_at * 1000).toLocaleString()}</p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {expired ? (
                  <button disabled={busy} className={button} onClick={() => { show(game.provider); setLabel(game.label); }}>Reconnect</button>
                ) : active ? (
                  <Link className={button} to="/shop">Open store</Link>
                ) : (
                  <button disabled={busy} className={button} onClick={() => void change(() => api.selectGame(game.id))}>Switch</button>
                )}
                <button disabled={busy} className={button} onClick={() => { show(null); setConfirm(game.id); }}>Unlink</button>
              </div>
            </div>
            {confirm === game.id && (
              <div className="mt-3 space-y-2 border-t border-border pt-3 text-xs">
                <p>Remove {gameName(game)} and its stored login from Google on all devices?</p>
                <div className="flex gap-2">
                  <button className={button + ' text-accent-red'} disabled={busy} onClick={() => void change(() => api.unlinkGame(game.id))}>Confirm unlink</button>
                  <button className={button} disabled={busy} onClick={() => setConfirm('')}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <button disabled={busy} className={button} aria-pressed={mode === 'riot'} onClick={() => show('riot')}>+ Riot</button>
        <button disabled={busy} className={button} aria-pressed={mode === 'tencent'} onClick={() => show('tencent')}>+ Tencent · QQ / 微信</button>
      </div>
      {busy && <p role="status">Updating game accounts…</p>}
      {error && <p role="alert" className="text-accent-red">{error}</p>}
      {mode && (
        <div className="space-y-3 rounded border border-border bg-bg-primary/40 p-3">
          <div className="flex items-center justify-between gap-3">
            <strong className="text-text-primary">{mode === 'tencent' ? '綁定騰訊帳號' : 'Link Riot account with cookies'}</strong>
            <button disabled={busy} onClick={() => show(null)} className="text-xs underline">Cancel</button>
          </div>
          <p className="text-xs leading-relaxed">The login is stored encrypted on this server. Linking selects it on all devices. Signing in again updates the same entry.</p>
          <input className={field} aria-label="Display nickname" maxLength={48} placeholder="Optional nickname (display only)" value={label} onChange={(e) => setLabel(e.target.value)} />
          <p className="text-xs">This nickname is only for your list. It cannot identify or sign in to a player account.</p>
          {mode === 'tencent' && (
            <>
              <p className="text-xs">請使用要綁定的 QQ 或微信掃碼。確認後會在所有裝置切換到這個角色。</p>
              <CnQrLogin onSuccess={(token) => void linkScan(token)} onBack={() => show(null)} />
            </>
          )}
          {mode === 'riot' && (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void change(() => api.linkRiot(cookies.trim(), label)); }}>
              <p className="text-xs">Only verified Riot cookies can link an account. A localhost redirect signs you in temporarily on this device.</p>
              <p className="text-xs">Use your own auth.riotgames.com cookies. They grant access to your account. Only use a server you trust.</p>
              <textarea className={field} value={cookies} onChange={(e) => setCookies(e.target.value)} aria-label="Riot cookies" rows={3} spellCheck={false} autoComplete="off" placeholder="Paste exported Riot cookies" />
              <button className={button} type="submit" disabled={busy || !cookies.trim()}>Link Riot account</button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
