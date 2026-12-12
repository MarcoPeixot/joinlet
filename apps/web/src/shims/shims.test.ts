import { createHash as nodeHash } from 'node:crypto';
import { posix as real } from 'node:path';
import { expect, test } from 'vitest';
import { createHash } from './nodeCrypto';
import { posix } from './nodePath';

test('the browser stand-ins answer exactly like Node, so both analyses name things the same', () => {
  for (const text of ['', 'src/api/server.ts', 'ação 🚀']) expect(createHash('sha256').update(text).digest('hex')).toBe(nodeHash('sha256').update(text).digest('hex'));
  const paths = ['', '.', '..', 'a', 'a/b.ts', 'a//b/', './a/../b', '../a/./b', '/', '/a/b', 'a/.env', 'a/b.d.ts', 'dir.x/file'];
  for (const path of paths) {
    expect([path, posix.normalize(path)]).toEqual([path, real.normalize(path)]);
    expect([path, posix.dirname(path)]).toEqual([path, real.dirname(path)]);
    expect([path, posix.basename(path)]).toEqual([path, real.basename(path)]);
    expect([path, posix.basename(path, '.ts')]).toEqual([path, real.basename(path, '.ts')]);
    expect([path, posix.extname(path)]).toEqual([path, real.extname(path)]);
    for (const other of ['', '.', '..', 'x/y']) expect([path, other, posix.join(path, other)]).toEqual([path, other, real.join(path, other)]);
  }
});
