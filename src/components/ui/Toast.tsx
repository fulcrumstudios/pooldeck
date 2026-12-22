import { useEffect } from 'react';
import { X } from 'lucide-react';

/** Tells the user what happened. With `undo`, the message gets a button that takes it back. */
export type Notify = (message: string, undo?: () => void) => void;

export interface ToastContent {
  message: string;
  undo?: () => void;
}

export function Toast({ toast, onClose }: { toast: ToastContent; onClose: () => void }) {
  useEffect(() => {
    const timer = setTimeout(onClose, toast.undo ? 8000 : 5000);
    return () => clearTimeout(timer);
  }, [toast, onClose]);

  return (
    <div role="status" className="fixed bottom-4 right-4 z-50 surface-card border-strong rounded-xl shadow-lg px-3.5 py-2.5 flex items-center gap-2.5 text-xs max-w-md">
      <span className="text-ink">{toast.message}</span>
      {toast.undo && (
        <button type="button" onClick={() => { toast.undo?.(); onClose(); }} className="font-bold text-blue-500 hover:underline cursor-pointer">
          Undo
        </button>
      )}
      <button type="button" onClick={onClose} aria-label="Dismiss" className="text-ink-muted hover:text-ink cursor-pointer">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
