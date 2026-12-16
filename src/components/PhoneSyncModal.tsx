import { useEffect, useState } from 'react';
import { Copy, QrCode, X } from 'lucide-react';
import type { DashboardState } from '../types/dashboard';
import { buildOAuthPhoneSetupUrl, buildZeroLoginSnapshotUrl } from '../utils/syncLink';

interface PhoneSyncModalProps {
  open: boolean;
  state: DashboardState;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function PhoneSyncModal({ open, state, onClose, onNotify }: PhoneSyncModalProps) {
  const [mode, setMode] = useState<'snapshot' | 'oauth'>('snapshot');
  const [url, setUrl] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      const base = window.location.href.split('#')[0];
      const nextUrl = mode === 'oauth' && state.googleLiveSync.oauthClientId
        ? buildOAuthPhoneSetupUrl(base, state.googleLiveSync.oauthClientId, state.googleLiveSync.gcpProjectId)
        : await buildZeroLoginSnapshotUrl(base, state);
      if (cancelled) return;
      setUrl(nextUrl);
      try {
        const QRCode = (await import('qrcode')).default;
        const data = await QRCode.toDataURL(nextUrl, { width: 220, margin: 1 });
        if (!cancelled) setQrDataUrl(data);
      } catch {
        if (!cancelled) setQrDataUrl(null);
      }
    })();
    return () => { cancelled = true; };
  }, [open, mode, state]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="surface-card rounded-2xl max-w-md w-full p-5 space-y-4 text-xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2"><QrCode className="h-4 w-4 text-blue-500" /><h3 className="text-sm font-bold text-ink">Sync PoolDeck to Phone</h3></div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-ink-muted hover:text-ink cursor-pointer"><X className="h-4 w-4" /></button>
        </div>

        <div className="flex gap-1.5">
          {([['snapshot', 'Zero-Login Snapshot'], ['oauth', 'Carry OAuth Client ID']] as const).map(([m, lbl]) => (
            <button key={m} type="button" onClick={() => setMode(m)} className={`flex-1 rounded-xl py-1.5 font-bold cursor-pointer ${mode === m ? 'bg-blue-600 text-white' : 'surface-elevated text-ink-secondary'}`}>
              {lbl}
            </button>
          ))}
        </div>

        <p className="text-ink-secondary">
          {mode === 'snapshot' ? 'Encodes your sanitized pool snapshot in the URL hash (API keys stripped). Scan from your phone camera.' : 'Transfers your OAuth Client ID & GCP Project ID to your phone so you can sign in with 1 tap.'}
        </p>

        {qrDataUrl && (
          <div className="flex justify-center">
            <img src={qrDataUrl} alt="Phone sync QR code" className="rounded-xl bg-white p-2 w-48 h-48" />
          </div>
        )}

        <div className="flex gap-2">
          <input readOnly value={url} className="flex-1 rounded-xl border border-hairline surface-elevated px-2.5 py-1.5 font-mono-tabular text-[11px] text-ink" />
          <button type="button" onClick={() => { navigator.clipboard?.writeText(url); onNotify('Copied phone sync link!'); }} className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-3 py-1.5 font-bold text-white cursor-pointer">
            <Copy className="h-3.5 w-3.5" /> Copy
          </button>
        </div>
      </div>
    </div>
  );
}
