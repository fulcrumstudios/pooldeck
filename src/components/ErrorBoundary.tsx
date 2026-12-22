import { Component, type ReactNode } from 'react';
import { useDashboardStore } from '../store/useDashboardStore';
import { downloadTextFile, exportDashboardJson } from '../utils/importers';

interface State {
  error: unknown;
}

/** Shows a way out when a part of the page breaks or cannot load, instead of leaving the whole page blank. */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error ?? 'Unknown error' };
  }

  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    return (
      <div role="alert" className="surface-card rounded-2xl p-8 space-y-3 text-center text-xs text-ink-secondary">
        <h2 className="text-sm font-bold text-ink">This part of PoolDeck stopped working</h2>
        <p>Your data is still saved in this browser. Reloading usually fixes it, for example after PoolDeck was updated.</p>
        <p className="font-mono-tabular text-[11px] text-ink-muted">{error instanceof Error ? error.message : String(error)}</p>
        <div className="flex justify-center gap-2">
          <button type="button" onClick={() => window.location.reload()} className="rounded-xl bg-blue-600 px-3 py-1.5 font-bold text-white hover:bg-blue-500 cursor-pointer">
            Reload
          </button>
          <button
            type="button"
            onClick={() => downloadTextFile('pooldeck-backup.json', exportDashboardJson(useDashboardStore.getState()))}
            className="rounded-xl surface-elevated px-3 py-1.5 font-semibold text-ink hover:border-strong cursor-pointer"
          >
            Save My Data
          </button>
        </div>
      </div>
    );
  }
}
