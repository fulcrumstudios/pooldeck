let dashboardStateEpoch = 0;
const epochListeners = new Set<() => void>();

export const getDashboardStateEpoch = (): number => dashboardStateEpoch;

export function bumpDashboardStateEpoch(): number {
  dashboardStateEpoch += 1;
  for (const listener of epochListeners) listener();
  return dashboardStateEpoch;
}

export function subscribeDashboardStateEpoch(listener: () => void): () => void {
  epochListeners.add(listener);
  return () => {
    epochListeners.delete(listener);
  };
}
