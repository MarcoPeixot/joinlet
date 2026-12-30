import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCESS_ENDED, NO_ACCESS, SIGNED_OUT, accessStore, checkSession, setAccessEndedHandler } from './accessEnded';

afterEach(() => { vi.unstubAllGlobals(); setAccessEndedHandler(null); });

const answering = (status: number, body: object = {}) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));

describe('checkSession', () => {
  it.each([
    [401, {}, 'signed-out', SIGNED_OUT],
    [401, { code: 'invite_ended' }, 'revoked', ACCESS_ENDED],
    [403, {}, 'revoked', NO_ACCESS],
  ])('says why access ended (%i %o)', async (status, body, kind, message) => {
    answering(status, body);
    await checkSession({ repo: 'cloud:one', mode: 'cloud' });
    expect(accessStore.getState().ended).toEqual({ kind, message });
  });

  it('changes nothing for a session that answers, a server error or no network', async () => {
    for (const status of [200, 500]) {
      answering(status);
      await checkSession({ repo: 'cloud:one' });
    }
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    await checkSession({ repo: 'cloud:one' });
    expect(accessStore.getState().ended).toBeNull();
  });
});
