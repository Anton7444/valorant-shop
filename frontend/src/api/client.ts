import type {
  AdminPriceRow,
  AccountInfo,
  AccountSettings,
  BattlePassResponse,
  AccessoryStoreResponse,
  BundleDetail,
  BundleHistoryResponse,
  BundleResponse,
  CatalogResponse,
  CNPlayer,
  DailyStoreResponse,
  InventoryResponse,
  CnBundle,
  MatchesResponse,
  NightMarketResponse,
  ProfileResponse,
  SessionResponse,
  Wallet,
} from '../types';

const BASE_URL = import.meta.env.VITE_API_URL ?? '';
const TOKEN_KEY = 'session_token';

let activeLink: string | null = null;

export function setActiveLink(id: string | null) {
  if (activeLink && id !== activeLink) initialShop = null;
  activeLink = id;
}

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function storeToken(token: string): void {
  initialShop = null;
  activeLink = null;
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  initialShop = null;
  activeLink = null;
  localStorage.removeItem(TOKEN_KEY);
}

class RequestError extends Error {
  readonly status: number;

  constructor(status: number, detail: string) {
    super(detail);
    this.status = status;
  }
}

export async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (options?.body) headers['Content-Type'] = 'application/json';

  const token = getStoredToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  if (activeLink && /^\/api\/(store\/|profile|account\/seen)/.test(path)) {
    headers['X-Game-Link'] = activeLink;
  }
  const res = await fetch(`${BASE_URL}${path}`, {
    headers,
    ...options,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (res.status === 409 && ['game_changed', 'game_expired', 'riot_expired', 'riot_not_linked'].includes(body.detail)) {
      window.dispatchEvent(new Event('game-sync'));
    }
    throw new RequestError(res.status, body.detail ?? `Request failed: ${res.status}`);
  }
  return res.json();
}

// Auth

export interface LoginResponse {
  status: 'success' | 'error';
  session_token?: string | null;
  puuid?: string | null;
  promo?: boolean;
  region?: string | null;
  nickname?: string | null;
  error?: string | null;
}

export function getAuthUrl(silent = false): Promise<{ auth_url: string }> {
  return request(`/api/auth/url${silent ? '?silent=true' : ''}`);
}

export function getAuthConfig(): Promise<{ google_client_id: string | null }> {
  return request('/api/auth/config');
}

export interface GoogleLoginResponse {
  status: 'success' | 'error';
  session_token?: string;
  account?: AccountInfo;
  error?: string;
}

export function googleLogin(accessToken: string): Promise<GoogleLoginResponse> {
  return request('/api/auth/google', { method: 'POST', body: JSON.stringify({ access_token: accessToken }) });
}

export interface AccountActionResponse {
  status: 'success' | 'error';
  account?: AccountInfo;
  error?: string;
}

function changeLink(path: string, body: object): Promise<AccountActionResponse> {
  initialShop = null;
  return request('/api/account/' + path, { method: 'POST', body: JSON.stringify(body) });
}

export function linkRiot(cookies: string, label: string) {
  return changeLink('riot', { cookies, label });
}

export function linkGame(session_token: string, label: string) {
  return changeLink('links', { session_token, label });
}

export function selectGame(link_id: string) {
  return changeLink('links/select', { link_id });
}

export function unlinkGame(link_id: string) {
  return changeLink('links/unlink', { link_id });
}

export function saveAccountSettings(patch: Partial<AccountSettings>): Promise<AccountInfo> {
  return request('/api/account/settings', { method: 'PUT', body: JSON.stringify(patch) });
}

export function deleteGoogleAccount(): Promise<{ status: string }> {
  return request('/api/account/delete', { method: 'POST' });
}

export function submitToken(url: string): Promise<LoginResponse> {
  return request('/api/auth/token', {
    method: 'POST',
    body: JSON.stringify({ url }),
  });
}

export function submitCnCookie(cookie: string): Promise<LoginResponse> {
  return request('/api/auth/cn', {
    method: 'POST',
    body: JSON.stringify({ cookie }),
  });
}

export type CNQrProvider = 'qq' | 'wechat';

export interface CNQrStartResponse {
  status: 'ok' | 'error';
  qr_id?: string | null;
  provider?: CNQrProvider | null;
  qr_image?: string | null;
  expires_in?: number | null;
  error?: string | null;
}

export interface CNQrPollResponse {
  status: 'waiting' | 'scanned' | 'expired' | 'success' | 'error';
  message?: string | null;
  session_token?: string | null;
  puuid?: string | null;
  region?: string | null;
  nickname?: string | null;
}

export function startCnQr(provider: CNQrProvider): Promise<CNQrStartResponse> {
  return request(`/api/auth/cn/qr/start?provider=${provider}`, { method: 'POST' });
}

export function pollCnQr(qrId: string): Promise<CNQrPollResponse> {
  return request(`/api/auth/cn/qr/poll?qr_id=${encodeURIComponent(qrId)}`);
}

export function logout(): Promise<{ status: string }> {
  return request('/api/auth/logout', { method: 'POST' });
}

