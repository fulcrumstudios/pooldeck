export type AgyPoolId = 'antigravity' | 'antigravity-partner';

export interface AgyRawBucket {
  id?: string;
  name?: string;
  description?: string;
  window?: string;
  remaining_fraction?: number;
  reset_time?: string;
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
export function parseIsoOrNull(value: unknown): string | null;
export function classifyAgyBucketWindow(bucket: AgyRawBucket | null | undefined): 'weekly' | 'five_hour' | null;
export function resolveAgyUsageData(root: unknown): Record<string, unknown> | null;
export function extractAgyUsageGroups(root: unknown): AgyUsageGroup[] | null;
