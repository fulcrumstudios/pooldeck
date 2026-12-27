import { useEffect, useState } from 'react';
import { Copy, QrCode } from 'lucide-react';
import { useDashboardStore } from '../store/useDashboardStore';
import { copyText } from '../utils/clipboard';
import { buildOAuthPhoneSetupUrl, buildZeroLoginSnapshotUrl } from '../utils/syncLink';
import { Modal } from './ui/Modal';
import type { Notify } from './ui/Toast';

type Mode = 'snapshot' | 'oauth';

const MODES: Array<{ id: Mode; label: string; about: string }> = [
  { id: 'snapshot', label: 'Zero-Login Snapshot', about: 'Encodes your sanitized pool snapshot in the URL hash (API keys stripped). Scan from your phone camera.' },
  { id: 'oauth', label: 'Carry OAuth Client ID', about: 'Transfers your OAuth Client ID & GCP Project ID to your phone so you can sign in with 1 tap.' },
];

interface PhoneLink {
  url: string;
  /** Null when the link is too long for a QR code. */
  qr: string | null;
}

async function createLink(mode: Mode): Promise<PhoneLink> {
  const state = useDashboardStore.getState();
  const { oauthClientId, gcpProjectId } = state.googleLiveSync;
  const base = `${window.location.origin}${window.location.pathname}`;
  const url = mode === 'oauth' ? buildOAuthPhoneSetupUrl(base, oauthClientId, gcpProjectId) : await buildZeroLoginSnapshotUrl(base, state);
  try {
    const { default: QRCode } = await import('qrcode');
    // The lowest error correction needs the fewest squares, so they stay large enough for a phone camera.
    return { url, qr: await QRCode.toDataURL(url, { width: 512, margin: 2, errorCorrectionLevel: 'L' }) };
  } catch {
    return { url, qr: null };
  }
}

export function PhoneSyncModal({ onNotify, onClose }: { onNotify: Notify; onClose: () => void }) {
  const isDemoData = useDashboardStore((s) => s.isDemoData);
  const hasClientId = useDashboardStore((s) => Boolean(s.googleLiveSync.oauthClientId));
  const [mode, setMode] = useState<Mode>('snapshot');
  const [link, setLink] = useState<PhoneLink | null>(null);
  const isMissingClientId = mode === 'oauth' && !hasClientId;

  useEffect(() => {
    if (isMissingClientId) return;
    let isCurrent = true;
    void createLink(mode).then((next) => {
      if (isCurrent) setLink(next);
    });
    return () => {
      isCurrent = false;
      setLink(null);
    };
  }, [mode, isMissingClientId]);

  return (
    <Modal title="Sync PoolDeck to Phone" icon={QrCode} onClose={onClose}>
      <div className="flex gap-1.5">
        {MODES.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)} className={`flex-1 rounded-xl py-1.5 font-bold cursor-pointer ${mode === id ? 'bg-blue-600 text-white' : 'surface-elevated text-ink-secondary hover:text-ink'}`}>
            {label}
          </button>
        ))}
      </div>

      <p className="text-ink-secondary">{MODES.find((m) => m.id === mode)?.about}</p>
      {isMissingClientId && <p className="text-amber-500">Add your Google OAuth Client ID in Sync &amp; Setup first.</p>}
      {mode === 'snapshot' && isDemoData && (
        <p className="text-amber-500">
          You are looking at demo data. This snapshot stays marked as demo data and will not overwrite a device that already has saved data.
        </p>
      )}

      {link && (
        <>
          {link.qr ? (
            <img src={link.qr} alt="Phone sync QR code" className="mx-auto rounded-xl bg-white w-64 h-64" />
          ) : (
            <p className="text-amber-500">This link is too long for a QR code. Copy it and send it to your phone instead.</p>
          )}
          <div className="flex gap-2">
            <input readOnly value={link.url} aria-label="Phone sync link" onFocus={(e) => e.target.select()} className="flex-1 min-w-0 rounded-xl border border-hairline surface-elevated px-2.5 py-1.5 font-mono-tabular text-[11px] text-ink" />
            <button type="button" onClick={() => void copyText(link.url, onNotify, 'Copied phone sync link!')} className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-3 py-1.5 font-bold text-white hover:bg-blue-500 cursor-pointer">
              <Copy className="h-3.5 w-3.5" /> Copy
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
