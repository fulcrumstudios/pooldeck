import { useState } from 'react';
import { useDashboardFields, useDashboardStore } from '../store/useDashboardStore';
import { Modal } from './ui/Modal';
import type { Notify } from './ui/Toast';

export function QuickLogModal({ onNotify, onClose }: { onNotify: Notify; onClose: () => void }) {
  const { pools, poolOrder } = useDashboardFields('pools', 'poolOrder');
  const loggable = poolOrder.map((id) => pools[id]).filter((p) => p?.visible && p.metering !== 'entitlement');
  const [poolId, setPoolId] = useState(loggable[0]?.id);
  const [amount, setAmount] = useState('10');
  const [note, setNote] = useState('');
  const pool = loggable.find((p) => p.id === poolId) ?? loggable[0];
  const canSave = pool !== undefined && Number.isFinite(Number(amount)) && Number(amount) !== 0;

  const save = () => {
    const label = note.trim() || `Logged ${amount} ${pool.unit}`;
    const undo = useDashboardStore.getState().logQuickAction(pool.id, Number(amount), label);
    onNotify(undo ? `Logged: ${label}` : `${pool.shortName} cannot log ${amount} ${pool.unit}.`, undo);
    onClose();
  };

  return (
    <Modal title="Quick Log Usage" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (canSave) save(); }} className="space-y-3.5">
        <select value={pool?.id ?? ''} onChange={(e) => setPoolId(e.target.value)} aria-label="Pool" className="w-full rounded-xl border border-hairline surface-elevated px-3 py-2 font-semibold text-ink">
          {loggable.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.unit})</option>)}
        </select>

        <div className="grid grid-cols-2 gap-2">
          <input type="number" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount used" placeholder={`Amount (${pool?.unit ?? ''})`} className="rounded-xl border border-hairline surface-elevated px-3 py-2 font-mono-tabular text-ink" />
          <input value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" placeholder="Optional note..." className="rounded-xl border border-hairline surface-elevated px-3 py-2 text-ink" />
        </div>

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-xl surface-elevated px-3 py-1.5 font-semibold text-ink-secondary hover:text-ink cursor-pointer">Cancel</button>
          <button type="submit" disabled={!canSave} className="rounded-xl bg-blue-600 px-4 py-1.5 font-bold text-white hover:bg-blue-500 disabled:opacity-50 cursor-pointer">Save Log</button>
        </div>
      </form>
    </Modal>
  );
}
