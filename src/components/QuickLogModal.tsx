import { useState } from 'react';
import { X } from 'lucide-react';
import type { PoolState } from '../types/dashboard';

interface Props {
  open: boolean;
  pools: PoolState[];
  onLog: (poolId: string, delta: number, label: string) => void;
  onClose: () => void;
}

export function QuickLogModal({ open, pools, onLog, onClose }: Props) {
  const loggable = pools.filter((p) => p.visible && p.metering !== 'entitlement');
  const [poolId, setPoolId] = useState(loggable[0]?.id ?? 'antigravity');
  const [delta, setDelta] = useState('10');
  const [label, setLabel] = useState('');

  if (!open) return null;
  const active = loggable.find((p) => p.id === poolId) ?? loggable[0];

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="surface-card rounded-2xl max-w-md w-full p-5 space-y-3.5 text-xs">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-ink">Quick Log Usage</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="text-ink-muted hover:text-ink cursor-pointer"><X className="h-4 w-4" /></button>
        </div>

        <select value={active?.id ?? ''} onChange={(e) => setPoolId(e.target.value)} className="w-full rounded-xl border border-hairline surface-elevated px-3 py-2 font-semibold text-ink">
          {loggable.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.unit})</option>)}
        </select>

        <div className="grid grid-cols-2 gap-2">
          <input type="number" step="any" value={delta} onChange={(e) => setDelta(e.target.value)} placeholder={`Amount (${active?.unit ?? ''})`} className="rounded-xl border border-hairline surface-elevated px-3 py-2 font-mono-tabular text-ink" />
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Optional note..." className="rounded-xl border border-hairline surface-elevated px-3 py-2 text-ink" />
        </div>

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-xl surface-elevated px-3 py-1.5 font-semibold text-ink-secondary cursor-pointer">Cancel</button>
          <button type="button" onClick={() => { if (!active) return; onLog(active.id, Number(delta) || 0, label.trim() || `Logged ${delta} ${active.unit}`); onClose(); }} className="rounded-xl bg-blue-600 px-4 py-1.5 font-bold text-white hover:bg-blue-500 cursor-pointer">
            Save Log
          </button>
        </div>
      </div>
    </div>
  );
}
