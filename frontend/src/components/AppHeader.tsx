import { useLayoutEffect, useRef } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useLanguage } from '../context/useLanguage';
import * as api from '../api/client';
import type { Wallet } from '../types';
import WalletDisplay from './WalletDisplay';
import LanguageSwitch from './LanguageSwitch';
import ScrollFade from './ScrollFade';
import NavMore from './NavMore';
import AccountSwitcher from './AccountSwitcher';
import { headerText } from './headerText';
import { useRovingArrows } from '../hooks/useRovingArrows';
import { handleValshopClick } from '../utils/easterEgg';

const NAV_ITEMS = [
  { to: '/shop', label: 'store' },
  { to: '/accessories', label: 'accessories' },
  { to: '/inventory', label: 'inventory' },
  { to: '/profile', label: 'profile' },
  { to: '/battlepass', label: 'pass' },
  { to: '/catalog', label: 'catalog' },
  { to: '/bundle', label: 'bundles' },
  { to: '/prices', label: 'prices' },
] as const;

// Pages anyone can open without signing in.
const PUBLIC_PATHS = ['/bundle', '/catalog', '/prices'];

// Signed in, the everyday pages stay as tabs and the rest tuck into a "More" menu so the row never overflows.
const PRIMARY_PATHS = ['/shop', '/inventory', '/profile', '/battlepass'];

// Each page mounts its own header, so remember where the highlight last sat
// and animate from there to the new tab instead of popping in.
let lastIndicator: { left: number; width: number } | null = null;

