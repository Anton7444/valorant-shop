import { messages } from './messages.ts';
import type { ShopLanguage } from './LanguageContext';

const QUEUE_LABELS: Record<string, string> = {
  competitive: 'Competitive',
  unrated: 'Unrated',
  spikerush: 'Spike Rush',
  deathmatch: 'Deathmatch',
  ggteam: 'Escalation',
  onefa: 'Replication',
  swiftplay: 'Swiftplay',
  hurm: 'Team Deathmatch',
  premier: 'Premier',
  abilitydraftarena: 'Ability Draft Arena',
  snowball: 'Snowball Fight',
  newmap: 'New Map',
  custom: 'Custom',
  skirmish: 'Skirmish',
  practice: 'Practice',
  range: 'Range',
  shootingrange: 'Range',
  aros: 'All Random One Site',
  arosreplication: 'All Random One Site Replication',
  dodgeball: 'Dodgeball',
  bottraining: 'Bot Training',
  fortcollins: 'Retake',
  skirmishascension: 'Skirmish Ascension',
  standard: 'Standard Mode',
  escalation: 'Escalation',
  replication: 'Replication',
  teamdeathmatch: 'Team Deathmatch',
  snowballfight: 'Snowball Fight',
};

// Tencent supplies localized mode names and status messages instead of Riot queue IDs.
const modeKeys = new Map<string, string>();
for (const [id, key] of Object.entries(QUEUE_LABELS)) {
  modeKeys.set(id, key);
  modeKeys.set(key.toLowerCase(), key);
  for (const name of messages[key]) modeKeys.set(name, key);
}

export function normalizeQueue(queue: string) {
  const value = queue.trim() || 'custom';
  return modeKeys.get(value.toLowerCase()) ?? value;
}

const qrMessages = new Map<string, string>();
for (const key of [
  'QR code expired. Get a new code.', 'Authorization cancelled. Try again.',
  'Confirm on QQ on your phone', 'Confirm on WeChat on your phone',
  'Waiting for QQ scan', 'Waiting for WeChat scan', 'Connection interrupted. Retrying…',
  'Scanned. Confirm sign-in on your phone.', 'Scan with QQ on your phone', 'Scan with WeChat on your phone',
]) qrMessages.set(messages[key][1], key);

// Translate at render time. State, API values, sort keys and filter IDs stay language independent.
function translator(locale: ShopLanguage) {
  const column = locale === 'zh-TW' ? 0 : 1;
  function text(key: string, ...values: (string | number)[]) {
    if (!key) return '';
    const pair = Object.hasOwn(messages, key) ? messages[key] : undefined;
    const template = locale === 'en-US' ? key : pair?.[column] ?? key;
    return values.length ? template.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)])) : template;
  }

  function tier(name: string) {
    if (locale === 'en-US') return name;
    const key = name.replace(/\s*edition$/i, '').trim().toLowerCase();
    const label = key.charAt(0).toUpperCase() + key.slice(1);
    return Object.hasOwn(messages, label) ? text(label) : name;
  }

  function rank(name: string) {
    if (locale === 'en-US') return name;
    return name.replace(/^[a-z]+/i, (word) => text(word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()));
  }

  function mode(queue: string) {
    return text(normalizeQueue(queue));
  }

  function passName(name: string) {
    if (locale === 'en-US') return name;
    const match = /^(Season|Episode) (\w+)\s*\/\/\s*Act (\w+)$/i.exec(name);
    if (!match) return text(name);
    const numerals: Record<string, string> = {
      I: '一', II: '二', III: '三', IV: '四', V: '五', VI: '六', VII: '七', VIII: '八', IX: '九', X: '十',
    };
    const key = match[1].toLowerCase() === 'season' ? 'Season {0} // Act {1}' : 'Episode {0} // Act {1}';
    return text(key, numerals[match[2]] ?? match[2], numerals[match[3]] ?? match[3]);
  }

  const qr = (message: string) => text(qrMessages.get(message) ?? message);
  return Object.assign(text, { locale, tier, rank, mode, passName, qr });
}

export type Translate = ReturnType<typeof translator>;
export const translations = {
  'en-US': translator('en-US'),
  'zh-TW': translator('zh-TW'),
  'zh-CN': translator('zh-CN'),
};
