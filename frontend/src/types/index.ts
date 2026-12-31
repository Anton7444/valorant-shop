// Auth types (matching backend models)

export interface AccountSettings {
  video_via_server: boolean;
  metal_cards: boolean;
}

export interface GameLink {
  id: string;
  label: string;
  region: string;
  picture?: string | null;
  provider: 'riot' | 'tencent';
  /** Tencent only: how this account signed in. */
  channel?: 'qq' | 'wechat' | null;
  state: 'linked' | 'expired';
  expires_at: number | null;
}

/** The legacy riot field describes the selected game account on either platform. */
export interface AccountInfo {
  email: string;
  name: string;
  picture?: string | null;
  active_id: string | null;
  links: GameLink[];
  riot: { state: 'none' | 'linked' | 'expired'; puuid: string | null };
  settings: AccountSettings;
  seen?: { store?: string; night?: string };
  /** True for the site owner's account, which may edit skin prices in Settings. */
  admin?: boolean;
}

export interface SessionResponse {
  valid: boolean;
  puuid?: string | null;
  region?: string | null;
  nickname?: string | null;
  account?: AccountInfo;
}

// Store types

export interface SkinLevel {
  uuid: string;
  level_number: number;
  display_icon: string;
  video_url: string | null;
}

export interface SkinChroma {
  uuid: string;
  name: string;
  display_icon: string;
  swatch: string;
  video_url: string | null;
}

export interface SkinOffer {
  alt_icons?: string[];
  chromas?: SkinChroma[];
  uuid: string;
  name: string;
  display_icon: string;
  content_tier_uuid: string;
  content_tier_name: string;
  content_tier_color: string;
  cost: number;
  levels: SkinLevel[];
  owned?: boolean;
  background?: string;
}

export interface NightMarketOffer extends SkinOffer {
  discounted_cost: number;
  discount_percent: number;
}

export interface NightMarketResponse {
  offers: NightMarketOffer[];
  seconds_remaining: number;
}

export interface OwnedSkin {
  alt_icons?: string[];
  chromas?: SkinChroma[];
  uuid: string;
  name: string;
  display_icon: string;
  content_tier_uuid: string;
  content_tier_name: string;
  content_tier_color: string;
  levels: SkinLevel[];
  weapon?: string;
}

export interface CatalogSkin extends OwnedSkin {
  weapon: string;
  price?: number | null;
  price_estimated?: boolean;
}

export interface CatalogResponse {
  skins: CatalogSkin[];
  weapons: string[];
}

/** Tencent mobile: a currency balance, named as Tencent names it. */
export interface Fund {
  title: string;
  value: number;
}

export interface CollectionItem {
  name: string;
  icon: string;
}

/** Tencent mobile: the cards, sprays, charms, totems or titles a player owns. */
export interface Collection {
  key: 'card' | 'spray' | 'charm' | 'totem' | 'title';
  items: CollectionItem[];
}

export interface CnBundle {
  id: string;
  name: string;
  image: string;
  price: number | null;
  tag: string;
  owned: boolean;
  items: CollectionItem[];
}

export interface InventoryResponse {
  collections?: Collection[];
  skins: OwnedSkin[];
  weapons?: string[];
  value_vp?: number | null;
  rp_used?: number | null;
  estimated_count?: number;
  unpriced_count?: number;
}

export interface BundleItem {
  alt_icons?: string[];
  chromas?: SkinChroma[];
  uuid: string;
  name: string;
  display_icon: string;
  animation?: string;
  base_price: number;
  discounted_price: number;
  discount_percent: number;
  levels?: SkinLevel[];
}

export interface Bundle {
  uuid: string;
  name: string;
  display_icon: string | null;
  items: BundleItem[];
  total_base_price: number;
  total_discounted_price: number;
  duration_remaining_secs: number;
}

export interface AgentInfo {
  uuid: string;
  name: string;
  icon: string;
  owned: boolean | null;
  role: string;
  role_icon?: string;
}

export interface PlayerRow {
  puuid: string;
  game_name: string | null;
  tag_line: string | null;
  team_id: string;
  agent_uuid: string | null;
  agent_name: string;
  agent_icon: string;
  level: number | null;
  rank: string;
  score: number;
  acs: number;
  kills: number;
  deaths: number;
  assists: number;
  plus_minus: number;
  kd: number;
  dda: number;
  adr: number;
  hs_pct: number;
  first_kills: number;
  first_deaths: number;
  is_me: boolean;
}

export interface TeamSummary {
  team_id: string;
  won: boolean | null;
  rounds_won: number | null;
}

export interface CNPlayer {
  name: string;
  team: string;
  agent: string;
  rank: string;
  is_me: boolean;
  kills: number | null;
  deaths: number | null;
  assists: number | null;
  acs: number | null;
  hs_pct: number | null;
  head_hits: number | null;
  body_hits: number | null;
  leg_hits: number | null;
  first_kills: number | null;
  plants: number | null;
  defuses: number | null;
  adr?: number | null;
}

