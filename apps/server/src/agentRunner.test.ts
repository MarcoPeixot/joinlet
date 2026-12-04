import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectLocalAgents, headlessArgsFor, runLocalAgentMap } from './agentRunner';
import { initLocalProject } from './projectInit';

const temps: string[] = [];
afterEach(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('agentRunner', () => {
  it('detects installed binaries and Antigravity local install without shelling out', async () => {
    const agents = await detectLocalAgents(
      async (bin) => bin === 'claude' || bin === 'opencode',
      async (p) => p.includes('.gemini/antigravity'),
    );
    expect(agents.map((a) => [a.id, a.installed, a.headless])).toEqual([
      ['claude', true, true],
      ['antigravity', true, false],
      ['codex', false, true],
      ['opencode', true, true],
    ]);
  });

  it('builds safe argv arrays for headless CLIs and rejects interactive-only agents', () => {
    expect(headlessArgsFor('claude', 'map')?.binary).toBe('claude');
    expect(headlessArgsFor('codex', 'map')).toEqual({ binary: 'codex', args: ['exec', 'map'] });
    expect(headlessArgsFor('opencode', 'map')).toEqual({ binary: 'opencode', args: ['run', 'map'] });
    expect(headlessArgsFor('antigravity', 'map')).toBeNull();
  });

  it('runs a headless CLI against an initialized workspace and reports exit status', async () => {
    const root = await mkdtemp(join(tmpdir(), 'joinlet-agent-run-'));
    temps.push(root);
    await initLocalProject(root, { name: 'Demo' });
    const calls: Array<{ binary: string; args: readonly string[]; cwd: string }> = [];
    const ok = await runLocalAgentMap({
      root,
      agent: 'codex',
      mcpUrl: 'http://127.0.0.1:8787/mcp/test',
      exec: async (binary, args, cwd) => {
        calls.push({ binary, args, cwd });
        return { exitCode: 0, output: 'Diagrama criado.' };
      },
    });
    expect(ok).toMatchObject({ ok: true, agent: 'codex', exitCode: 0, output: 'Diagrama criado.' });
    expect(calls[0]?.binary).toBe('codex');
    expect(calls[0]?.cwd).toBe(root);
    expect(calls[0]?.args[0]).toBe('exec');
    expect(calls[0]?.args[1]).toContain('http://127.0.0.1:8787/mcp/test');
  });
});
