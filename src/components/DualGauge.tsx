import { memo } from 'react';
import type { PoolAccent } from '../types/dashboard';
import { ACCENT_STYLES, healthColorHex } from './ui/AccentStyles';

interface DualGaugeProps {
  primaryPct: number;
  secondaryPct?: number;
  accent: PoolAccent;
  centerLabel?: string;
  size?: number;
}

export const DualGauge = memo(function DualGauge({ primaryPct, secondaryPct, accent, centerLabel = 'LEFT', size = 78 }: DualGaugeProps) {
  const styles = ACCENT_STYLES[accent] ?? ACCENT_STYLES.blue;
  const p = Math.max(0, Math.min(100, Math.round(primaryPct)));
  const s = secondaryPct !== undefined ? Math.max(0, Math.min(100, Math.round(secondaryPct))) : undefined;
  const c = size / 2;
  const rOut = c - 6;
  const rIn = c - 14;
  const cOut = 2 * Math.PI * rOut;
  const cIn = 2 * Math.PI * rIn;

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle cx={c} cy={c} r={rOut} fill="none" stroke="currentColor" strokeWidth={5.5} className="text-slate-200 dark:text-slate-800" />
        <circle cx={c} cy={c} r={rOut} fill="none" stroke={healthColorHex(p, styles.hex)} strokeWidth={5.5} strokeLinecap="round" strokeDasharray={cOut} strokeDashoffset={cOut * (1 - p / 100)} />
        {s !== undefined && (
          <>
            <circle cx={c} cy={c} r={rIn} fill="none" stroke="currentColor" strokeWidth={4} className="text-slate-200/80 dark:text-slate-800/80" />
            <circle cx={c} cy={c} r={rIn} fill="none" stroke={healthColorHex(s, styles.hexSecondary)} strokeWidth={4} strokeLinecap="round" strokeDasharray={cIn} strokeDashoffset={cIn * (1 - s / 100)} opacity={0.85} />
          </>
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        <span className="font-mono-tabular text-sm font-extrabold text-ink">{p}%</span>
        <span className="mt-0.5 text-[9px] font-bold tracking-wider uppercase text-ink-muted">{centerLabel}</span>
      </div>
    </div>
  );
});
