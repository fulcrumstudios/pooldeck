// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readDeepLink } from './deepLinks';

const read = (link: string) => readDeepLink(new URL(link, 'https://pooldeck.fulcrumstudios.dev'));

describe('links into the app', () => {
  it('leaves ordinary addresses alone', () => {
    for (const link of ['/', '/?utm_source=x', '/#section', '/?demo=0', '/?tab=unknown']) expect(read(link)).toBeNull();
  });

  it('reads the demo and tab links, including tabs from older versions, and keeps other parameters', () => {
    expect(read('/?demo=1&utm_source=x')).toMatchObject({ demo: true, cleanUrl: '/?utm_source=x' });
    expect(read('/#demo')).toMatchObject({ demo: true, cleanUrl: '/' });
    expect(read('/?tab=perks')).toMatchObject({ demo: false, tab: 'credits', cleanUrl: '/' });
    expect(read('/?tab=next_moves')?.tab).toBe('next_moves');
  });

  it('reads Google settings from a phone link, but only a real client ID', () => {
    expect(read('/#open_sync=1&oauth_client_id=1-a.apps.googleusercontent.com&gcp_project_id=p1')).toMatchObject({
      openSync: true,
      google: { oauthClientId: '1-a.apps.googleusercontent.com', gcpProjectId: 'p1' },
    });
    expect(read('/#oauth_client_id=evil.example')).toBeNull();
    expect(read('/#oauth_client_id=evil.example&gcp_project_id=p1')?.google).toEqual({ oauthClientId: undefined, gcpProjectId: 'p1' });
  });

  it('passes a snapshot on untouched, because its text can contain + and =', () => {
    expect(read('/#snapshot=gz.a+b/c==')).toMatchObject({ snapshot: 'gz.a+b/c==', cleanUrl: '/' });
    expect(read('/#open_gemini_audit=1')).toMatchObject({ openGeminiAudit: true, snapshot: undefined });
  });
});
