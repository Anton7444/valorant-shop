import {
  createContext,
  useContext,
  useEffect,
  useReducer,
  useState,
  type Dispatch,
  type ReactNode,
} from 'react';
import type { AuthAction, AuthState } from '../types';
import * as api from '../api/client';
import { applyAccountSettings } from '../utils/accountSettings';
import { getSaved, removeAccount, saveAccount } from '../utils/savedAccounts';

const initialState: AuthState = {
  status: 'idle',
  sessionValid: false,
  puuid: null,
  account: null,
  error: null,
};

function authReducer(state: AuthState, action: AuthAction): AuthState {
  switch (action.type) {
    case 'LOGIN_START':
      return { ...state, status: 'loading', error: null };
    case 'LOGIN_SUCCESS':
      return {
        status: 'authenticated',
        sessionValid: true,
        puuid: action.puuid,
        account: action.account ?? null,
        error: null,
      };
    case 'LOGIN_ERROR':
      return { ...state, status: 'error', error: action.error };
    case 'LOGOUT':
      removeAccount(api.getStoredToken());
      api.clearToken();
      return { ...initialState };
    case 'SESSION_RESTORED':
      return {
        status: 'authenticated',
        sessionValid: true,
        puuid: action.puuid,
        account: action.account ?? null,
        error: null,
      };
    case 'ACCOUNT_UPDATED':
      return { ...state, puuid: action.account.riot.puuid, account: action.account };
  }
}

const AuthContext = createContext<{
  restoring: boolean;
  state: AuthState;
  dispatch: Dispatch<AuthAction>;
}>({
  restoring: false,
  state: initialState,
  dispatch: () => undefined,
});

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  return useContext(AuthContext);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [restoring, setRestoring] = useState(() => Boolean(api.getStoredToken()));
  const [state, dispatch] = useReducer(authReducer, initialState);

  useEffect(() => {
    // Only check session if we have a stored token
    const token = api.getStoredToken();
    if (!token) return;

    let active = true;
    api.restoreSession().then((res) => {
      if (!active || api.getStoredToken() !== token) return;
      if (res.valid && res.account) {
        applyAccountSettings(res.account.settings);
        dispatch({ type: 'SESSION_RESTORED', puuid: res.puuid ?? null, account: res.account });
      } else if (res.valid && res.puuid) {
        dispatch({ type: 'SESSION_RESTORED', puuid: res.puuid });
      } else if (!res.valid) {
        removeAccount(token);
        api.clearToken();
      }
    }).catch(() => {
      // A temporary network failure says nothing about the session. Leave
      // the sign-in available for a retry on this device.
      if (active && api.getStoredToken() === token) {
        dispatch({ type: 'LOGIN_ERROR', error: 'Could not check your sign-in. Please retry.' });
      }
    }).finally(() => { if (active) setRestoring(false); });
    return () => { active = false; };
  }, []);

  // Remember every signed-in account so the header can switch between them. Riot logins are named
  // after the player (and show their equipped card) once the profile service has answered.
  useEffect(() => {
    const token = api.getStoredToken();
    if (!state.sessionValid || !token) return;
    const { account, puuid } = state;
    const known = getSaved(token);
    if (account) {
      saveAccount({
        token, kind: 'google', key: `g:${account.email}`, label: account.name || account.email,
        detail: known?.detail?.includes('#') ? known.detail : account.email, picture: account.picture ?? undefined,
      });
    } else if (puuid) {
      const isCn = puuid.startsWith('cn:');
      const fallbackLabel = isCn ? 'Valorant (CN)' : `Riot ${puuid.slice(0, 8)}`;
      saveAccount({
        token, kind: 'riot', key: `r:${puuid}`,
        label: known && known.label !== fallbackLabel && !known.label.startsWith('Riot ') ? known.label : fallbackLabel,
        detail: known?.detail && !known.detail.startsWith('cn:') ? known.detail : (isCn ? 'Valorant (CN)' : puuid.slice(0, 8)),
        picture: known?.picture,
      });
    }
    const named = known && (known.detail.includes('#') || (known.kind === 'riot' && !known.label.startsWith('Riot ') && known.label !== 'Valorant (CN)'));
    if (named || (account && account.riot.state !== 'linked')) return;
    api.getIdentity().then((id) => {
      if (api.getStoredToken() !== token || !id.game_name) return;
      const isCn = Boolean(puuid?.startsWith('cn:'));
      const riotName = `${id.game_name}${id.tag_line ? `#${id.tag_line}` : ''}`;
      if (account) {
        saveAccount({
          token, kind: 'google', key: `g:${account.email}`, label: account.name || account.email,
          detail: `${account.email} · ${riotName}`, picture: account.picture ?? undefined,
        });
      } else if (puuid) {
        saveAccount({
          token, kind: 'riot', key: `r:${puuid}`, label: riotName,
          detail: isCn ? 'Valorant (CN)' : 'Riot login', picture: id.card_icon ?? undefined,
        });
      }
    }).catch(() => {});
  }, [state]);

  // Logging in from another tab (the Riot login helper finishes in a new tab)
  // stores the token here too; pick it up so this tab signs in as well.
  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key !== 'session_token' || !event.newValue) return;
      // Another tab switched to a different account: this tab's data belongs to the old one.
      if (event.oldValue && event.oldValue !== event.newValue) {
        window.location.reload();
        return;
      }
      api.checkSession().then((res) => {
        if (res.valid && (res.puuid || res.account)) {
          dispatch({ type: 'SESSION_RESTORED', puuid: res.puuid ?? null, account: res.account });
        }
      }).catch(() => {});
    }
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return (
    <AuthContext.Provider value={{ state, dispatch, restoring }}>
      {children}
    </AuthContext.Provider>
  );
}
