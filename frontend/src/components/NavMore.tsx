import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router-dom';

interface NavMoreProps {
  label: string;
  items: { to: string; label: string }[];
}

/** "More" tab holding the secondary pages. The panel is portalled so the scrolling nav row cannot clip it. */
export default function NavMore({ items, label }: NavMoreProps) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const active = items.some((item) => item.to === pathname);

  const closeTimer = useRef<number>(0);

  function show() {
    window.clearTimeout(closeTimer.current);
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) setPos({ left: rect.left, top: rect.bottom + 6 });
    setOpen(true);
  }

  // Mouse: open on hover and close shortly after the pointer leaves both the tab and the menu.
  // Touch and keyboard still use the click toggle.
  function hoverShow(event: React.PointerEvent) {
    if (event.pointerType === 'mouse') show();
  }
  function hoverHide(event: React.PointerEvent) {
    if (event.pointerType !== 'mouse') return;
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), 140);
  }

  const lastPointer = useRef('mouse');

  function toggle() {
    if (open) {
      // A mouse click right after the hover-open should not slam the menu shut again.
      if (lastPointer.current !== 'mouse') setOpen(false);
      return;
    }
    show();
  }

  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    function onScroll(event: Event) {
      if (!panelRef.current?.contains(event.target as Node)) close();
    }
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (!panelRef.current?.contains(target) && !buttonRef.current?.contains(target)) close();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        close();
        buttonRef.current?.focus();
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-current={active ? 'page' : undefined}
        onClick={toggle}
        onPointerDown={(e) => {
          lastPointer.current = e.pointerType;
        }}
        onPointerEnter={hoverShow}
        onPointerLeave={hoverHide}
        className={`font-display relative z-10 inline-flex items-center gap-1 whitespace-nowrap rounded-sm px-2.5 py-1.5 text-xs uppercase tracking-widest transition-colors duration-300 @max-[640px]/header:flex-auto @max-[640px]/header:justify-center @max-[640px]/header:px-1 @max-[640px]/header:py-2.5 @max-[640px]/header:tracking-normal @max-[360px]/header:px-0.5 @max-[360px]/header:text-[11px] ${
          active || open ? 'text-accent-red' : 'text-text-secondary hover:text-text-primary'
        }`}
      >
        {label}
        <svg
          className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`}
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2.5 4.5L6 8l3.5-3.5" />
        </svg>
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            role="menu"
            aria-label={label}
            className="fixed z-50 w-44 overflow-y-auto overscroll-contain rounded-md border border-border bg-bg-card py-1 shadow-xl shadow-black/40"
            style={{ left: `clamp(8px, ${pos.left}px, 100vw - 11rem - 8px)`, top: pos.top, maxHeight: `calc(100dvh - ${pos.top + 8}px)` }}
            onPointerEnter={hoverShow}
            onPointerLeave={hoverHide}
          >
            {items.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                role="menuitem"
                onClick={() => setOpen(false)}
                className={`font-display block px-4 py-3 text-xs uppercase tracking-widest transition-colors hover:bg-bg-secondary hover:text-text-primary ${
                  item.to === pathname ? 'text-accent-red' : 'text-text-secondary'
                }`}
              >
                {item.label}
              </Link>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
