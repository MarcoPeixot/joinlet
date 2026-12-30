import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCESS_ENDED, NO_ACCESS, SIGNED_OUT, accessEnded, accessStore, checkSession, hasAccessEnded, setAccessEndedHandler } from './accessEnded';

afterEach(() => { vi.unstubAllGlobals(); setAccessEndedHandler(null); });

describe('access ended', () => {
  it('tells the handler once, however many rooms and requests notice it', () => {
    const handler = vi.fn();
    setAccessEndedHandler(handler);
    expect(hasAccessEnded()).toBe(false);
    accessEnded();
    accessEnded('outra mensagem');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(ACCESS_ENDED);
    expect(hasAccessEnded()).toBe(true);
  });

  it('a new session starts clean', () => {
    const first = vi.fn();
    setAccessEndedHandler(first);
    accessEnded();
    const second = vi.fn();
    setAccessEndedHandler(second);
    expect(hasAccessEnded()).toBe(false);
    accessEnded('x');
    expect(second).toHaveBeenCalledWith('x');
  });

  it('says what happened and what to do', () => {
    expect(ACCESS_ENDED).toContain('revogado ou expirou');
    expect(ACCESS_ENDED).toContain('novo link');
  });
});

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
