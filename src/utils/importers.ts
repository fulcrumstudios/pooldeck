import type { DashboardState } from '../types/dashboard';
import { roundUsd } from './creditLedger';

export interface ParsedDriveQuota {
  usedGb: number;
  limitGb: number;
  driveGb: number;
  trashGb: number;
  otherGb: number;
  email: string | null;
}

export interface ParsedBillingCsvResult {
  format: 'gcp_cost_table' | 'bigquery_export';
  rowCount: number;
  rows: Array<{ service: string; sku: string; grossUsd: number; creditsUsd: number; netUsd: number }>;
  totalGrossUsd: number;
  totalCreditsUsd: number;
  totalNetUsd: number;
  netOutOfPocketUsd: number;
  aiGrossUsd: number;
  aiCreditsUsedUsd: number;
  aiNetUsd: number;
  aiApiSpendUsd: number;
}

/** Splits CSV text into rows. A quoted field may contain commas, quotes and line breaks. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endCell = () => { row.push(cell.trim()); cell = ''; };
  const endRow = () => { endCell(); if (row.some(Boolean)) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (ch === '"' && !cell.trim()) quoted = true;
    else if (ch === ',') endCell();
    else if (ch === '\n') endRow();
    else cell += ch;
  }
  endRow();
  return rows;
}

const parseCurrency = (v?: string): number => {
  const raw = String(v ?? '').trim();
  const neg = /^\(.*\)$/.test(raw);
  const n = Number(raw.replace(/[()$,\s]/g, ''));
  return Number.isFinite(n) ? (neg ? -Math.abs(n) : n) : 0;
};

export function parseGcpBillingCsv(csvText: string): ParsedBillingCsvResult {
  const [headerRow, ...dataRows] = parseCsv(csvText.replace(/^\uFEFF/, ''));
  if (dataRows.length === 0) throw new Error('CSV must include a header row and at least one billing row.');
  const headers = headerRow.map((h) => h.toLowerCase());
  const costIdx = headers.findIndex((h) => h === 'cost' || h.startsWith('cost (') || h === 'gross_cost');
  const subIdx = headers.findIndex((h) => h.includes('subtotal') || h === 'net_cost');
  const svcIdx = headers.findIndex((h) => h.includes('service'));
  const skuIdx = headers.findIndex((h) => h.includes('sku'));
  const credIndices = headers.map((h, i) => (h.includes('credit') || h.includes('discount') || h.includes('promotion') ? i : -1)).filter((i) => i >= 0);
  if (costIdx < 0 && subIdx < 0) throw new Error('Could not find a Cost or Subtotal column in this CSV.');

  const format = headers.some((h) => h.includes('.')) ? 'bigquery_export' : 'gcp_cost_table';
  const rows: ParsedBillingCsvResult['rows'] = [];
  let totalGross = 0, totalCred = 0, totalNet = 0, aiGross = 0, aiCred = 0, aiNet = 0;

  for (const cols of dataRows) {
    const service = svcIdx >= 0 ? cols[svcIdx] ?? '' : '';
    if (/^total$/i.test(service.trim())) continue;
    const sku = skuIdx >= 0 ? cols[skuIdx] ?? '' : '';
    const gross = Math.max(0, parseCurrency(costIdx >= 0 ? cols[costIdx] : cols[subIdx]));
    const cred = credIndices.reduce((s, idx) => s + Math.abs(parseCurrency(cols[idx])), 0);
    const net = subIdx >= 0 ? Math.max(0, parseCurrency(cols[subIdx])) : Math.max(0, gross - cred);
    rows.push({ service, sku, grossUsd: roundUsd(gross), creditsUsd: roundUsd(cred), netUsd: roundUsd(net) });
    totalGross += gross; totalCred += cred; totalNet += net;
    if (/gemini|vertex|generative|ai studio|language|speech|lyria/i.test(`${service} ${sku}`)) {
      aiGross += gross; aiCred += cred; aiNet += net;
    }
  }
  return {
    format, rowCount: rows.length, rows,
    totalGrossUsd: roundUsd(totalGross), totalCreditsUsd: roundUsd(totalCred), totalNetUsd: roundUsd(totalNet), netOutOfPocketUsd: roundUsd(totalNet),
    aiGrossUsd: roundUsd(aiGross), aiCreditsUsedUsd: roundUsd(aiCred), aiNetUsd: roundUsd(aiNet), aiApiSpendUsd: roundUsd(aiGross > 0 ? aiGross : totalGross),
  };
}

export function parseDriveQuotaJson(rawJson: string): ParsedDriveQuota {
  const parsed = JSON.parse(rawJson) as { user?: { emailAddress?: string }; storageQuota?: Record<string, string> };
  const sq = parsed.storageQuota ?? {};
  const toGb = (v?: string) => Math.round((Number(v || 0) / (1024 ** 3)) * 100) / 100;
  const usedGb = toGb(sq.usage);
  const driveGb = toGb(sq.usageInDrive);
  return { usedGb, limitGb: toGb(sq.limit), driveGb, trashGb: toGb(sq.usageInDriveTrash), otherGb: Math.max(0, Math.round((usedGb - driveGb) * 100) / 100), email: parsed.user?.emailAddress ?? null };
}

export const withoutApiKey = (state: DashboardState): DashboardState => ({
  ...state,
  advisorConfig: { ...state.advisorConfig, savedApiKey: '', rememberApiKeyLocally: false },
});

export const exportDashboardJson = (state: DashboardState): string => JSON.stringify(withoutApiKey(state), null, 2);

export function validateDashboardBackup(rawText: string): Partial<DashboardState> {
  const parsed = JSON.parse(rawText) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object' || typeof parsed.schemaVersion !== 'number' || !parsed.pools) {
    throw new Error('Backup JSON is missing required PoolDeck schema fields.');
  }
  return parsed as Partial<DashboardState>;
}

export const parseDashboardBackupJson = validateDashboardBackup;

export function downloadTextFile(filename: string, content: string, mime = 'application/json'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  // Some browsers start the download a moment after the click.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