export default function AppHeader({ wallet }: { wallet?: Wallet | null }) {
  const { state, dispatch } = useAuth();
  const navigate = useNavigate();
  const { language, setLanguage } = useLanguage();
  const t = headerText[language];
  const { pathname } = useLocation();
  const loggedIn = state.sessionValid;
  const cn = state.puuid?.startsWith('cn:');
  const visibleItems = NAV_ITEMS.filter((item) =>
    loggedIn ? !(cn && item.to === '/battlepass') : PUBLIC_PATHS.includes(item.to),
  ).map((item) => ({ ...item, label: t.pages[item.label] }));
  const primary = (path: string) => PRIMARY_PATHS.includes(path) || (cn && path === '/accessories');
  const navItems = loggedIn ? visibleItems.filter((item) => primary(item.to)) : visibleItems;
  const moreItems = loggedIn ? visibleItems.filter((item) => !primary(item.to)) : [];
  const navRef = useRovingArrows<HTMLElement>();
  const indicatorRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const nav = navRef.current;
    const el = indicatorRef.current;
    if (!nav || !el) return;

    const place = () => {
      const active = nav.querySelector<HTMLElement>('[aria-current="page"]');
      if (!active) {
        // This page has no tab (Settings, say): hide the highlight instead of leaving it on the old tab.
        lastIndicator = null;
        el.style.opacity = '0';
        return;
      }
      lastIndicator = { left: active.offsetLeft, width: active.offsetWidth };
      el.style.width = `${lastIndicator.width}px`;
      el.style.transform = `translateX(${lastIndicator.left}px)`;
      el.style.opacity = '1';
    };

    // Defer one frame so the browser paints the old position first and the
    // transition has something to slide from.
    const frame = requestAnimationFrame(place);
    // Tab widths change once the web font loads or the window resizes; measure
    // again so the highlight never sits off its tab.
    void document.fonts?.ready.then(place);
    const observer = new ResizeObserver(place);
    observer.observe(nav);
    nav.querySelectorAll('a').forEach((link) => observer.observe(link));
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [pathname, loggedIn, navRef, language, cn]);

  async function handleLogout() {
    await api.logout().catch(() => {});
    dispatch({ type: 'LOGOUT' });
    navigate('/', { replace: true });
  }

  return (
    <header className="@container/header sticky top-0 z-40 border-b border-border/60 bg-bg-primary/80 backdrop-blur-md">
      {/* Sizes below follow the header's own width (container queries), not the window's:
          narrow headers drop the wallet and put the tabs on their own scrollable row. */}
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2 @max-[460px]/header:gap-x-1 @max-[460px]/header:px-2.5">
        <h1 className="font-display text-lg tracking-wider text-text-primary @max-[460px]/header:text-base @max-[360px]/header:tracking-normal @max-[360px]/header:text-sm">
          <button
            type="button"
            onClick={handleValshopClick}
            className="no-press cursor-pointer select-none border-0 bg-transparent p-0 font-display tracking-wider text-inherit"
          >
            VAL<span className="text-accent-red">SHOP</span>
          </button>
        </h1>
        <ScrollFade className="min-w-0 flex-1 [scrollbar-width:none] @max-[980px]/header:order-last @max-[980px]/header:basis-full [&::-webkit-scrollbar]:hidden">
          <nav ref={navRef} aria-label="Main" className="relative flex w-max items-center gap-1 @max-[640px]/header:min-w-full @max-[640px]/header:gap-0">
            <span
              ref={indicatorRef}
              aria-hidden="true"
              className="absolute inset-y-0 left-0 overflow-hidden rounded-sm border border-accent-red/40 bg-accent-red/15 shadow-[0_0_18px_-6px_rgba(255,70,85,0.7)] transition-[transform,width,opacity] duration-500 ease-[cubic-bezier(0.65,0,0.35,1)]"
              style={{
                width: lastIndicator?.width ?? 0,
                transform: `translateX(${lastIndicator?.left ?? 0}px)`,
                opacity: lastIndicator ? 1 : 0,
              }}
            >
              <span className="absolute inset-y-0 left-0 w-0.5 bg-accent-red" />
            </span>
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `font-display relative z-10 whitespace-nowrap rounded-sm px-2.5 py-1.5 text-xs uppercase tracking-widest transition-colors duration-300 @max-[640px]/header:flex-auto @max-[640px]/header:text-center @max-[640px]/header:px-1 @max-[640px]/header:py-2.5 @max-[640px]/header:tracking-normal @max-[360px]/header:px-0.5 @max-[360px]/header:text-[11px] ${
                    isActive ? 'text-accent-red' : 'text-text-secondary hover:text-text-primary'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
            {moreItems.length > 0 && <NavMore items={moreItems} label={t.more} />}
          </nav>
        </ScrollFade>

        <div className="ml-auto flex items-center gap-2 @max-[460px]/header:gap-1">
          {wallet && (
            <div className="@max-[1160px]/header:hidden">
              <WalletDisplay wallet={wallet} />
            </div>
          )}
          <LanguageSwitch
            label="Game content and email language"
            value={language}
            onChange={setLanguage}
            options={[
              { value: 'en-US', label: 'EN' },
              { value: 'zh-TW', label: '繁中' },
              { value: 'zh-CN', label: '简中' },
            ]}
          />
          {loggedIn && <AccountSwitcher onLogout={handleLogout} />}
          <NavLink
            to="/settings"
            aria-label={t.settings}
            title={t.settings}
            className={({ isActive }) =>
              `grid size-10 shrink-0 place-items-center rounded-full border transition-colors max-sm:border-transparent ${
                isActive
                  ? 'border-accent-red/60 text-accent-red'
                  : 'border-border text-text-secondary hover:border-accent-red hover:text-accent-red'
              }`
            }
          >
            <svg
              className="block size-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
            </svg>
          </NavLink>
          {loggedIn ? (
            <button
              onClick={handleLogout}
              className="hidden sm:block font-display rounded-sm border border-border px-3 py-1.5 text-xs uppercase tracking-widest text-text-secondary transition-all duration-200 hover:border-accent-red hover:text-accent-red active:scale-[0.97] @max-[460px]/header:px-2.5 @max-[460px]/header:py-1.5"
            >
              {t.logout}
            </button>
          ) : (
            <Link
              to="/"
              className="font-display rounded-sm border border-accent-red/60 px-3 py-1.5 text-xs uppercase tracking-widest text-accent-red transition-all duration-200 hover:bg-accent-red/10 active:scale-[0.97] @max-[460px]/header:px-2.5 @max-[460px]/header:py-1.5"
            >
              {t.login}
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}
