import { describe, expect, it } from 'vitest';
import { StorageConflict, createMemoryAdapter, writeFiles } from './storage';
import type { StorageAdapter } from './storage';
import { emptyTrash, listTrash, putInTrash, restoreTrash } from './trash';
import { loadWorkspace, newWorkspace, workspaceFiles } from './workspace';

async function withDoc(text: string) {
  const adapter = createMemoryAdapter();
  const data = newWorkspace('t');
  data.manifest.docs.push({ slug: 'ata', title: 'Ata' });
  data.docs.ata = text;
  await writeFiles(adapter, workspaceFiles(data));
  return { adapter, data: (await loadWorkspace(adapter))!.data };
}

const META = '.joinlet-trash/a/item.json', TEXT = '.joinlet-trash/a/docs/ata.md';
/** A workspace whose only document an agent deleted. */
async function trashed() {
  const { adapter, data } = await withDoc('text');
  await putInTrash(adapter, data, { id: 'a', kind: 'doc', slug: 'ata', deletedAt: new Date().toISOString() });
  await adapter.remove('docs/ata.md');
  await writeFiles(adapter, workspaceFiles(newWorkspace('t')));
  return adapter;
}
/** Someone else acts once, right before or right after `path` is read for the `time`th time. */
function crossing(adapter: StorageAdapter, when: 'before' | 'after', path: string, act: () => Promise<unknown>, time = 1): StorageAdapter {
  let reads = 0;
  return { ...adapter, async read(file) {
    const now = file === path && ++reads === time;
    if (now && when === 'before') await act();
    const text = await adapter.read(file);
    if (now && when === 'after') await act();
    return text;
  } };
}

