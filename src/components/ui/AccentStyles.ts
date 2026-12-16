import type { PoolAccent } from '../../types/dashboard';

export interface AccentToken {
  hex: string;
  hexSecondary: string;
  badge: string;
  bar: string;
  ringText: string;
  softBg: string;
  borderGlow: string;
}

export const ACCENT_STYLES: Record<PoolAccent, AccentToken> = {
  blue: { hex: '#4C8DF6', hexSecondary: '#60A5FA', badge: 'bg-blue-500/12 text-blue-600 dark:text-blue-400 border-blue-500/25', bar: 'bg-blue-500', ringText: 'text-blue-600 dark:text-blue-400', softBg: 'bg-blue-500/8', borderGlow: 'hover:border-blue-500/40' },
  emerald: { hex: '#34D399', hexSecondary: '#10B981', badge: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/25', bar: 'bg-emerald-500', ringText: 'text-emerald-600 dark:text-emerald-400', softBg: 'bg-emerald-500/8', borderGlow: 'hover:border-emerald-500/40' },
  amber: { hex: '#F59E0B', hexSecondary: '#FBBF24', badge: 'bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/25', bar: 'bg-amber-500', ringText: 'text-amber-600 dark:text-amber-400', softBg: 'bg-amber-500/8', borderGlow: 'hover:border-amber-500/40' },
  violet: { hex: '#A78BFA', hexSecondary: '#8B5CF6', badge: 'bg-violet-500/12 text-violet-700 dark:text-violet-400 border-violet-500/25', bar: 'bg-violet-500', ringText: 'text-violet-600 dark:text-violet-400', softBg: 'bg-violet-500/8', borderGlow: 'hover:border-violet-500/40' },
  rose: { hex: '#FB7185', hexSecondary: '#F43F5E', badge: 'bg-rose-500/12 text-rose-700 dark:text-rose-400 border-rose-500/25', bar: 'bg-rose-500', ringText: 'text-rose-600 dark:text-rose-400', softBg: 'bg-rose-500/8', borderGlow: 'hover:border-rose-500/40' },
  cyan: { hex: '#38BDF8', hexSecondary: '#0EA5E9', badge: 'bg-cyan-500/12 text-cyan-700 dark:text-cyan-400 border-cyan-500/25', bar: 'bg-cyan-500', ringText: 'text-cyan-600 dark:text-cyan-400', softBg: 'bg-cyan-500/8', borderGlow: 'hover:border-cyan-500/40' },
};

export const healthColorHex = (remainingPct: number, fallbackHex: string): string =>
  remainingPct <= 15 ? '#EF4444' : remainingPct <= 35 ? '#F59E0B' : fallbackHex;
