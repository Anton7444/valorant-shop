import { useAuth } from '../hooks/useAuth';
import { getStoredToken, request } from '../api/client';
import { useCallback, useRef } from 'react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { LanguageContext } from './languageContextDef';

export type ShopLanguage = 'en-US' | 'zh-TW' | 'zh-CN';

const STORAGE_KEY = 'valorant-shop-language';
const CATALOGS = ['weapons', 'agents', 'maps', 'weapons/skins', 'bundles', 'buddies', 'sprays', 'playercards', 'playertitles'];
type CatalogEntry = {
  uuid: string;
  displayName?: string;
  titleText?: string;
  levels?: Array<{ uuid: string }>;
  chromas?: Array<{ uuid: string; displayName?: string }>;
};

function getInitialLanguage(): ShopLanguage {
  const stored = localStorage.getItem(STORAGE_KEY);
  return stored === 'zh-TW' || stored === 'zh-CN' ? stored : 'en-US';
}

function indexCatalog(data: CatalogEntry[]) {
  return data.reduce<Record<string, string>>((names, entry) => {
    const name = entry.displayName || entry.titleText;
    if (!name) return names;
    names[entry.uuid.toLowerCase()] = name;
    entry.levels?.forEach((level) => {
      names[level.uuid.toLowerCase()] = name;
    });
    entry.chromas?.forEach((chroma) => {
      if (chroma.displayName) names[`chroma:${chroma.uuid.toLowerCase()}`] = chroma.displayName;
    });
    return names;
  }, {});
}

function indexEnglishNames(data: CatalogEntry[]) {
  return data.reduce<Record<string, string>>((names, entry) => {
    const name = entry.displayName || entry.titleText;
    if (!name) return names;
    names[name.toLowerCase()] = entry.uuid.toLowerCase();
    entry.levels?.forEach((level) => { names[`${name}:${level.uuid}`.toLowerCase()] = entry.uuid.toLowerCase(); });
    return names;
  }, {});
}

const CACHE_PREFIX = 'localized-names:v1:';

// The localized names come from several valorant-api catalogs fetched in the browser. Remember the
// last result per language so the page opens already translated instead of showing English until
// every catalog has downloaded; a fresh copy is fetched in the background and replaces it.
function readCachedNames(language: ShopLanguage): Record<string, string> {
  if (language === 'en-US') return {};
  try {
    // Without a saved copy for this language, show the other Chinese one for the moment rather than English.
    const raw = localStorage.getItem(CACHE_PREFIX + language) ?? localStorage.getItem(CACHE_PREFIX + (language === 'zh-TW' ? 'zh-CN' : 'zh-TW'));
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeCachedNames(language: ShopLanguage, names: Record<string, string>) {
  try {
    localStorage.setItem(CACHE_PREFIX + language, JSON.stringify(names));
  } catch {
    /* storage full or unavailable: the next visit just starts without the cache */
  }
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<ShopLanguage>(getInitialLanguage);
  // The names are tagged with the language they belong to, so a switch never shows the old language's names.
  const [names, setNames] = useState<{ language: ShopLanguage; map: Record<string, string> }>(() => ({
    language: getInitialLanguage(),
    map: readCachedNames(getInitialLanguage()),
  }));

  const { state } = useAuth();
  const token = state.sessionValid ? getStoredToken() : null;
  const version = useRef(0);
  const queue = useRef(Promise.resolve());
  const [failed, setFailed] = useState(false);

  const apply = useCallback((next: ShopLanguage) => {
    // Remember the language on this device even when it is stored on the server, so the next page
    // load starts in it instead of English until the server has answered.
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* storage unavailable */
    }
    // Tell the browser which language the text is in, so it picks the right Chinese glyph forms and font.
    document.documentElement.lang = next === 'en-US' ? 'en' : next;
    setNames({ language: next, map: readCachedNames(next) });
    setLanguageState(next);
  }, []);

  const sync = useCallback((next: ShopLanguage, initialize: boolean) => {
    const seq = ++version.current;
    setFailed(false);
    if (!token) return;
    queue.current = queue.current.then(async () => {
      if (getStoredToken() !== token) return;
      const result = await request<{ language: ShopLanguage }>('/api/account/language', {
        method: 'PUT', body: JSON.stringify({ language: next, initialize }), keepalive: true,
        signal: AbortSignal.timeout(12000),
      });
      if (seq === version.current && getStoredToken() === token) apply(result.language);
    }).catch(() => {
      if (seq === version.current && getStoredToken() === token) setFailed(true);
    });
  }, [apply, token]);

  useEffect(() => {
    const initial = getInitialLanguage();
    apply(initial);
    sync(initial, true);
    return () => { ++version.current; };
  }, [apply, sync]);

  const setLanguage = useCallback((next: ShopLanguage) => {
    if (!token) localStorage.setItem(STORAGE_KEY, next);
    apply(next);
    sync(next, false);
  }, [apply, sync, token]);

  useEffect(() => {
    if (language === 'en-US') return;

    let cancelled = false;
    const collected: Record<string, string> = {};
    // Each catalog is applied as soon as it arrives (weapons and agents are small and come first).
    const jobs = CATALOGS.map(async (catalog) => {
      const [localizedResponse, englishResponse] = await Promise.all([
        fetch(`https://valorant-api.com/v1/${catalog}?language=${language}`),
        fetch(`https://valorant-api.com/v1/${catalog}?language=en-US`),
      ]);
      if (!localizedResponse.ok || !englishResponse.ok) throw new Error('Localized catalog request failed');
      const localized = await localizedResponse.json() as { data: CatalogEntry[] };
      const english = await englishResponse.json() as { data: CatalogEntry[] };
      const catalogNames = indexCatalog(localized.data);
      Object.entries(indexEnglishNames(english.data)).forEach(([englishName, uuid]) => {
        if (catalogNames[uuid]) catalogNames[englishName] = catalogNames[uuid];
      });
      if (cancelled) return;
      Object.assign(collected, catalogNames);
      setNames((cur) => ({ language, map: { ...(cur.language === language ? cur.map : {}), ...catalogNames } }));
    });
    // Save the complete set only when every catalog loaded, so a partial result never replaces a good cache.
    void Promise.all(jobs).then(() => {
      if (!cancelled) writeCachedNames(language, collected);
    }).catch(() => {});

    return () => { cancelled = true; };
  }, [language]);

  const value = useMemo(
    () => ({
      language,
      setLanguage,
      localizedNames: language === 'en-US' || names.language !== language ? {} : names.map,
    }),
    [language, names, setLanguage],
  );
  return <LanguageContext.Provider value={value}>
    {failed && <div role="alert" className="bg-bg-secondary p-2 text-center text-sm text-text-primary">
      {language==='en-US'?'Language sync failed. Select your language again.':language==='zh-TW'?'語言同步失敗，請重新選擇語言。':'语言同步失败，请重新选择语言。'}
    </div>}
    {children}</LanguageContext.Provider>;
}
