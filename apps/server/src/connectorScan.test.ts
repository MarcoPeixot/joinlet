import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { renamedOut, scanArch, type ArchScan, type Sent } from './connectorScan';

vi.mock('node:fs/promises', async (original) => { const fs = await original<{ lstat: typeof lstat }>(); return { ...fs, lstat: vi.fn(fs.lstat) }; });

it('sees a file renamed while its folder was being read', async () => {
  const arch = await mkdtemp(join(tmpdir(), 'joinlet-scan-'));
  await mkdir(join(arch, 'docs')); await writeFile(join(arch, 'docs/old.md'), '# text');
  vi.mocked(lstat).mockImplementationOnce(async () => { await rename(join(arch, 'docs/old.md'), join(arch, 'docs/new.md')); throw Object.assign(new Error('gone'), { code: 'ENOENT' }); });
  expect([...(await scanArch(arch)).texts.keys()]).toEqual(['docs/new.md']);
  await rm(arch, { recursive: true });
});

// Linux hands the inode of a deleted file to the next one created: that file says nothing about the deleted one.
it('does not keep a deleted document because a new file got its inode', async () => {
  const scan = (identity: string): ArchScan => ({ texts: new Map(), leftOut: new Map([['docs/new.md', 'large']]), isLeftOut: (path) => path === 'docs/new.md', inodes: new Map([['docs/new.md', identity]]) });
  const run = (identity: string) => renamedOut('/nowhere', scan(identity), new Set(['docs/old.md']), new Map<string, Sent>([['docs/old.md', ['7:100', 'digest']]]));
  expect([...(await run('7:200')).keys()]).toEqual([]);
  expect([...(await run('7:100')).keys()]).toEqual(['docs/old.md']);
});

it('keeps an item renamed in the folder unless the list already swapped the names', async () => {
  const run = async (slugs: string[], path = 'docs/new.md', identity = '7:100', wasOff = false) => {
    const texts = new Map([['strukt.json', JSON.stringify({ docs: slugs.map((slug) => ({ slug })) })], [path, '# text']]);
    const scan: ArchScan = { texts, leftOut: new Map(), isLeftOut: () => false, inodes: new Map([[path, identity]]) };
    return [...await renamedOut('/nowhere', scan, new Set(['docs/old.md']), new Map<string, Sent>([['docs/old.md', ['7:100', 'digest']]]), wasOff)];
  };
  expect(await run(['old'])).toEqual([['docs/old.md', 'renamed']]);
  expect(await run(['new'])).toEqual([]);
  expect(await run([])).toEqual([]);
  // Renamed and saved over while the connector was off: nothing matches, so the new file alone keeps it.
  expect(await run(['old'], 'docs/new.md', '9:900')).toEqual([]);
  expect(await run(['old'], 'docs/new.md', '9:900', true)).toEqual([['docs/old.md', 'renamed']]);
  expect(await run(['old'], 'sketches/new.excalidraw', '9:900', true)).toEqual([]);
});
