import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useLanguage } from '../context/useLanguage';
import * as api from '../api/client';
import { gameName, gameRegion } from '../utils/gameLinks';
import { listAccounts, removeAccount, type SavedAccount } from '../utils/savedAccounts';
import { headerText } from './headerText';

function Avatar({ picture, initial }: { picture?: string | null; initial: string }) {
  const [failed, setFailed] = useState(false);
  return picture && !failed ? (
    <img src={picture} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)}
      className="size-8 shrink-0 rounded-full object-cover" />
  ) : (
    <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full border border-white/10 bg-bg-card text-sm font-semibold text-text-primary">
      {initial}
    </span>
  );
}

function GameAvatar({ picture, provider }: { picture?: string | null; provider: 'riot' | 'tencent' }) {
  const [failed, setFailed] = useState(false);
  return picture && !failed ? (
    <img src={picture} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)}
      className="size-8 shrink-0 rounded-full object-cover" />
  ) : (
    <span aria-hidden="true" className={`grid size-8 shrink-0 place-items-center rounded-lg font-display ${provider === 'tencent' ? 'bg-sky-400/15 text-sky-300' : 'bg-accent-red/15 text-rose-300'}`}>
      {provider === 'tencent' ? 'T' : 'R'}
    </span>
  );
}

const icons = {
  close: 'M6 6l12 12M18 6L6 18',
  add: 'M12 5v14M5 12h14',
  logout: 'M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M9 12h12m-5-5 5 5-5 5',
  manage: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1.5 1.5M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1.5-1.5',
  check: 'M5 12l4 4L19 6',
  arrow: 'M9 6l6 6-6 6',
  sync: 'M3 11a9 9 0 0 1 15-6l3 3m0-5v5h-5M21 13a9 9 0 0 1-15 6l-3-3m0 5v-5h5',
};

function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg className="size-[1.1em] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={icons[name]} />
    </svg>
  );
}

