import React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { isChunkLoadError } from "@/lib/lazyWithRetry";
import { reportBoundaryError } from "@/lib/errorReporting";

/**
 * Keeps one page's crash from taking the whole app (and the sidebar) down with it. The layouts wrap their page area in
 * this, so people can still switch app / page from the sidebar. It resets itself when `resetKey` (the route) changes.
 *
 * `fullScreen` is for the outermost level of the app (above the router and every provider), where there is no sidebar
 * to fall back on: the panel covers the screen and the only way forward is to reload.
 */
export default class PageErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("Page crashed:", error, info?.componentStack);
    reportBoundaryError(error, info?.componentStack);
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  handleRetry = () => {
    // A page whose code failed to download stays failed inside React.lazy, so retrying in place would throw again.
    if (isChunkLoadError(this.state.error)) { window.location.reload(); return; }
    this.setState({ error: null });
  };

  render() {
    if (!this.state.error) return this.props.children;
    const { fullScreen } = this.props;
    const downloadFailed = isChunkLoadError(this.state.error);
    return (
      <div
        className={fullScreen ? "fixed inset-0 flex items-center justify-center bg-surface-3 p-6" : "flex h-full min-h-[50vh] items-center justify-center p-6"}
        role="alert"
      >
        <div className="max-w-md rounded-2xl border border-line bg-surface-1 p-6 text-center shadow-sm">
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-amber-500/10">
            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-amber-400" />
          </div>
          <h2 className="text-sm font-bold text-ink">This page ran into a problem</h2>
          <p className="mt-1 text-xs text-ink-3">
            {fullScreen
              ? "Something went wrong while loading the app. Reloading usually fixes it."
              : downloadFailed
                ? "This page could not be downloaded - usually because the app was updated or the connection dropped. Reloading will fix it."
                : "The rest of the app still works - use the menu on the left to go somewhere else, or try this page again."}
          </p>
          <div className="mt-4 flex items-center justify-center gap-2">
            {fullScreen ? (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" /> Reload
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={this.handleRetry}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                >
                  <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" /> Try again
                </button>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="cursor-pointer rounded-lg border border-line px-3.5 py-1.5 text-xs font-semibold text-ink-2 hover:bg-surface-2"
                >
                  Reload
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }
}
