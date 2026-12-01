import React from 'react';
import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import {ThemeProvider} from './hooks/useTheme.tsx';
import './index.css';
import {detectNativeRuntime, setServerBaseUrl} from './lib/serverEndpoint.ts';

// Register PWA service worker for browser installs only (skip inside native Capacitor Android & Electron WebViews)
try {
  if (!detectNativeRuntime().isStandaloneNative) {
    registerSW({immediate: true});
  }
} catch {
  // Ignore SW registration errors on restricted WebViews
}

interface ErrorBoundaryState {
  errorMessage: string | null;
}

class AppErrorBoundary extends React.Component<
  {children: React.ReactNode},
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {errorMessage: null};

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      errorMessage: error instanceof Error ? error.message : 'Unexpected display error.',
    };
  }

  render() {
    if (this.state.errorMessage) {
      return (
        <div className="h-full overflow-y-auto overscroll-y-contain bg-canvas text-ink flex items-center justify-center p-6">
          <div className="w-full max-w-md my-auto theme-card bg-surface border border-edge p-6 space-y-4 text-center">
            <h1 className="font-display text-xl font-semibold text-ink">Howl Needs a Quick Reset</h1>
            <p className="text-xs text-muted leading-relaxed break-words">
              {this.state.errorMessage}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  try {
                    setServerBaseUrl('');
                  } catch {
                    // Ignore
                  }
                  window.location.reload();
                }}
                className="min-h-[44px] px-4 theme-control bg-accent text-on-accent text-sm font-medium"
              >
                Reset Server & Reload
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="min-h-[44px] px-4 theme-control border border-edge bg-canvas text-ink text-sm font-medium"
              >
                Reload
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </AppErrorBoundary>,
);
