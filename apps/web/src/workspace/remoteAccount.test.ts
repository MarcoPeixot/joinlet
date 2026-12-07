import { afterEach, describe, expect, it, vi } from 'vitest';
import { cloudWorkspaces, openCloudWorkspace, returnToCloud, signOut } from './remoteAccount';

vi.mock('./appWorkspace', () => ({ workspace: { prepareSwitch: async () => {} } }));
vi.mock('./collaboration', () => ({ hasUnacknowledgedCollaborationEdits: () => false }));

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

describe('remoteAccount: switching from a GitHub repository to a Cloud workspace', () => {
  it('lists only well-formed Cloud workspaces and nothing when the route fails', async () => {
    respond(200, { workspaces: [{ id: 'cloud:a', name: 'Apontech' }, { id: 7, name: 'bad' }, null], activeId: null });
    expect(await cloudWorkspaces()).toEqual([{ id: 'cloud:a', name: 'Apontech' }]);
    respond(404);
    expect(await cloudWorkspaces()).toEqual([]);
  });

  it('deselects the repository, then opens the chosen workspace', async () => {
    const fetcher = respond(200, { ok: true });
    const assign = vi.fn();
    vi.stubGlobal('location', { href: 'https://app.joinlet.co/app/?connection=x&lang=pt-BR', assign });
    await openCloudWorkspace('csrf-3', 'marcopeixot/apontech', 'cloud:b');
    expect(fetcher).toHaveBeenCalledWith('/api/github/select', expect.objectContaining({ body: JSON.stringify({ current: 'marcopeixot/apontech', repo: null }) }));
    expect(assign).toHaveBeenCalledWith('https://app.joinlet.co/app/?lang=pt-BR&workspace=cloud%3Ab');
  });
});
