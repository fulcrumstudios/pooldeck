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

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  'iframe',
  'audio[controls]',
  'video[controls]',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const SKIP_INERT_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'LINK', 'META']);

interface InertLock {
  count: number;
  hadAttr: boolean;
  prevInert: boolean;
}

const modalStack: HTMLElement[] = [];
const inertLocks = new WeakMap<HTMLElement, InertLock>();

function setElementInert(el: HTMLElement, value: boolean): void {
  if (value) el.setAttribute('inert', '');
  else el.removeAttribute('inert');
  try {
    (el as HTMLElement & { inert?: boolean }).inert = value;
  } catch {
    /* JSDOM / older DOM implementations may not expose a writable inert property */
  }
}

function acquireInert(el: HTMLElement): void {
  const existing = inertLocks.get(el);
  if (existing) {
    existing.count += 1;
    return;
  }
  const prevInert = Boolean((el as HTMLElement & { inert?: boolean }).inert);
  inertLocks.set(el, { count: 1, hadAttr: el.hasAttribute('inert'), prevInert });
  setElementInert(el, true);
}

function releaseInert(el: HTMLElement): void {
  const entry = inertLocks.get(el);
  if (!entry) return;
  entry.count -= 1;
  if (entry.count > 0) return;
  inertLocks.delete(el);
  if (entry.hadAttr) el.setAttribute('inert', '');
  else el.removeAttribute('inert');
  try {
    (el as HTMLElement & { inert?: boolean }).inert = entry.prevInert;
  } catch {
    /* ignore */
  }
}

function collectOutsideSiblings(boundary: HTMLElement): HTMLElement[] {
  const siblings: HTMLElement[] = [];
  let current: HTMLElement | null = boundary;
  while (current && current !== document.body && current.parentElement) {
    for (const child of Array.from(current.parentElement.children)) {
      if (child === current || !(child instanceof HTMLElement)) continue;
      if (SKIP_INERT_TAGS.has(child.tagName)) continue;
      if (child.getAttribute('role') === 'status' || child.hasAttribute('aria-live')) continue;
      siblings.push(child);
    }
    current = current.parentElement;
  }
  return siblings;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
    const tabAttr = el.getAttribute('tabindex');
    if (tabAttr !== null && Number(tabAttr) < 0) return false;
    if (el.closest('[hidden], [inert]')) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    return true;
  });
}

/** A dialog on top of the page. Traps Tab focus, marks background inert, closes with Esc, and scrolls when taller than the screen. */
export function Modal({ title, icon: Icon, width = 'max-w-md', onClose, children }: ModalProps) {
  const backdrop = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Typing and Tab stay inside the dialog while it is open, and return to the opener afterwards.
  useEffect(() => {
    const node = panel.current;
    const boundary = backdrop.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (node) modalStack.push(node);

    const inertTargets = boundary ? collectOutsideSiblings(boundary) : [];
    for (const el of inertTargets) acquireInert(el);

    node?.focus();

    const isTopmost = () => Boolean(node && modalStack[modalStack.length - 1] === node);

    const onKey = (ev: KeyboardEvent) => {
      if (!isTopmost() || !node) return;
      if (ev.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (ev.key !== 'Tab') return;

      const focusables = getFocusableElements(node);
      if (focusables.length === 0) {
        ev.preventDefault();
        node.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const isInside = Boolean(active && node.contains(active));

      if (!isInside || active === node) {
        ev.preventDefault();
        (ev.shiftKey ? last : first).focus();
      } else if (ev.shiftKey && active === first) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && active === last) {
        ev.preventDefault();
        first.focus();
      }
    };

    const onFocusIn = (ev: FocusEvent) => {
      if (!isTopmost() || !node) return;
      const target = ev.target;
      if (target instanceof Node && !node.contains(target)) {
        if (target instanceof Element && target.closest('[role="status"], [aria-live]')) return;
        const focusables = getFocusableElements(node);
        (focusables[0] ?? node).focus();
      }
    };

    window.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocusIn);

    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocusIn);
      if (node) {
        const idx = modalStack.lastIndexOf(node);
        if (idx !== -1) modalStack.splice(idx, 1);
      }
      for (const el of inertTargets) releaseInert(el);
      if (opener && opener.isConnected && !opener.closest('[inert]')) opener.focus();
    };
  }, []);

  return (
    <div ref={backdrop} className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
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
