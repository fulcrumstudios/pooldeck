import { useEffect } from 'react';
import type { Notify } from '../components/ui/Toast';
import { SAVE_FAILED_EVENT, followOtherTabs, useDashboardStore } from '../store/useDashboardStore';
import { onGoogleSessionChange } from '../utils/googleSession';

const RESET_CHECK_MS = 30_000;

/** What runs for as long as the app is open: refills, changes from other tabs, and problems the user should hear about. */
export function useBackgroundWork(notify: Notify): void {
  useEffect(() => followOtherTabs(), []);

  useEffect(() => {
    const refill = () => {
      const refilled = useDashboardStore.getState().runAutoResets();
      if (refilled > 0) notify(`${refilled} usage pool(s) refilled.`);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') refill();
    };
    refill();
    const timer = setInterval(refill, RESET_CHECK_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [notify]);

  useEffect(
    () =>
      onGoogleSessionChange((event) => {
        if (event === 'expired') notify('Google session expired — sign in again in Sync & Setup.');
      }),
    [notify]
  );

  useEffect(() => {
    const onSaveFailed = () => notify('This browser could not save your latest changes. Export a backup in Sync & Setup to keep them.');
    window.addEventListener(SAVE_FAILED_EVENT, onSaveFailed);
    return () => window.removeEventListener(SAVE_FAILED_EVENT, onSaveFailed);
  }, [notify]);
}
