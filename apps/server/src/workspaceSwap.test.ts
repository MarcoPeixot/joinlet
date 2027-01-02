import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { printManifest } from '@strukt/workspace';
import { createApp } from './app';

/** Runs once, right after the route has read the file it is about to compare. */
let outside: (() => void) | null = null;
vi.mock('@strukt/workspace/fs', async (original) => {
  const real = await original<typeof import('@strukt/workspace/fs')>();
  return { ...real, createFsAdapter: (dir: string) => {
    const adapter = real.createFsAdapter(dir);
    return { ...adapter, read: async (path: string) => { const text = await adapter.read(path); if (path === 'docs/a.md') { const act = outside; outside = null; act?.(); } return text; } };
  } };
});

let root = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'joinlet-swap-'));
  await mkdir(join(root, '.arch/docs'), { recursive: true });
  await writeFile(join(root, '.arch/strukt.json'), printManifest({ version: 1, name: 'x', diagrams: [], docs: [{ slug: 'a', title: 'A' }], sketches: [] }));
  await writeFile(join(root, '.arch/docs/a.md'), 'um');
});
afterEach(() => rm(root, { recursive: true, force: true }));

it.each([['write', { text: 'meu' }], ['removal', { remove: true }]])('a %s over a file written from outside after the comparison answers 409 and leaves that text', async (_name, change) => {
  const app = createApp({ ai: null, selectedRepo: { get: () => root, set: async () => {} } });
  outside = () => writeFileSync(join(root, '.arch/docs/a.md'), 'de fora');
  const reply = await app.request('/api/workspace', { method: 'POST', headers: { 'content-type': 'application/json', host: 'localhost' }, body: JSON.stringify({ dir: root, path: 'docs/a.md', expected: 'um', ...change }) });
  expect(reply.status).toBe(409);
  expect(((await reply.json()) as { error: string }).error).toContain('mudou fora do Joinlet');
  expect(await readFile(join(root, '.arch/docs/a.md'), 'utf8')).toBe('de fora');
});

it('a file above 1 MB is saved and removed, though the request also brings the text it had', async () => {
  const app = createApp({ ai: null, selectedRepo: { get: () => root, set: async () => {} } });
  const big = 'x'.repeat(1_100_000);
  for (const [expected, text] of [['um', big], [big, `${big}!`], [`${big}!`, null]] as const) {
    const reply = await app.request('/api/workspace/batch', { method: 'POST', headers: { 'content-type': 'application/json', host: 'localhost' }, body: JSON.stringify({ dir: root, changes: [{ path: 'docs/a.md', text, expected }] }) });
    expect(reply.status).toBe(200);
  }
  expect(existsSync(join(root, '.arch/docs/a.md'))).toBe(false);
});
