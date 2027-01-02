import { LanguageContext } from '../context/languageContextDef';
import { translations } from '../context/translate';
import { saveLastError } from '../utils/lastError';
import { Component, type ErrorInfo, type ReactNode } from 'react';

/** A page that was open while the site was updated asks for files that no longer exist. */
const STALE_BUILD = /dynamically imported module|Importing a module script failed|ChunkLoadError|Unable to preload|MIME type/i;
const RELOADED_AT = 'reloaded-for-update';

/** A reload picks up the new version, but must never happen in a loop. */
function mayReload(): boolean {
  try {
    return Date.now() - Number(sessionStorage.getItem(RELOADED_AT) ?? 0) >= 30_000;
  } catch {
    return false;
  }
}

/** What to send when reporting a problem. The path only: a login address can carry tokens. */
function report(error: Error): string {
  return [
    `${error.name}: ${error.message}`,
    `page: ${window.location.pathname}`,
    `version: ${__APP_COMMIT__ || 'unknown'}`,
    `browser: ${navigator.userAgent}`,
    (error.stack ?? '').split('\n').slice(0, 8).join('\n'),
  ].join('\n');
}

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  /** A reload is on its way: say so instead of flashing the error screen for a split second. */
  reloading?: boolean;
}

export default class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, reloading: STALE_BUILD.test(error.message) && mayReload() };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('ErrorBoundary caught:', error, info.componentStack);
    saveLastError(report(error));
    if (this.state.reloading) {
      try {
        sessionStorage.setItem(RELOADED_AT, String(Date.now()));
      } catch {
        return;
      }
      window.location.reload();
    }
  }

  static contextType = LanguageContext;
  declare context: React.ContextType<typeof LanguageContext>;

  render() {
    const tr = translations[this.context?.language ?? 'en-US'];
    if (this.state.reloading) {
      return (
        <div className="flex min-h-svh items-center justify-center bg-bg-primary px-4">
          <p role="status" className="text-sm text-text-secondary">{tr('The site was updated. Reloading…')}</p>
        </div>
      );
    }
    if (this.state.hasError) {
      return (
        <div className="flex min-h-svh items-center justify-center bg-bg-primary px-4">
          <div className="max-w-md text-center">
            <h1
              className="mb-2 text-3xl tracking-wider text-accent-red"
              style={{ fontFamily: "'Oswald', sans-serif", fontWeight: 700 }}
            >
              {tr('SOMETHING WENT WRONG')}
            </h1>
            <p className="mb-4 text-sm text-text-secondary">
              {tr('An unexpected error occurred.')}
            </p>
            {this.state.error && (
              <div className="mb-6 text-left">
                <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-bg-card p-3 text-[11px] text-text-secondary">
                  {report(this.state.error)}
                </pre>
                <div className="mt-2 flex justify-center gap-4 text-xs text-accent-teal">
                  <button type="button" className="underline" onClick={() => void navigator.clipboard?.writeText(report(this.state.error!))}>
                    {tr('Copy error details')}
                  </button>
                  <button type="button" className="underline" onClick={() => window.location.reload()}>
                    {tr('Reload page')}
                  </button>
                </div>
              </div>
            )}
            <button
              onClick={() => {
                this.setState({ hasError: false, error: null });
                window.location.href = '/';
              }}
              className="rounded bg-accent-red px-6 py-2.5 text-sm font-bold uppercase tracking-widest text-white transition-all hover:brightness-110"
              style={{ fontFamily: "'Oswald', sans-serif" }}
            >
              {tr('BACK TO LOGIN')}
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
