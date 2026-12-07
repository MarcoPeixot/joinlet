import { describe, expect, it, vi } from 'vitest';
import type { RemoteSession } from '../workspace/remote';

let session: RemoteSession | null = null;
vi.mock('../workspace/boot', () => ({ collaborationSession: () => session }));
const { agentMcpUrl, agentSetup } = await import('./ConnectAgent');

const base: RemoteSession = { repo: 'cloud:1', csrf: 'c', mcpUrl: 'https://app.joinlet.co/mcp', mode: 'cloud', owner: true };

describe('ConnectAgent: a local agent on the open hosted workspace', () => {
  it('is offered to the owner of a Cloud or GitHub session only', () => {
    expect(agentMcpUrl()).toBeNull();
    session = base;
    expect(agentMcpUrl()).toBe('https://app.joinlet.co/mcp');
    session = { ...base, mode: undefined, repo: 'org/repo' };
    expect(agentMcpUrl()).toBe('https://app.joinlet.co/mcp');
    for (const guest of [{ ...base, owner: false }, { ...base, readOnly: true }, { ...base, mode: 'lan' as const }, { ...base, mcpUrl: '' }]) {
      session = guest;
      expect(agentMcpUrl()).toBeNull();
    }
  });

  it('builds one setup per agent pointing at the same MCP address', () => {
    const setup = agentSetup('https://app.joinlet.co/mcp');
    expect(setup.claude).toBe('claude mcp add --scope user --transport http joinlet https://app.joinlet.co/mcp && claude mcp login joinlet');
    expect(setup.codex).toBe('codex mcp add joinlet --url https://app.joinlet.co/mcp && codex mcp login joinlet');
    expect(setup.vscode).toBe(`code --add-mcp '{"name":"joinlet","type":"http","url":"https://app.joinlet.co/mcp"}'`);
    const config = new URL(setup.cursor).searchParams.get('config')!;
    expect(JSON.parse(atob(config))).toEqual({ url: 'https://app.joinlet.co/mcp' });
  });
});