export interface MatchSummary {
  cn_page?: number | null;
  /** Tencent mobile matches only. */
  cn_game?: 'mobile' | null;
  rank_icon?: string | null;
  acs?: number | null;
  match_id: string;
  map_uuid: string | null;
  rr_change?: number | null;
  rank_after?: string | null;
  rr_after?: number | null;
  map_name: string;
  queue: string;
  head_hits?: number;
  body_hits?: number;
  leg_hits?: number;
  weapon_kills?: Record<string, number>;
  started_at: number;
  length_secs: number;
  agent_uuid: string | null;
  agent_name: string;
  agent_icon: string;
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  won: boolean | null;
  rounds_won: number | null;
  rounds_lost: number | null;
  teams: TeamSummary[];
  players: PlayerRow[];
}

export interface MatchesResponse {
  matches: MatchSummary[];
  has_more: boolean;
}

export interface ProfileResponse {
  funds?: Fund[];
  rank?: string | null;
  puuid: string;
  game_name: string | null;
  tag_line: string | null;
  level: number | null;
  wallet: Wallet | null;
  agents: AgentInfo[];
  matches: MatchSummary[];
  has_more_matches: boolean;
  unavailable: string[];
}

export interface Wallet {
  valorant_points: number;
  radianite_points: number;
  kingdom_credits?: number;
}

export interface DailyStoreResponse {
  link_id?: string | null;
  preview?: boolean;
  offers: SkinOffer[];
  seconds_remaining: number;
}

export interface BundleResponse {
  bundles: Bundle[];
}

// Auth state

export interface AuthState {
  status: 'idle' | 'loading' | 'authenticated' | 'error';
  sessionValid: boolean;
  puuid: string | null;
  account: AccountInfo | null;
  error: string | null;
}

export type AuthAction =
  | { type: 'LOGIN_START' }
  | { type: 'LOGIN_SUCCESS'; puuid: string | null; account?: AccountInfo }
  | { type: 'LOGIN_ERROR'; error: string }
  | { type: 'LOGOUT' }
  | { type: 'SESSION_RESTORED'; puuid: string | null; account?: AccountInfo }
  | { type: 'ACCOUNT_UPDATED'; account: AccountInfo };

export interface AccessoryOffer {
  uuid: string;
  item_type: 'spray' | 'buddy' | 'card' | 'title' | 'other';
  name: string;
  display_icon: string;
  animation?: string;
  cost: number;
}

export interface AccessoryStoreResponse {
  offers: AccessoryOffer[];
  seconds_remaining: number;
}

export interface PassReward {
  uuid: string;
  kind: 'skin' | 'buddy' | 'spray' | 'card' | 'title' | 'currency' | 'agent' | 'other';
  name: string;
  icon: string;
  amount: number;
}

export interface PassLevel {
  level: number;
  chapter: number;
  epilogue: boolean;
  xp: number;
  cumulative_xp: number;
  reached: boolean;
  reward: PassReward | null;
}

export interface FreeReward {
  chapter: number;
  level_required: number;
  reached: boolean;
  reward: PassReward;
}

export interface BattlePassResponse {
  name: string;
  icon: string;
  level: number;
  max_level: number;
  total_xp: number;
  xp_into_level: number;
  xp_for_next: number;
  xp_remaining: number;
  ends_at: string | null;
  premium_owned: boolean | null;
  levels: PassLevel[];
  free_rewards: FreeReward[];
  xp_by_mode?: Record<string, { average: number; games: number }>;
}

export interface BundleHistoryItem {
  uuid: string;
  name: string;
  display_icon: string;
  weapon: string;
}

export interface BundleAccessory {
  uuid: string;
  name: string;
  kind: 'spray' | 'buddy' | 'card' | 'title';
  display_icon: string;
  animation: string;
}

export interface BundleHistoryEntry {
  uuid: string;
  name: string;
  sub_text: string;
  image: string;
  capsule?: boolean;
  items: BundleHistoryItem[];
  accessories?: BundleAccessory[];
}

export interface BundleDetail {
  uuid: string;
  name: string;
  sub_text: string;
  description: string;
  image: string;
  promo: string;
  skins: CatalogSkin[];
  accessories?: BundleAccessory[];
  total_price?: number | null;
  all_priced?: boolean;
  total_estimated?: boolean;
}

export interface BundleHistoryResponse {
  bundles: BundleHistoryEntry[];
}

export type PriceSource = 'manual' | 'store' | 'wiki' | 'edition' | 'estimate' | 'none';

export interface AdminPriceRow {
  uuid: string;
  name: string;
  weapon: string;
  icon: string;
  tier: string;
  price: number | null;
  source: PriceSource;
  manual: number | null;
}