describe('trash', () => {
  it('keeps every entry of the last 30 days, however many, and writes its own .gitignore', async () => {
    const { adapter, data } = await withDoc('x');
    for (let i = 0; i < 25; i++) await putInTrash(adapter, data, { id: `id-${i}`, kind: 'doc', slug: 'ata', deletedAt: new Date().toISOString() });
    expect(await listTrash(adapter)).toHaveLength(25);
    expect(await adapter.read('.joinlet-trash/.gitignore')).toBe('*\n');
  });

  it('takes the text an open editor holds when the file could not', async () => {
    const { adapter, data } = await withDoc('old');
    await putInTrash(adapter, data, { id: 'a', kind: 'doc', slug: 'ata', deletedAt: new Date().toISOString() }, { 'docs/ata.md': 'typed' });
    expect(await adapter.read('.joinlet-trash/a/docs/ata.md')).toBe('typed');
  });

  it('takes a new entry also while what is past its days cannot be removed', async () => {
    const { adapter, data } = await withDoc('x');
    const busy: StorageAdapter = { ...adapter, remove: async () => { throw new StorageConflict('busy'); } };
    const put = (id: string, days: number) => putInTrash(busy, data, { id, kind: 'doc', slug: 'ata', deletedAt: new Date(Date.now() - days * 86_400_000).toISOString() });
    await put('old', 31);
    await put('new', 0);
    expect((await listTrash(adapter)).map((entry) => entry.id)).toEqual(['new']);
  });

  it('takes a copy back only while the item is there and nobody wrote into the copy', async () => {
    const left = async (act: (adapter: StorageAdapter) => unknown) => {
      const { adapter, data } = await withDoc('text');
      const takeBack = await putInTrash(adapter, data, { id: 'a', kind: 'doc', slug: 'ata', deletedAt: new Date().toISOString() });
      await act(adapter);
      await takeBack().catch(() => {});
      return (await adapter.list()).filter((path) => path.startsWith('.joinlet-trash/a/'));
    };
    expect(await left(() => {})).toEqual([]);
    // What a live room in another process left there when it saw the item gone for a moment.
    expect(await left((adapter) => adapter.write(TEXT, 'text typed'))).toEqual([TEXT, META]);
    // And it never leaves the list: nothing would bring it back if the disk failed, or the program stopped, right then.
    expect(await left(async (adapter) => { await adapter.write(TEXT, 'text typed'); adapter.write = async () => { throw Error('disk'); }; })).toEqual([TEXT, META]);
    // The same, in the very moment the copy leaves the list.
    expect(await left((adapter) => { const { remove } = adapter; adapter.remove = async (path) => { if (path === META) await adapter.write(TEXT, 'text typed'); await remove(path); }; })).toEqual([TEXT, META]);
    expect(await left((adapter) => adapter.remove('docs/ata.md'))).toEqual([TEXT, META]);
    expect(await left((adapter) => writeFiles(adapter, workspaceFiles(newWorkspace('t'))))).toEqual([TEXT, META]);
    // Half removed, it is no entry: restoring it would bring back an item without its text.
    expect(await left((adapter) => { const { remove } = adapter; adapter.remove = async (path) => { if (path === TEXT) throw Error('disk'); await remove(path); }; })).toEqual([TEXT]);
  });

  it('an item stays back when its entry cannot be cleaned afterwards', async () => {
    const adapter = await trashed();
    expect((await restoreTrash({ ...adapter, remove: async () => { throw Error('offline'); } }, 'a'))?.slug).toBe('ata');
    expect(await listTrash(adapter)).toEqual([]);
  });

  it('emptying removes an entry whole or leaves it whole, also one that is being restored', async () => {
    const adapter = await trashed();
    await expect(emptyTrash({ ...adapter, async remove(path) { if (path === META) throw Error('offline'); await adapter.remove(path); } })).rejects.toThrow('offline');
    expect(await adapter.read(TEXT)).toBe('text');
    await emptyTrash(crossing(adapter, 'after', META, () => adapter.write(META, ''), 2));
    expect((await adapter.list()).filter((path) => path.startsWith('.joinlet-trash/a/'))).toEqual([]);
  });

  it('emptying asks a remote host for the trash alone, not for the whole workspace once per entry', async () => {
    const adapter = await trashed();
    await emptyTrash({ ...adapter, snapshot: async () => { throw Error('whole workspace'); } });
    expect(await listTrash(adapter)).toEqual([]);
  });

  describe('a restore that crosses with another change', () => {
    const add = async (adapter: StorageAdapter) => {
      const { data } = (await loadWorkspace(adapter))!;
      data.manifest.docs.push({ slug: 'plano', title: 'Plano' });
      data.docs.plano = 'other';
      await writeFiles(adapter, workspaceFiles(data));
    };
    it.each([
      ['another restore, before it reads the list', 'before', 'strukt.json', (adapter: StorageAdapter) => restoreTrash(adapter, 'a'), null, { ata: 'text' }],
      ['another restore, before it writes', 'after', TEXT, (adapter: StorageAdapter) => restoreTrash(adapter, 'a'), null, { ata: 'text' }],
      ['the trash emptied before it reads the text', 'before', TEXT, emptyTrash, null, {}],
      ['the trash being emptied', 'after', TEXT, emptyTrash, 'ata', { ata: 'text' }],
      ['the trash being emptied and a new document', 'after', TEXT, async (adapter: StorageAdapter) => { await emptyTrash(adapter); await add(adapter); }, 'ata', { ata: 'text', plano: 'other' }],
      ['a new document', 'after', TEXT, add, 'ata', { ata: 'text', plano: 'other' }],
    ] as const)('%s: nothing is lost or doubled', async (_, when, path, change, slug, docs) => {
      const adapter = await trashed();
      const restored = await restoreTrash(crossing(adapter, when, path, () => change(adapter)), 'a');
      expect(restored?.slug ?? null).toBe(slug);
      const now = (await loadWorkspace(adapter))!.data;
      expect(now.docs).toEqual(docs);
      expect(now.manifest.docs.map((item) => item.slug).sort()).toEqual(Object.keys(docs).sort());
      expect(await listTrash(adapter)).toEqual([]);
    });
  });
});
