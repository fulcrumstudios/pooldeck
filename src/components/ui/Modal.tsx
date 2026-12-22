import { useEffect, useRef, type ReactNode } from 'react';
import { X, type LucideIcon } from 'lucide-react';

interface ModalProps {
  title: string;
  icon?: LucideIcon;
  /** Tailwind class for the largest width. */
  width?: string;
  onClose: () => void;
  children: ReactNode;
}

/** A dialog on top of the page. Closes with Esc, and scrolls when it is taller than the screen. */
export function Modal({ title, icon: Icon, width = 'max-w-md', onClose, children }: ModalProps) {
  const panel = useRef<HTMLDivElement>(null);

  // Typing and Tab go to the dialog while it is open, and back to where they were afterwards.
  useEffect(() => {
    const opener = document.activeElement;
    panel.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} className={`surface-card rounded-2xl ${width} w-full max-h-[88vh] overflow-y-auto p-5 space-y-4 text-xs outline-none`}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-bold text-ink">
            {Icon && <Icon className="h-4 w-4 text-blue-500" />} {title}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-ink-muted hover:text-ink cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
