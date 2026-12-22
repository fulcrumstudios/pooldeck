import { describe, expect, it } from 'vitest';
import { buildFreshState } from '../data/plans';
import {
  parseDriveQuotaJson,
  parseGcpBillingCsv,
  validateDashboardBackup,
} from './importers';

describe('importers', () => {
  it('parses GCP Cost Table CSV with quoted commas, currency formatting, and skips Total rows', () => {
    const csv = `\uFEFFService description,SKU description,Usage start date,Cost ($),Discounts ($),Promotions & others ($),Subtotal ($)
Generative Language API,"Gemini 4 Neon, Input Tokens",2026-12-01,$18.40,$0.00,($18.40),$0.00
Vertex AI,Veo Video Generation,2026-12-05,$14.25,$0.00,-14.25,$0.00
Cloud Storage,Standard Storage,2026-12-08,$2.00,$0.00,$0.00,$2.00
Total,,,$34.65,$0.00,-$32.65,$2.00`;

    const res = parseGcpBillingCsv(csv);
    expect(res.format).toBe('gcp_cost_table');
    expect(res.rows).toHaveLength(3);
    expect(res.aiGrossUsd).toBe(32.65);
    expect(res.aiCreditsUsedUsd).toBe(32.65);
    expect(res.totalGrossUsd).toBe(34.65);
    expect(res.totalNetUsd).toBe(2);
  });

  it('parses BigQuery billing export CSV format', () => {
    const bqCsv = `service.description,sku.description,cost,total_credits,net_cost
Generative Language API,Gemini 4 Carbon Tokens,55.00,-50.00,5.00
BigQuery,Analysis,3.00,0,3.00`;

    const res = parseGcpBillingCsv(bqCsv);
    expect(res.format).toBe('bigquery_export');
    expect(res.aiGrossUsd).toBe(55);
    expect(res.aiNetUsd).toBe(5);
    expect(res.totalGrossUsd).toBe(58);
  });

  it('reads quoted line breaks and quotes, and is not thrown off by a lone quote', () => {
    const csv = 'Service,SKU,Cost ($)\r\nVertex AI,"Veo ""Fast"",\r\n1080p",2.50\r\nVertex AI,19" display test,1.25\r\n\r\nVertex AI,Imagen,1.00\r\n';
    const { rows, aiGrossUsd } = parseGcpBillingCsv(csv);
    expect(rows.map((r) => r.sku.replace(/\s+/g, ' '))).toEqual(['Veo "Fast", 1080p', '19" display test', 'Imagen']);
    expect(aiGrossUsd).toBe(4.75);
  });

  it('rejects malformed CSV without cost columns', () => {
    expect(() => parseGcpBillingCsv('name,value\nfoo,bar')).toThrow(/Cost or Subtotal/);
  });

  it('parses Google Drive v3 about storageQuota JSON into GB metrics', () => {
    const gib = 1024 * 1024 * 1024;
    const raw = JSON.stringify({
      user: { emailAddress: 'dev@example.com' },
      storageQuota: {
        limit: String(5120 * gib),
        usage: String(1000 * gib),
        usageInDrive: String(600 * gib),
        usageInDriveTrash: String(25 * gib),
      },
    });

    const parsed = parseDriveQuotaJson(raw);
    expect(parsed.limitGb).toBe(5120);
    expect(parsed.usedGb).toBe(1000);
    expect(parsed.driveGb).toBe(600);
    expect(parsed.trashGb).toBe(25);
    expect(parsed.otherGb).toBe(400);
    expect(parsed.email).toBe('dev@example.com');
  });

  it('validates PoolDeck JSON backup payloads', () => {
    const fresh = buildFreshState('ai_ultra_5x', 12, true);
    const parsed = validateDashboardBackup(JSON.stringify(fresh));
    expect(parsed.selectedTier).toBe('ai_ultra_5x');
    expect(() => validateDashboardBackup('{"hello":"world"}')).toThrow(/schema/);
  });
});
