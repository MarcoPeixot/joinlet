import { expect, it } from 'vitest';
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFsAdapter } from './fs';

async function temporary(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'joinlet-atomic-'));
  try { await run(root); } finally { await rm(root, { recursive: true, force: true }); }
}

it('is never read empty or half written while a file of 1 MB is rewritten', () => temporary(async (root) => {
  const adapter = createFsAdapter(root);
  const texts = ['a'.repeat(1 << 20), 'b'.repeat(1 << 20)];
  await adapter.write('docs/big.md', texts[0]!);
  let writing = true;
  const seen = new Set<number>();
  const reading = (async () => { while (writing) seen.add((await readFile(join(root, 'docs/big.md'), 'utf8')).length); })();
  for (let i = 0; i < 60; i++) await adapter.write('docs/big.md', texts[i % 2]!);
  writing = false;
  await reading;
  expect([...seen]).toEqual([1 << 20]);
  expect(await adapter.list()).toEqual(['docs/big.md']);
}));

it('keeps the mode and the link of a file, and refuses a read-only one', () => temporary(async (root) => {
  const adapter = createFsAdapter(root);
  await writeFile(join(root, 'real.md'), 'um');
  await chmod(join(root, 'real.md'), 0o664);
  await symlink(join(root, 'real.md'), join(root, 'link.md'));
  await adapter.write('link.md', 'dois');
  expect((await lstat(join(root, 'link.md'))).isSymbolicLink()).toBe(true);
  expect(await readFile(join(root, 'real.md'), 'utf8')).toBe('dois');
  expect((await stat(join(root, 'real.md'))).mode & 0o777).toBe(0o664);
  await chmod(join(root, 'real.md'), 0o444);
  await expect(adapter.write('real.md', 'três')).rejects.toThrow('EACCES');
}));