/** Sign out one specific saved session (not the active one). */
export async function logoutToken(token: string): Promise<void> {
  await fetch(`${BASE_URL}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
}

/** Tell the server which store / night market this account has already flipped. */
export function putSeen(seen: { store?: string; night?: string }): Promise<unknown> {
  return request('/api/account/seen', { method: 'PUT', body: JSON.stringify(seen) });
}

export function getBackendVersion(): Promise<{ commit: string | null; date: string | null; subject: string | null }> {
  return request('/api/version');
}

export function checkSession(token?: string): Promise<SessionResponse> {
  return request('/api/auth/session', token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
}

// Start both requests before mounting React on the shop entry points. Only
// ProtectedRoute can consume the daily result after the session is restored.
let initialShop: {
  token: string;
  session?: Promise<SessionResponse>;
  daily: Promise<{ data: DailyStoreResponse; received: number }>;
} | null = null;

export function preloadShop(): void {
  if (getStoredToken()) preloadDaily(checkSession());
}

// Fresh sign-ins already have a verified session and can skip a redundant check.
export function preloadDaily(session?: Promise<SessionResponse>): void {
  const token = getStoredToken();
  if (!token) return;
  const daily = request<DailyStoreResponse>('/api/store/daily?preview=true')
    .then((data) => ({ data, received: Date.now() }));
  initialShop = { token, session, daily };
  // Either can reject before React attaches its handlers, or never be consumed.
  void session?.catch(() => {});
  void daily.catch(() => {});
}

export async function restoreSession(): Promise<SessionResponse> {
  const token = getStoredToken();
  const pending = initialShop?.token === token ? initialShop.session : undefined;
  try {
    return await (pending ?? checkSession());
  } catch (error) {
    // Retry a network interruption or unavailable backend once. An explicit
    // invalid session is final, and a different account must never be retried.
    if (!token || !(error instanceof TypeError || (error instanceof RequestError && error.status >= 500))) throw error;
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (getStoredToken() !== token) throw error;
    if (initialShop?.token === token) initialShop = null;
    return checkSession();
  }
}

// Store

export async function getDailyStore(): Promise<DailyStoreResponse> {
  const first = initialShop;
  initialShop = null;
  if (first && first.token === getStoredToken()) {
    const { data, received } = await first.daily;
    if ((data.link_id ?? null) !== activeLink) return request('/api/store/daily?preview=true');
    const age = Math.floor((Date.now() - received) / 1000);
    if (age === 0 || (age > 0 && age < Math.min(30, data.seconds_remaining))) {
      return { ...data, seconds_remaining: data.seconds_remaining - age };
    }
  }
  return request('/api/store/daily?preview=true');
}

export function refreshDailyStore(): Promise<DailyStoreResponse> {
  return request('/api/store/daily');
}

export function getNightMarket(): Promise<NightMarketResponse> {
  return request('/api/store/nightmarket');
}

export function getAccessoryStore(): Promise<AccessoryStoreResponse> {
  return request('/api/store/accessories');
}

export function getPublicBundles(): Promise<BundleResponse> {
  return request('/api/store/bundle/public');
}

export function getAllBundles(): Promise<BundleHistoryResponse> {
  return request('/api/store/bundles/all');
}

export function getBundleDetail(uuid: string): Promise<BundleDetail> {
  return request(`/api/store/bundles/${encodeURIComponent(uuid)}`);
}

/** A resized copy of a valorant-api picture made by the server (the originals are several MB). */
export function thumb(url: string, width = 480): string {
  return url.startsWith('https://media.valorant-api.com/')
    ? `${BASE_URL}/api/media/thumb?u=${encodeURIComponent(url)}&w=${width}`
    : url;
}

export function getBundles(): Promise<BundleResponse> {
  return request('/api/store/bundle');
}

export function getWallet(): Promise<Wallet> {
  return request('/api/store/wallet');
}

export function getCnBundles(game: 'pc' | 'mobile'): Promise<{ bundles: CnBundle[] }> {
  return request(`/api/store/cn-bundles?game=${game}`);
}

export function getInventory(game = 'pc'): Promise<InventoryResponse> {
  return request(`/api/store/inventory?game=${game}`);
}

export function getCatalog(): Promise<CatalogResponse> {
  return request('/api/store/catalog');
}

export function getProfile(game = 'pc'): Promise<ProfileResponse> {
  return request(`/api/profile?game=${game}`);
}

export interface IdentityResponse {
  game_name: string | null;
  tag_line: string | null;
  card_icon: string | null;
}

export function getIdentity(): Promise<IdentityResponse> {
  return request('/api/profile/identity');
}

export function getBattlePass(): Promise<BattlePassResponse> {
  return request('/api/profile/battlepass');
}

export function getScoreboard(battle: string, page: number, game = 'pc'): Promise<CNPlayer[]> {
  return request(`/api/profile/matches/scoreboard?battle=${encodeURIComponent(battle)}&page=${page}&game=${game}`);
}

export function getMatches(start: number, game = 'pc'): Promise<MatchesResponse> {
  return request(`/api/profile/matches?start=${start}&game=${game}`);
}

export function getAdminPrices(params: { kind: 'knife' | 'other'; q: string; only: string; offset: number }): Promise<{ total: number; skins: AdminPriceRow[] }> {
  const qs = new URLSearchParams({ kind: params.kind, q: params.q, only: params.only, offset: String(params.offset) });
  return request(`/api/account/admin/prices?${qs}`);
}

/** Set a manual VP price for a skin (the owner only); null removes it again. */
export function setAdminPrice(uuid: string, price: number | null): Promise<{ status: string }> {
  return request('/api/account/admin/prices', { method: 'PUT', body: JSON.stringify({ uuid, price }) });
}

/** Owner only: flip a site-wide flag; the new state comes back. */
export function toggleSiteFlag(name: string): Promise<{ name: string; on: boolean }> {
  return request(`/api/account/admin/flags/${encodeURIComponent(name)}`, { method: 'POST' });
}