export default function AccountSwitcher({ onLogout }: { onLogout: () => void }) {
  const { state, dispatch } = useAuth();
  const { language } = useLanguage();
  const t = headerText[language];
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [accounts, setAccounts] = useState<SavedAccount[]>(listAccounts);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const refresh = () => setAccounts(listAccounts());
    window.addEventListener('saved-accounts-changed', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('saved-accounts-changed', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  const current = api.getStoredToken();
  const active = accounts.find((a) => a.token === current);
  const others = accounts.filter((a) => a.token !== current);
  const google = state.account;
  const selected = google?.links.find((game) => game.id === google.active_id);
  const label = google?.name || google?.email || active?.label || t.switch;
  const picture = google?.picture ?? active?.picture;
  const isTencent = state.puuid?.startsWith('cn:');
  const initial = google ? 'G' : isTencent ? 'T' : 'R';

  function show(button: HTMLButtonElement) {
    const panel = dialog.current;
    if (!panel) return;
    const rect = button.getBoundingClientRect();
    panel.style.setProperty('--anchor-right', Math.max(12, window.innerWidth - rect.right) + 'px');
    panel.style.setProperty('--anchor-top', rect.bottom + 8 + 'px');
    setNote('');
    setOpen(true);
    panel.showModal();
    if (list.current) list.current.scrollTop = 0;
  }

  function go(path: string) {
    dialog.current?.close();
    navigate(path);
  }

  async function switchTo(account: SavedAccount) {
    if (busy || account.token === current) return;
    setBusy(true);
    setNote('');
    try {
      const res = await api.checkSession(account.token);
      if (api.getStoredToken() !== current) return;
      if (!res.valid) {
        removeAccount(account.token);
        setNote(t.ended);
        return;
      }
      api.storeToken(account.token);
      window.location.reload();
    } catch {
      setNote(t.retry);
    } finally {
      setBusy(false);
    }
  }

  async function selectGame(id: string) {
    setBusy(true);
    setNote('');
    try {
      const result = await api.selectGame(id);
      if (api.getStoredToken() !== current) return;
      if (!result.account) throw new Error(result.error);
      dialog.current?.close();
      dispatch({ type: 'ACCOUNT_UPDATED', account: result.account });
    } catch {
      setNote(t.retry);
    } finally {
      setBusy(false);
    }
  }

  function forget(account: SavedAccount) {
    if (!window.confirm(`${t.remove} · ${account.label}?`)) return;
    removeAccount(account.token);
    void api.logoutToken(account.token).catch(() => {});
  }

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(e) => show(e.currentTarget)}
        title={selected ? gameName(selected) : t.switch}
        aria-label={`${t.switch}, ${label}`}
        className="inline-flex min-h-10 min-w-10 items-center justify-center gap-2 rounded-full border border-border p-[3px] text-xs text-text-primary hover:border-accent-teal aria-expanded:border-accent-teal"
      >
        <Avatar key={picture} picture={picture} initial={initial} />
        {selected && <span className="hidden max-w-28 truncate pr-2 @min-[1280px]/header:block">{gameName(selected)}</span>}
      </button>
      {createPortal(
        <dialog
          ref={dialog}
          aria-label={t.switch}
          onClose={() => setOpen(false)}
          onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
          className="account-panel border border-white/10 bg-bg-secondary text-text-primary shadow-2xl"
        >
          <div className="flex max-h-[inherit] flex-col">
            <div className="flex items-center gap-3 border-b border-white/10 px-4 py-3">
              <Avatar key={picture} picture={picture} initial={initial} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-semibold">{label}</p>
                <p className="truncate text-xs text-slate-400">
                  {google ? `Google · ${google.name ? google.email : t.signedIn}` : isTencent ? `${t.tencent} · CN` : t.temporary}
                </p>
              </div>
              <button type="button" aria-label={t.close} onClick={() => dialog.current?.close()}
                className="grid size-10 shrink-0 place-items-center rounded-full bg-white/5 text-lg text-slate-300 hover:bg-white/10">
                <Icon name="close" />
              </button>
            </div>

            <div ref={list} className="min-h-0 overflow-y-auto overscroll-contain px-3" aria-busy={busy}>
              {google && (
                <section aria-label={t.games} className="py-2">
                  <div className="flex flex-wrap items-center justify-between gap-1 px-2 py-2">
                    <h2 className="text-sm font-semibold">{t.games}</h2>
                    <span className="flex items-center gap-1 text-xs text-slate-400"><Icon name="sync" />{t.sync}</span>
                  </div>
                  {google.links.map((game) => {
                    const isCurrent = game.id === google.active_id;
                    const expired = game.state === 'expired';
                    return (
                      <button type="button" key={game.id} aria-pressed={isCurrent}
                        disabled={busy || expired || isCurrent} onClick={() => void selectGame(game.id)}
                        className="my-1 flex min-h-14 w-full items-center gap-3 rounded-xl border border-transparent px-3 py-2 text-left enabled:hover:bg-white/5 aria-pressed:border-accent-teal/25 aria-pressed:bg-accent-teal/10">
                        <GameAvatar key={game.picture} picture={game.picture} provider={game.provider} />
                        <span className="min-w-0 flex-1">
                          <span className="block wrap-anywhere text-sm font-semibold" title={gameName(game)}>{gameName(game)}</span>
                          <span className="block truncate text-xs text-slate-400">{game.provider === 'tencent' ? `${t.tencent} · CN` : gameRegion(game)}</span>
                        </span>
                        {expired ? <span className="text-xs text-rose-300">{t.expired}</span> :
                          isCurrent && <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-accent-teal"><Icon name="check" />{t.current}</span>}
                      </button>
                    );
                  })}
                  <button type="button" disabled={busy} onClick={() => go('/settings#game-accounts')}
                    className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-sm text-accent-teal hover:bg-white/5">
                    <Icon name="manage" />{google.links.length ? t.manage : t.link}
                    <span className="ml-auto"><Icon name="arrow" /></span>
                  </button>
                </section>
              )}
              {others.length > 0 && (
                <section className="border-white/10 py-3 not-first:border-t" aria-label={t.others}>
                  <h2 className="px-2 pb-1 text-xs font-medium text-slate-400">{t.others}</h2>
                  {others.map((a) => {
                    const cn = a.key.startsWith('r:cn:');
                    return (
                      <div key={a.key} className="flex items-center">
                        <button type="button" disabled={busy} onClick={() => void switchTo(a)}
                          className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-white/5">
                          <Avatar picture={a.picture} initial={a.kind === 'google' ? 'G' : cn ? 'T' : 'R'} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">{a.label}</span>
                            <span className="block truncate text-xs text-slate-400">
                              {a.kind === 'google' ? a.detail.split(' · ')[0] : cn ? `${t.tencent} · CN` : t.temporary}
                            </span>
                          </span>
                        </button>
                        <button type="button" disabled={busy} onClick={() => forget(a)}
                          aria-label={`${t.remove} ${a.label}`} title={t.remove}
                          className="grid size-11 shrink-0 place-items-center rounded-full text-slate-400 hover:bg-white/5 hover:text-rose-300">
                          <Icon name="close" />
                        </button>
                      </div>
                    );
                  })}
                </section>
              )}
            </div>
            {note && <p role="alert" className="px-5 py-2 text-sm text-rose-300">{note}</p>}
            <div className="flex gap-2 border-t border-white/10 p-3 text-sm font-medium">
              <button type="button" disabled={busy} onClick={() => go('/?add=1')}
                className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-white/[0.07] hover:bg-white/10">
                <Icon name="add" />{t.add}
              </button>
              <button type="button" disabled={busy} onClick={() => { dialog.current?.close(); onLogout(); }}
                className="flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-rose-300 hover:bg-accent-red/10 sm:hidden">
                <Icon name="logout" />{t.logout}
              </button>
            </div>
          </div>
        </dialog>,
        document.body,
      )}
    </>
  );
}
