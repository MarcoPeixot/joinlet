import { afterEach, describe, expect, it, vi } from 'vitest';
import { returnToCloud, signOut } from './remoteAccount';

afterEach(() => vi.unstubAllGlobals());

function respond(status: number, body?: unknown) {
  const fetcher = vi.fn(async () => new Response(body === undefined ? 'not json' : JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

describe('remoteAccount: leaving a GitHub repository or the account without the workspace open', () => {
  it('returns to Joinlet Cloud by deselecting the current repository with the session CSRF', async () => {
    const fetcher = respond(200, { ok: true });
    await returnToCloud('csrf-1', 'marcopeixot/apontech');
    expect(fetcher).toHaveBeenCalledWith('/api/github/select', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-strukt-csrf': 'csrf-1' },
      body: JSON.stringify({ current: 'marcopeixot/apontech', repo: null }),
    });
  });

  it('signs out through the remote disconnect route', async () => {
    const fetcher = respond(200, { ok: true });
    await signOut('csrf-2');
    expect(fetcher).toHaveBeenCalledWith('/api/remote/disconnect', expect.objectContaining({ method: 'POST', body: '{}' }));
  });

  it('reports the server reason, or a fallback when the body is not JSON', async () => {
    respond(403, { error: 'This account has no available Joinlet Cloud workspace.' });
    await expect(returnToCloud('c', 'o/r')).rejects.toThrow(/Joinlet Cloud/);
    respond(502);
    await expect(signOut('c')).rejects.toThrow('Não foi possível sair da conta.');
  });
});
