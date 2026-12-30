import { expect, test } from 'vitest';
import { createMemoryAdapter } from '@strukt/workspace';
import { RepositoryEngine } from '@strukt/workspace/repository';
import type { DirHandleLike, FileHandleLike } from './folder';
import { folderReader } from './folderReader';

/** A picked folder built from `path: text`. */
function folder(files: Record<string, string>, prefix = '', name = 'shop'): DirHandleLike {
  const file = (path: string): FileHandleLike => ({
    kind: 'file', name: path.slice(path.lastIndexOf('/') + 1),
    getFile: async () => ({ text: async () => files[path]!, lastModified: 1, size: files[path]!.length }),
    createWritable: async () => { throw new Error('read only'); },
  });
  const children = () => [...new Set(Object.keys(files).filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length).split('/')[0]!))];
  const child = (entry: string) => Object.hasOwn(files, prefix + entry) ? file(prefix + entry) : folder(files, `${prefix}${entry}/`, entry);
  return {
    kind: 'directory', name,
    getDirectoryHandle: async (entry) => folder(files, `${prefix}${entry}/`, entry),
    getFileHandle: async (entry) => { if (!Object.hasOwn(files, prefix + entry)) throw Object.assign(new Error('missing'), { name: 'NotFoundError' }); return file(prefix + entry); },
    removeEntry: async () => { throw new Error('read only'); },
    values: async function* () { for (const entry of children()) yield child(entry); },
  };
}

const project = {
  '.gitignore': 'local/\n*.tmp\n',
  '.env': 'TOKEN=secret',
  'server.pem': 'key',
  'node_modules/lib/index.js': 'export {}',
  'local/notes.ts': 'export const private_ = 1',
  'note.tmp': 'x',
  'web/.gitignore': 'generated.ts\n',
  'web/generated.ts': 'export {}',
  'web/src/main.ts': "import { get } from './api/client';\nget();",
  'web/src/api/client.ts': 'export const get = () => 1;',
};

test('a picked folder leaves out secrets, dependencies and what .gitignore names', async () => {
  const reader = folderReader(folder(project));
  expect((await reader.list()).map((entry) => entry.path)).toEqual(['.gitignore', 'web/.gitignore', 'web/src/api/client.ts', 'web/src/main.ts']);
  expect(await reader.read('.env')).toBeNull();
});

test('the analysis turns a picked folder into a diagram', async () => {
  const result = await new RepositoryEngine(folderReader(folder(project)), createMemoryAdapter({})).run({ name: 'Shop' });
  expect(Object.keys(result.files)).toContain('diagrams/repository.strukt.json');
  expect(result.status.total).toBeGreaterThan(0);
});

test('a subfolder that cannot be read is named and the rest is still listed', async () => {
  const root = folder({ 'src/a.ts': 'export {}', 'privado/x.ts': 'export {}' });
  const open = root.values.bind(root);
  root.values = async function* () {
    for await (const entry of open()) yield entry.name === 'privado' && entry.kind === 'directory'
      ? { ...entry, values: () => { throw new DOMException('no', 'NotAllowedError'); } }
      : entry;
  };
  const reader = folderReader(root);
  expect((await reader.list()).map((entry) => entry.path)).toEqual(['src/a.ts']);
  expect(reader.unreadable).toEqual(['privado/']);
});
