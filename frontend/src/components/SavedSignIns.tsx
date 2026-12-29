import { useText } from '../context/useText';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import * as api from '../api/client';
import { useAuth } from '../hooks/useAuth';
import { applyAccountSettings } from '../utils/accountSettings';
import { listAccounts, removeAccount, type SavedAccount } from '../utils/savedAccounts';

interface Props {
  busy: boolean;
  setBusy: (busy: boolean) => void;
  riotOnly?: boolean;
}

/** Resume a sign-in this browser already has. Validate before switching accounts. */
export default function SavedSignIns({ busy, setBusy, riotOnly = false }: Props) {
  const tr = useText();
  const { dispatch } = useAuth();
  const navigate = useNavigate();
  const [saved, setSaved] = useState(listAccounts);
  const [error, setError] = useState('');
  const current = api.getStoredToken();

  useEffect(() => {
    const refresh = () => setSaved(listAccounts());
    window.addEventListener('saved-accounts-changed', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('saved-accounts-changed', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  async function resume(entry: SavedAccount) {
    setBusy(true);
    setError('');
    try {
      const session = await api.checkSession(entry.token);
      if (current !== api.getStoredToken()) return;
      if (!session.valid || (!session.puuid && !session.account)) {
        removeAccount(entry.token);
        if (entry.token === current) api.clearToken();
        setError('This sign-in has ended. Choose another account or sign in again.');
        return;
      }
      api.storeToken(entry.token);
      const linked = !session.account || session.account.riot.state === 'linked';
      if (linked) api.preloadDaily();
      if (session.account) applyAccountSettings(session.account.settings);
      dispatch({ type: 'SESSION_RESTORED', puuid: session.puuid ?? null, account: session.account });
      navigate(linked ? '/shop' : '/settings', { replace: true });
    } catch {
      setError('Could not check this sign-in. Try again when reconnected.');
    } finally {
      setBusy(false);
    }
  }

  const choices = saved.filter((a) => !riotOnly || a.kind === 'riot').reverse();
  if (!choices.length && !error) return null;
  return (
    <div className="space-y-2">
      {choices.length > 0 && (
        <div className="max-h-44 space-y-2 overflow-y-auto">
          {choices.map((entry) => (
            <button key={entry.key} type="button" disabled={busy} onClick={() => void resume(entry)}
              className="flex w-full items-center gap-3 rounded border border-border bg-bg-primary px-3 py-2 text-left text-sm transition-colors hover:border-accent-teal disabled:opacity-60">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-text-primary">{tr('Continue as')} {entry.label}</span>
                <span className="block truncate text-xs text-text-secondary">{entry.kind === 'riot' ? tr(entry.detail) : entry.detail}</span>
              </span>
              <span aria-hidden="true" className="text-accent-teal">→</span>
            </button>
          ))}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-accent-red">{tr(error)}</p>}
    </div>
  );
}
