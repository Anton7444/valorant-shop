import { useText } from '../context/useText';
import { Link } from 'react-router-dom';
import AppHeader from './AppHeader';

interface CnWorkInProgressProps {
  page?: string;
}

export default function CnWorkInProgress({ page }: CnWorkInProgressProps) {
  const tr = useText();
  return (
    <div className="relative min-h-dvh overflow-hidden">
      <AppHeader />

      {/* Geometric accent lines matching the site theme */}
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        <div className="absolute -left-20 top-1/4 h-px w-80 rotate-[35deg] bg-gradient-to-r from-transparent via-accent-red/20 to-transparent" />
        <div className="absolute -right-10 top-1/3 h-px w-96 -rotate-[25deg] bg-gradient-to-r from-transparent via-accent-red/15 to-transparent" />
        <div className="absolute bottom-1/4 left-1/4 h-px w-64 rotate-[55deg] bg-gradient-to-r from-transparent via-accent-teal/10 to-transparent" />
      </div>

      <main id="main" className="relative mx-auto flex min-h-[calc(100dvh-4rem)] max-w-2xl items-center justify-center px-4 py-16">
        <div className="w-full overflow-hidden rounded-lg border border-border bg-bg-card shadow-[0_24px_60px_-20px_rgba(4,10,18,0.8)]">
          <div className="h-0.5 bg-accent-red" />
          <div className="flex flex-col items-center px-8 py-12 text-center">
            <span className="mb-4 inline-flex items-center gap-2 rounded-sm border border-accent-red/40 bg-accent-red/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-accent-red">
              <span className="h-1.5 w-1.5 rounded-full bg-accent-red" aria-hidden="true" />
              {tr('Valorant (CN)')}
            </span>

            <h1
              className="text-3xl uppercase tracking-[0.18em] text-text-primary sm:text-4xl"
              style={{ fontFamily: "'Oswald', sans-serif", fontWeight: 700 }}
            >
              {tr('Work in')} <span className="text-accent-red">{tr('Progress')}</span>
            </h1>

            <p className="mt-3 max-w-md text-sm leading-relaxed text-text-secondary">
              {tr('{0} is not yet supported for China server (CN) accounts. You can check the store, accessories, showcase and recent matches.', tr(page || 'This page'))}
            </p>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                to="/shop"
                className="inline-flex items-center justify-center rounded bg-accent-red px-6 py-2.5 text-sm font-bold uppercase tracking-widest text-white transition-all hover:brightness-110 hover:shadow-[0_8px_24px_-8px_rgba(255,70,85,0.6)] active:scale-[0.98]"
                style={{ fontFamily: "'Oswald', sans-serif" }}
              >
                {tr('Back to Store')}
              </Link>
              <Link
                to="/inventory"
                className="inline-flex items-center justify-center rounded border border-border bg-bg-secondary px-6 py-2.5 text-sm font-bold uppercase tracking-widest text-text-secondary transition-colors hover:border-accent-red/60 hover:text-text-primary"
                style={{ fontFamily: "'Oswald', sans-serif" }}
              >
                {tr('Inventory')}
              </Link>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
