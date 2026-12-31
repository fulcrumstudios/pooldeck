export type AgyPoolId = 'antigravity' | 'antigravity-partner';

export interface AgyRawBucket {
  id?: string;
  name?: string;
  description?: string;
  window?: string;
  remaining_fraction?: number | string;
  remainingFraction?: number | string;
  remaining_percent?: number | string;
  remainingPercent?: number | string;
  used_fraction?: number | string;
  usedFraction?: number | string;
  used_percent?: number | string;
  usedPercent?: number | string;
  reset_time?: string;
  resetTime?: string;
  reset_at?: string;
  resets_at?: string;
  resetsAt?: string;
}

export interface AgyUsageGroup {
  poolId: AgyPoolId;
  groupName: string;
  description?: string;
  fiveHourRemainingPct: number;
  weeklyRemainingPct: number;
  fiveHourResetAt: string | null;
  weeklyResetAt: string | null;
  fiveHourDescription?: string;
  weeklyDescription?: string;
}

export function classifyAgyPoolId(groupName: string, buckets?: AgyRawBucket[]): AgyPoolId | null;
export function clampPct(value: number): number;
export function remainingFractionToPct(fraction: unknown): number;
export function extractBucketRemainingPct(bucket: AgyRawBucket | null | undefined): number;
export function parseIsoOrNull(value: unknown): string | null;
export function classifyAgyBucketWindow(bucket: AgyRawBucket | null | undefined): 'weekly' | 'five_hour' | null;
export function resolveAgyUsageData(root: unknown): Record<string, unknown> | null;
export function extractAgyUsageGroups(root: unknown): AgyUsageGroup[] | null;
