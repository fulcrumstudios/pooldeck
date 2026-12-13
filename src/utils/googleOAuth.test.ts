import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildDemoUltraState } from '../data/plans';
import {
  __setGoogleSessionForTests,
  fetchDriveStorageQuotaWithToken,
  getActiveGoogleSession,
  GOOGLE_SCOPES,
  googleApiFetch,
  GoogleSessionExpiredError,
  hasPublicCloudSyncOAuth,
  isGoogleSessionExpired,
  onGoogleSessionChange,
  resolveOAuthClientForScopes,
  sanitizeStateForCloudSync,
  type GoogleSessionToken,
} from './googleOAuth';

describe('Two-tier Google OAuth resolution & Cloud Sync sanitization', () => {
  it('uses built-in public OAuth Client ID for 1-Tap Cloud Sync when non-sensitive scopes only', () => {
    expect(hasPublicCloudSyncOAuth('12345-public.apps.googleusercontent.com')).toBe(true);
    expect(hasPublicCloudSyncOAuth('')).toBe(false);

    const res = resolveOAuthClientForScopes({
      userClientId: '',
      includeDrive: false,
      includeCloudMonitoring: false,
      publicClientIdOverride: '12345-public.apps.googleusercontent.com',
    });
    expect(res.mode).toBe('public_cloud_sync');
    expect(res.clientId).toBe('12345-public.apps.googleusercontent.com');
    expect(res.requiresCustomClientId).toBe(false);
  });

  it('requires a custom BYO GCP Client ID whenever sensitive Drive or Cloud Monitoring scopes are checked', () => {
    const blocked = resolveOAuthClientForScopes({
      userClientId: '',
      includeDrive: true,
      includeCloudMonitoring: false,
      publicClientIdOverride: '12345-public.apps.googleusercontent.com',
    });
    expect(blocked.mode).toBe('missing');
    expect(blocked.requiresCustomClientId).toBe(true);

    const allowed = resolveOAuthClientForScopes({
      userClientId: '99999-custom.apps.googleusercontent.com',
      includeDrive: true,
      includeCloudMonitoring: true,
      publicClientIdOverride: '12345-public.apps.googleusercontent.com',
    });
    expect(allowed.mode).toBe('custom_byo');
    expect(allowed.clientId).toBe('99999-custom.apps.googleusercontent.com');
  });

  it('always strips saved Gemini API keys before syncing to Google Drive appDataFolder', () => {
    const demo = buildDemoUltraState(new Date('2026-12-10T12:00:00Z'));
    demo.advisorConfig.rememberApiKeyLocally = true;
    demo.advisorConfig.savedApiKey = 'AIzaSySecretTestKey1234567890';

    const sanitized = sanitizeStateForCloudSync(demo);
    expect(sanitized.advisorConfig.rememberApiKeyLocally).toBe(false);
    expect(sanitized.advisorConfig.savedApiKey).toBe('');
  });
});

describe('Google OAuth access-token expiry handling', () => {
  const session = (expiresAtMs: number): GoogleSessionToken => ({
    accessToken: 'ya29.test-token',
    scopes: [GOOGLE_SCOPES.driveAppData],
    expiresAtMs,
    email: null,
  });

  afterEach(() => {
    __setGoogleSessionForTests(null);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('detects expiry and drops an expired in-memory session with an "expired" notification', () => {
    const changes: string[] = [];
    const unsubscribe = onGoogleSessionChange((c) => changes.push(c));

    expect(isGoogleSessionExpired(session(Date.now() + 60_000))).toBe(false);
    expect(isGoogleSessionExpired(session(Date.now() - 1))).toBe(true);

    __setGoogleSessionForTests(session(Date.now() + 60_000));
    expect(getActiveGoogleSession()?.accessToken).toBe('ya29.test-token');
    expect(getActiveGoogleSession(Date.now() + 120_000)).toBeNull();
    expect(getActiveGoogleSession()).toBeNull();
    expect(changes).toEqual(['signed_in', 'expired']);
    unsubscribe();
  });

  it('proactively expires the session when its expiry time passes', () => {
    vi.useFakeTimers();
    const changes: string[] = [];
    const unsubscribe = onGoogleSessionChange((c) => changes.push(c));
    __setGoogleSessionForTests(session(Date.now() + 5_000));
    vi.advanceTimersByTime(5_001);
    expect(changes).toEqual(['signed_in', 'expired']);
    expect(getActiveGoogleSession()).toBeNull();
    unsubscribe();
  });

  it('refuses to send a known-expired Bearer token (no network call)', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.useFakeTimers();
    __setGoogleSessionForTests(session(Date.now() + 1_000));
    vi.setSystemTime(Date.now() + 2_000);
    await expect(fetchDriveStorageQuotaWithToken('ya29.test-token')).rejects.toBeInstanceOf(
      GoogleSessionExpiredError
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('treats a 401 response as expiry: clears the session and throws GoogleSessionExpiredError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"error":"invalid_token"}', { status: 401 })));
    __setGoogleSessionForTests(session(Date.now() + 3_600_000));
    await expect(googleApiFetch('https://www.googleapis.com/drive/v3/about', 'ya29.test-token')).rejects.toThrow(
      /sign in with Google again/
    );
    expect(getActiveGoogleSession()).toBeNull();
  });
});
