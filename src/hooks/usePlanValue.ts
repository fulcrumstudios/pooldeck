import { useMemo } from 'react';
import { useDashboardFields } from '../store/useDashboardStore';
import { computePlanApiValueSummary } from '../utils/apiValueEstimator';
import { calculatePlanRoi } from '../utils/creditLedger';
import { useNow } from './useNow';

/** What the plan is worth at API prices, and how much of its cost the user got back this month. */
export function usePlanValue() {
  const plan = useDashboardFields('selectedTier', 'billingCycle', 'customMonthlyPriceUsd', 'pools', 'creditTranches', 'perks');
  const now = useNow();
  return useMemo(() => ({ apiValue: computePlanApiValueSummary(plan, now), roi: calculatePlanRoi(plan, now) }), [plan, now]);
}
