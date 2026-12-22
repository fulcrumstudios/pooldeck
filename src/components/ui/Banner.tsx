import type { ReactNode } from 'react';

const TONES = {
  blue: 'border-blue-500/35 bg-blue-500/10',
  amber: 'border-amber-500/35 bg-amber-500/10',
  violet: 'border-violet-500/35 bg-violet-500/10',
};

/** A strip above the content: something the user should know, and what they can do about it. */
export function Banner({ tone, actions, children }: { tone: keyof typeof TONES; actions: ReactNode; children: ReactNode }) {
  return (
    <div className={`rounded-2xl border px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${TONES[tone]}`}>
      <div className="text-ink min-w-0">{children}</div>
      <div className="flex items-center gap-2 shrink-0">{actions}</div>
    </div>
  );
}
