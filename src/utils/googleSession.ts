import { useSyncExternalStore } from 'react';

export const GOOGLE_SCOPES = {
  driveAppData: 'https://www.googleapis.com/auth/drive.appdata',
  driveReadonly: 'https://www.googleapis.com/auth/drive.metadata.readonly',
  monitoringReadonly: 'https://www.googleapis.com/auth/monitoring.read',
  cloudProjectsReadonly: 'https://www.googleapis.com/auth/cloudplatformprojects.readonly',
  email: 'https://www.googleapis.com/auth/userinfo.email',
} as const;

export interface GoogleSessionToken {
  accessToken: string;
  /** The OAuth client the user signed in through. Each one has its own private folder on Drive. */
  clientId?: string;
  scopes: string[];
  expiresAtMs: number;
  email: string | null;
}

export class GoogleSessionExpiredError extends Error {
  constructor(message = 'Your Google session expired — please sign in with Google again.') {
    super(message);
    this.name = 'GoogleSessionExpiredError';
  }
}

type SessionEvent = 'signed_in' | 'signed_out' | 'expired';

/** Lives in memory only. The token is never saved, so a reload signs out. */
let activeSession: GoogleSessionToken | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<(ev: SessionEvent) => void>();

export const isGoogleSessionExpired = (s: GoogleSessionToken, nowMs: number = Date.now()): boolean => s.expiresAtMs <= nowMs;

export function setGoogleSession(next: GoogleSessionToken | null, reason: SessionEvent): void {
  clearTimeout(expiryTimer);
  const isOver = next !== null && isGoogleSessionExpired(next);
  activeSession = isOver ? null : next;
  if (activeSession) expiryTimer = setTimeout(() => setGoogleSession(null, 'expired'), activeSession.expiresAtMs - Date.now());
  for (const notify of listeners) notify(isOver ? 'expired' : reason);
}

export const __setGoogleSessionForTests = (session: GoogleSessionToken | null): void =>
  setGoogleSession(session, session ? 'signed_in' : 'signed_out');

export function onGoogleSessionChange(listener: (ev: SessionEvent) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The session as last set. It can be past its end for a moment, when the computer has just woken up. */
export const peekGoogleSession = (): GoogleSessionToken | null => activeSession;

export function getActiveGoogleSession(nowMs: number = Date.now()): GoogleSessionToken | null {
  if (activeSession && isGoogleSessionExpired(activeSession, nowMs)) setGoogleSession(null, 'expired');
  return activeSession;
}

/** Whether the user is signed in and allowed all of this. */
export const coversScopes = (session: GoogleSessionToken | null, scopes: string[]): session is GoogleSessionToken =>
  session !== null && scopes.every((scope) => session.scopes.includes(scope));

export const signOutGoogleSession = (): void => setGoogleSession(null, 'signed_out');

/** The session for a component, which renders again when the user signs in or out or the session ends. */
export const useGoogleSession = (): GoogleSessionToken | null => useSyncExternalStore(onGoogleSessionChange, peekGoogleSession);
