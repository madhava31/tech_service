import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

/**
 * "Failed to fetch dynamically imported module: <url>" means one page file could not be loaded. If the browser kept a bad copy of
 * that file (for example an error page saved while a new version was going live), a plain reload keeps using it. Fetching the
 * file again with the cache bypassed replaces the saved copy, so the reload that follows loads the right one.
 */
export function chunkUrlFromError(error: Error | null): string | null {
  const m = /dynamically imported module:\s*(\S+)/i.exec(error?.message || '');
  return m ? m[1] : null;
}

async function refreshChunk(url: string) {
  try {
    await fetch(url, { cache: 'reload', credentials: 'same-origin' });
  } catch {
    /* offline or blocked: the reload below will show the error again */
  }
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error in component tree:', error, errorInfo);
    // A page file that failed to load is repaired once on its own (the time check stops a loop if it keeps failing).
    const url = chunkUrlFromError(error);
    const last = Number(sessionStorage.getItem('chunk-repair-at') || 0);
    if (url && Date.now() - last > 30000) {
      sessionStorage.setItem('chunk-repair-at', String(Date.now()));
      void refreshChunk(url).then(() => window.location.reload());
    }
  }

  public handleReset = async () => {
    const url = chunkUrlFromError(this.state.error);
    if (url) await refreshChunk(url);
    this.setState({ hasError: false, error: null });
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      if (this.fallback) {
        return this.fallback;
      }
      return (
        <div className="flex flex-col items-center justify-center min-h-[60vh] p-8 text-center">
          <div className="w-16 h-16 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-500 flex items-center justify-center mb-4">
            <AlertTriangle className="w-8 h-8" />
          </div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-onink mb-2">
            Something went wrong
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mb-6">
            An unexpected error occurred while rendering this section.
            {this.state.error?.message && (
              <span className="block mt-2 font-mono text-xs bg-slate-100 dark:bg-slate-800 p-2 rounded text-rose-600 dark:text-rose-400">
                {this.state.error.message}
              </span>
            )}
          </p>
          <button
            onClick={this.handleReset}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-onaccent bg-accent2 hover:bg-accent2/85 rounded-lg shadow-sm transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
            Reload Page
          </button>
        </div>
      );
    }

    return this.props.children;
  }

  private get fallback() {
    return this.props.fallback;
  }
}

export default ErrorBoundary;
