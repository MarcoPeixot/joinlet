import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { initLocalProject, listLocalDirectory, pickLocalDirectory } from './projectInit';

const temps: string[] = [];
afterEach(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('projectInit', () => {
  it('initializes a clean .arch/ workspace in a non-git folder and is idempotent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'joinlet-init-'));
    temps.push(root);
    const first = await initLocalProject(root, { name: 'Meu App' });
    expect(first).toEqual({ ok: true, root, name: 'Meu App', initialized: true, isGit: false, diagramCount: 0 });
    const manifest = JSON.parse(await readFile(join(root, '.arch', 'strukt.json'), 'utf8')) as { name: string };
    expect(manifest.name).toBe('Meu App');
    expect(await readFile(join(root, '.arch', 'context', 'ARCHITECTURE.md'), 'utf8')).toContain('Meu App');

    const second = await initLocalProject(root, { name: 'Outro Nome' });
    expect(second).toEqual({ ok: true, root, name: 'Meu App', initialized: false, isGit: false, diagramCount: 0 });
  });

  it('refuses a folder where .arch/ already exists without strukt.json', async () => {
    const root = await mkdtemp(join(tmpdir(), 'joinlet-init-bad-'));
    temps.push(root);
    await mkdir(join(root, '.arch'));
    const res = await initLocalProject(root);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('sem strukt.json');
  });

  it('lists subdirectories with .arch and .git badges and skips dotfiles', async () => {
    const root = await mkdtemp(join(tmpdir(), 'joinlet-list-'));
    temps.push(root);
    await mkdir(join(root, 'alpha', '.arch'), { recursive: true });
    await writeFile(join(root, 'alpha', '.arch', 'strukt.json'), '{}');
    await mkdir(join(root, 'beta', '.git'), { recursive: true });
    await mkdir(join(root, '.hidden'));

    const res = await listLocalDirectory(root);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.listing.entries.map((e) => ({ name: e.name, hasArch: e.hasArch, hasGit: e.hasGit }))).toEqual([
        { name: 'alpha', hasArch: true, hasGit: false },
        { name: 'beta', hasArch: false, hasGit: true },
      ]);
    }
  });

  it('parses macOS picker output and reports cancellation cleanly', async () => {
    const ok = await pickLocalDirectory('darwin', async () => ({ stdout: '/Users/dev/project/\n' }));
    expect(ok).toEqual({ ok: true, dir: '/Users/dev/project' });

    const cancelled = await pickLocalDirectory('darwin', async () => {
      throw Object.assign(new Error('User canceled. (-128)'), { code: 1 });
    });
    expect(cancelled).toMatchObject({ ok: false, cancelled: true });
  });
});
