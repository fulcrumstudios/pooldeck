import type { ActiveTab } from '../types/dashboard';

/** Links may use tab names from before the app had five tabs. */
const TABS = new Map<string, ActiveTab>([
  ['overview', 'overview'],
  ['next_moves', 'next_moves'],
  ['advisor', 'advisor'],
  ['credits', 'credits'],
  ['integrations', 'integrations'],
  ['perks', 'credits'],
  ['hub', 'overview'],
]);

export interface DeepLink {
  demo: boolean;
  tab?: ActiveTab;
  /** A dashboard from another device, still packed. */
  snapshot?: string;
  /** Google sign-in settings from another device. */
  google?: { oauthClientId?: string; gcpProjectId?: string };
  openSync: boolean;
  openGeminiAudit: boolean;
  /** The address without what was read from it, so that a reload does not do it all again. */
  cleanUrl: string;
}

/** Reads what a link into the app asks for: the demo from the README, the self-audit from the extension, or a phone QR code. */
export function readDeepLink({ pathname, search, hash }: Pick<Location, 'pathname' | 'search' | 'hash'>): DeepLink | null {
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.slice(1));
  const clientId = fragment.get('oauth_client_id')?.trim() ?? '';
  const oauthClientId = clientId.endsWith('.apps.googleusercontent.com') ? clientId : undefined;
  const gcpProjectId = fragment.get('gcp_project_id')?.trim() || undefined;

  const link = {
    demo: query.get('demo') === '1' || fragment.has('demo'),
    tab: TABS.get(query.get('tab') ?? ''),
    snapshot: hash.startsWith('#snapshot=') ? hash.slice('#snapshot='.length) : undefined,
    google: oauthClientId || gcpProjectId ? { oauthClientId, gcpProjectId } : undefined,
    openSync: fragment.get('open_sync') === '1',
    openGeminiAudit: fragment.get('open_gemini_audit') === '1',
  };
  if (!Object.values(link).some(Boolean)) return null;

  query.delete('demo');
  query.delete('tab');
  const otherParams = query.toString();
  return { ...link, cleanUrl: otherParams ? `${pathname}?${otherParams}` : pathname };
}
