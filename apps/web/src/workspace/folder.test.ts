import { describe, expect, it, vi } from 'vitest';
import { createFolderAdapter, folderNotices, hasPermission, requestPermission } from './folder';
import { StorageConflict, newWorkspace, parseManifest, printManifest } from '@strukt/workspace';
import type { StorageAdapter } from '@strukt/workspace';
import { createDiagramStore } from '../state/diagramStore';
import { createWorkspace } from './workspace';
import type { DirHandleLike, FileHandleLike } from './folder';

/** In-memory stand-in for FileSystemDirectoryHandle (the real API only exists in Chrome/Edge). */
function fakeDir(name: string, permission: PermissionState = 'granted'): DirHandleLike & { tree: Map<string, unknown> } {
  const tree = new Map<string, unknown>();
  const notFound = () => new DOMException(`${name}: não encontrado`, 'NotFoundError');
  const dir: DirHandleLike & { tree: Map<string, unknown> } = {
    kind: 'directory',
    name,
    tree,
    async getDirectoryHandle(child, options) {
      const found = tree.get(child) as DirHandleLike | undefined;
      if (found?.kind === 'directory') return found;
      if (!options?.create) throw notFound();
      const created = fakeDir(child);
      tree.set(child, created);
      return created;
    },
    async getFileHandle(child, options) {
      const found = tree.get(child) as FileHandleLike | undefined;
      if (found?.kind === 'file') return found;
      if (!options?.create) throw notFound();
      let text = '';
      const file: FileHandleLike = {
        kind: 'file',
        name: child,
        getFile: async () => ({ text: async () => text, lastModified: 1 }),
        createWritable: async () => {
          let draft = '';
          return { write: async (data: string) => void (draft += data), close: async () => void (text = draft) };
        },
      };
      tree.set(child, file);
      return file;
    },
    async removeEntry(child) {
      if (!tree.delete(child)) throw notFound();
    },
    async *values() {
      yield* tree.values() as IterableIterator<DirHandleLike | FileHandleLike>;
    },
    queryPermission: async () => permission,
    requestPermission: async () => permission,
  };
  return dir;
}

describe('createFolderAdapter', () => {
  it('keeps the workspace inside .arch/ of the chosen folder', async () => {
    const root = fakeDir('loja');
    const adapter = createFolderAdapter(root);
    expect(adapter.label).toBe('loja/.arch');
    await adapter.write('diagrams/a.strukt', 'A > B\n');
    await adapter.write('strukt.json', '{}');
    expect(root.tree.has('.arch')).toBe(true);
    expect(await adapter.read('diagrams/a.strukt')).toBe('A > B\n');
    expect(await adapter.list()).toEqual(['diagrams/a.strukt', 'strukt.json']);
  });

  it('reads missing files as null and removes them idempotently', async () => {
    const adapter = createFolderAdapter(fakeDir('vazio'));
    expect(await adapter.read('strukt.json')).toBeNull();
    expect(await adapter.read('docs/nada.md')).toBeNull();
    expect(await adapter.list()).toEqual([]);
    await adapter.remove('docs/nada.md');
    await adapter.write('docs/a.md', 'a');
    await adapter.remove('docs/a.md');
    expect(await adapter.read('docs/a.md')).toBeNull();
  });

  it('only writes the new text when the writable closes', async () => {
    const adapter = createFolderAdapter(fakeDir('loja'));
    await adapter.write('docs/a.md', 'primeira');
    await adapter.write('docs/a.md', 'segunda');
    expect(await adapter.read('docs/a.md')).toBe('segunda');
  });

  it('stamps every file under .arch/ and notices an external change', async () => {
    const root = fakeDir('loja');
    const adapter = createFolderAdapter(root);
    await adapter.write('strukt.json', '{}');
    await adapter.write('docs/a.md', 'x');
    const first = await adapter.stamps!();
    expect(Object.keys(first).sort()).toEqual(['docs/a.md', 'strukt.json']);
    expect(first['docs/a.md']).toBeGreaterThan(0);

    // Someone else (an agent) rewrote the file: only its stamp changes.
    const docsDir = (root.tree.get('.arch') as DirHandleLike & { tree: Map<string, unknown> }).tree.get('docs') as DirHandleLike & { tree: Map<string, unknown> };
    const file = docsDir.tree.get('a.md') as FileHandleLike;
    file.getFile = async () => ({ text: async () => 'outro', lastModified: 99 });
    expect((await adapter.stamps!())['docs/a.md']).toBe(99);
  });

  it('does not stamp versions/ or context/ (the app writes them itself; an agent\'s versions show up on next open)', async () => {
    const root = fakeDir('loja');
    const adapter = createFolderAdapter(root);
    await adapter.write('strukt.json', '{}');
    await adapter.write('versions/a/20260101T000000000Z-x1.json', '{}');
    await adapter.write('versions/a/index.json', '[]');
    await adapter.write('context/ARCHITECTURE.md', 'x');
    expect(Object.keys(await adapter.stamps!())).toEqual(['strukt.json']);
    expect((await adapter.list()).sort()).toEqual(['context/ARCHITECTURE.md', 'strukt.json', 'versions/a/20260101T000000000Z-x1.json', 'versions/a/index.json']);
  });

  it('aborts the writable and rethrows when the write itself fails, releasing the swap file for a retry', async () => {
    const root = fakeDir('loja');
    const adapter = createFolderAdapter(root);
    await adapter.write('docs/a.md', 'inicial');

    const archDir = root.tree.get('.arch') as DirHandleLike & { tree: Map<string, unknown> };
    const docsDir = archDir.tree.get('docs') as DirHandleLike & { tree: Map<string, unknown> };
    const file = docsDir.tree.get('a.md') as FileHandleLike;

    let text = 'inicial';
    let aborted = false;
    let shouldFail = true;
    file.getFile = async () => ({ text: async () => text, lastModified: 1 });
    file.createWritable = async () => {
      if (shouldFail) {
        return {
          write: async () => {
            throw new Error('disco cheio');
          },
          close: async () => {
            throw new Error('não deveria fechar depois de falhar');
          },
          abort: async () => void (aborted = true),
        };
      }
      let draft = '';
      return { write: async (data: string) => void (draft += data), close: async () => void (text = draft) };
    };

    await expect(adapter.write('docs/a.md', 'nunca grava')).rejects.toThrow('disco cheio');
    expect(aborted).toBe(true);
    expect(await adapter.read('docs/a.md')).toBe('inicial');

    shouldFail = false;
    await adapter.write('docs/a.md', 'segunda tentativa');
    expect(await adapter.read('docs/a.md')).toBe('segunda tentativa');
  });
});

describe('hasPermission', () => {
  it('is true only when read-write access is granted', async () => {
    expect(await hasPermission(fakeDir('a', 'granted'))).toBe(true);
    expect(await hasPermission(fakeDir('a', 'prompt'))).toBe(false);
  });
});

describe('requestPermission', () => {
  it('is true only when the request grants read-write access', async () => {
    expect(await requestPermission(fakeDir('a', 'granted'))).toBe(true);
    expect(await requestPermission(fakeDir('a', 'denied'))).toBe(false);
  });
});

describe('a folder that also changes on disk', () => {
  const lines = (...items: string[]) => items.join('\n\n') + '\n';
  /** Another program writing the same file: an adapter of its own, over the same folder. */
  const elsewhere = (root: DirHandleLike, path: string, text: string) => createFolderAdapter(root).write(path, text);

  function keptCopies() {
    const copies: string[] = [];
    folderNotices.merged = ({ copy }) => { if (copy) copies.push(copy); };
    return copies;
  }

  async function opened(text: string) {
    const root = fakeDir('loja');
    await elsewhere(root, 'docs/a.md', text);
    const adapter = createFolderAdapter(root, 'p1');
    await adapter.read('docs/a.md');
    return { root, adapter };
  }

  it('joins changes that do not touch each other', async () => {
    const { root, adapter } = await opened(lines('um', 'dois', 'três'));
    await elsewhere(root, 'docs/a.md', lines('um no disco', 'dois', 'três'));
    await adapter.write('docs/a.md', lines('um', 'dois', 'três na tela'));
    expect(await adapter.read('docs/a.md')).toBe(lines('um no disco', 'dois', 'três na tela'));
    expect((await adapter.list()).filter((path) => path.endsWith('.bak'))).toEqual([]);
  });

  it('keeps both versions when they touch', async () => {
    const { root, adapter } = await opened(lines('um'));
    await elsewhere(root, 'docs/a.md', lines('disco'));
    const copies = keptCopies();
    await adapter.write('docs/a.md', lines('tela'));
    expect(await adapter.read('docs/a.md')).toBe(lines('tela'));
    await vi.waitFor(() => expect(copies).toHaveLength(1));
    expect(await adapter.read(copies[0]!)).toBe(lines('disco'));
    // Never listed: not uploaded, exported or zipped; and ignored by Git.
    expect(await adapter.list()).toEqual(['docs/a.md']);
    expect(await adapter.read('.joinlet-disco/.gitignore')).toBe('*\n');
  });

  it('keeps a copy of what changed on disk before removing it', async () => {
    const { root, adapter } = await opened(lines('um'));
    await elsewhere(root, 'docs/a.md', lines('mudou fora'));
    const copies = keptCopies();
    await adapter.remove('docs/a.md');
    await vi.waitFor(() => expect(copies).toHaveLength(1));
    expect(await adapter.read(copies[0]!)).toBe(lines('mudou fora'));
  });

  it('does not recreate a document deleted while being edited: the text is kept where the notice says', async () => {
    const { root, adapter } = await opened(lines('um'));
    await createFolderAdapter(root).remove('docs/a.md');
    await elsewhere(root, 'strukt.json', JSON.stringify({ docs: [] }));
    const copies = keptCopies();
    await adapter.write('docs/a.md', lines('digitado'));
    expect(await adapter.list()).toEqual(['strukt.json']);
    await vi.waitFor(() => expect(copies).toHaveLength(1));
    expect(await adapter.read(copies[0]!)).toBe(lines('digitado'));
  });

  it('recreates a deleted document the list still has', async () => {
    const { root, adapter } = await opened(lines('um'));
    await elsewhere(root, 'strukt.json', JSON.stringify({ docs: [{ slug: 'a' }] }));
    await createFolderAdapter(root).remove('docs/a.md');
    const copies = keptCopies();
    await adapter.write('docs/a.md', lines('digitado'));
    expect(await adapter.read('docs/a.md')).toBe(lines('digitado'));
    expect(copies).toEqual([]);
  });

  it('tells whether the list on disk still has the item of a kept copy', async () => {
    const { root, adapter } = await opened(lines('um'));
    await elsewhere(root, 'strukt.json', JSON.stringify({ docs: [{ slug: 'a' }] }));
    let listed: (() => Promise<boolean>) | undefined;
    folderNotices.merged = (merge) => { listed = merge.listed; };
    await adapter.keepAside!('docs/a.md', 'outra');
    await vi.waitFor(() => expect(listed).toBeDefined());
    expect(await listed!()).toBe(true);
    await elsewhere(root, 'strukt.json', JSON.stringify({ docs: [] }));
    expect(await listed!()).toBe(false);
  });

  it('brings the notice of a kept copy back after a reload, until it is dismissed', async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) });
    const { root, adapter } = await opened(lines('um'));
    await elsewhere(root, 'docs/a.md', lines('disco'));
    await adapter.write('docs/a.md', lines('tela'));
    let notices: { copy: string | null; dismiss(): void }[] = [];
    folderNotices.merged = (merge) => void notices.push(merge);
    await createFolderAdapter(root, 'p1').snapshot!();
    await vi.waitFor(() => expect(notices.at(-1)?.copy).toContain('.joinlet-disco/docs/a.md.'));
    notices.at(-1)!.dismiss();
    notices = [];
    await createFolderAdapter(root, 'p1').snapshot!();
    await new Promise((done) => setTimeout(done));
    expect(notices).toEqual([]);
    vi.unstubAllGlobals();
  });

  it('keeps only the last few copies of a file', async () => {
    const { adapter } = await opened(lines('um'));
    const copies = keptCopies();
    vi.useFakeTimers();
    for (let i = 1; i <= 5; i++) {
      vi.setSystemTime(i * 1000);
      await adapter.keepAside!('docs/a.md', `versão ${i}`);
      await vi.advanceTimersByTimeAsync(0);
    }
    vi.useRealTimers();
    expect(await Promise.all(copies.map((copy) => adapter.read(copy)))).toEqual([null, null, 'versão 3', 'versão 4', 'versão 5']);
  });

  it('says so when the text left unwritten does not fit in storage', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new DOMException('cheio', 'QuotaExceededError'); }, removeItem: () => {} });
    const { adapter } = await opened(lines('um'));
    const failed = vi.fn();
    folderNotices.stashFailed = failed;
    adapter.stash!([['docs/a.md', lines('não cabe')]]);
    expect(failed).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('writes on the next open what a reload left unwritten', async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) });
    const { root, adapter } = await opened(lines('um'));
    adapter.stash!([['docs/a.md', lines('um', 'digitado antes do F5')]]);
    const next = createFolderAdapter(root, 'p1');
    const read = await next.snapshot!();
    expect(await read('docs/a.md')).toBe(lines('um', 'digitado antes do F5'));
    expect(await next.read('docs/a.md')).toBe(lines('um', 'digitado antes do F5'));
    expect(stored.size).toBe(0);
    vi.unstubAllGlobals();
  });
});

describe('the folder while the workspace is read again', () => {
  const wait = () => new Promise((done) => setTimeout(done, 30));
  /** `Base` and `T2` listed, saved; `outside` is another program on the same folder. */
  async function opened(id?: string) {
    const root = fakeDir('loja');
    const outside = createFolderAdapter(root);
    let gate: Promise<void> | null = null, open = () => {};
    const inner = createFolderAdapter(root, id);
    /** Holds the next write of a new document on its way until `open`. */
    const hold = () => { gate = new Promise<void>((done) => { open = () => { gate = null; done(); }; }); };
    const adapter: StorageAdapter = { ...inner, write: async (path, text) => { if (gate && path === 'docs/t3.md') await gate; await inner.write(path, text); } };
    const diagram = createDiagramStore();
    const workspace = createWorkspace(diagram, { saveDelay: 5 });
    await workspace.open(adapter, () => newWorkspace('Loja', { title: 'V', snapshot: diagram.getState() }));
    const base = await workspace.create('doc', 'Base');
    const t2 = await workspace.create('doc', 'T2');
    await workspace.flush();
    const list = async () => parseManifest((await outside.read('strukt.json'))!).manifest;
    const remove = async () => {
      const manifest = await list();
      await outside.write('strukt.json', printManifest({ ...manifest, docs: manifest.docs.filter((item) => item.slug !== t2) }));
      await outside.remove(`docs/${t2}.md`);
    };
    return { workspace, adapter, root, outside, base, t2, remove, hold, open: () => open(), listed: async () => (await list()).docs.map((item) => item.title) };
  }
  const giveUp = () => { throw new Error('not now'); };

  it('a read given up on does not let the next save bring a deleted item back', async () => {
    const { workspace, remove, listed } = await opened();
    await remove();
    const off = workspace.onBeforeSwitch(giveUp);
    await expect(workspace.reload()).rejects.toThrow('not now');
    off();
    await workspace.create('doc', 'T3');
    await workspace.flush();
    expect(await listed()).toEqual(['Base', 'T3']);
  });

  it('a read given up on does not let the next save go over a text changed outside', async () => {
    const { workspace, outside, base } = await opened();
    const notices: string[] = [];
    folderNotices.merged = ({ copy }) => { if (copy) notices.push(copy); };
    await outside.write(`docs/${base}.md`, 'do agente\n');
    const off = workspace.onBeforeSwitch(giveUp);
    await expect(workspace.reload()).rejects.toThrow('not now');
    off();
    workspace.setDoc(base, 'digitado\n');
    await workspace.flush();
    await wait();
    folderNotices.merged = undefined;
    expect(notices).toHaveLength(1);
    expect(await outside.read(notices[0]!)).toBe('do agente\n');
  });

  it('a save already on its way when the read starts does not bring a deleted item back', async () => {
    const { workspace, remove, hold, open, listed } = await opened();
    await remove();
    hold();
    const creating = workspace.create('doc', 'T3');
    const flushing = workspace.flush();
    await wait();
    workspace.onBeforeSwitch(async () => { open(); await wait(); });
    setTimeout(open, 60);
    await workspace.reload();
    await Promise.all([creating, flushing]);
    await workspace.flush();
    expect(await listed()).toEqual(['Base', 'T3']);
  });

  it('what a page closed in the middle of the read left unwritten keeps the version from outside', async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) });
    const { workspace, adapter, root, outside, base } = await opened('fechada');
    await outside.write(`docs/${base}.md`, 'de fora\n');
    const read = new Promise<void>((done) => { workspace.onBeforeSwitch(() => { done(); return new Promise<void>(() => {}); }); });
    void workspace.reload();
    await read;
    adapter.stash!([[`docs/${base}.md`, 'digitado\n']]);
    const notices: string[] = [];
    folderNotices.merged = ({ copy }) => { if (copy) notices.push(copy); };
    await createFolderAdapter(root, 'fechada').snapshot!();
    await wait();
    folderNotices.merged = undefined;
    vi.unstubAllGlobals();
    expect(await outside.read(`docs/${base}.md`)).toBe('digitado\n');
    expect(await outside.read(notices[0]!)).toBe('de fora\n');
  });

  it('a second read queued behind the first does not write over what changed between them', async () => {
    const { workspace, outside, base, remove, listed } = await opened();
    await remove();
    let reads = 0, again: Promise<unknown>;
    workspace.onBeforeSwitch(async () => {
      if (reads++) return;
      workspace.createFolder('doc', 'Pasta');
      again = workspace.reload();
      await outside.write(`docs/${base}.md`, 'depois\n');
    });
    await workspace.reload();
    await again!;
    await workspace.flush();
    await wait();
    expect(await listed()).toEqual(['Base']);
    // What was done during the first read is not dropped by the second.
    expect(await outside.read('strukt.json')).toContain('Pasta');
    expect(await outside.read(`docs/${base}.md`)).toBe('depois\n');
    expect(workspace.store.getState().data!.docs[base]).toBe('depois\n');
  });

  it('what this tab saves in the middle of the read is not taken for a change from outside', async () => {
    const { workspace, outside, base } = await opened();
    const notices: string[] = [];
    folderNotices.merged = ({ copy }) => { if (copy) notices.push(copy); };
    let typed = false;
    workspace.onBeforeSwitch(async () => {
      if (typed) return;
      typed = true;
      workspace.setDoc(base, 'um');
      await workspace.flush();
      workspace.setDoc(base, 'um dois');
    });
    await workspace.reload();
    await workspace.flush();
    await wait();
    folderNotices.merged = undefined;
    expect(workspace.store.getState().data!.docs[base]).toBe('um dois');
    expect(await outside.read(`docs/${base}.md`)).toBe('um dois');
    expect(notices).toEqual([]);
  });
});

describe('a write from outside while the folder writes', () => {
  it('is seen just before the file is replaced, and kept aside', async () => {
    const root = fakeDir('loja');
    const adapter = createFolderAdapter(root);
    await adapter.write('docs/a.md', 'um');
    await adapter.read('docs/a.md');
    const file = await (await (await root.getDirectoryHandle('.arch')).getDirectoryHandle('docs')).getFileHandle('a.md');
    const original = file.createWritable!.bind(file);
    const notices: string[] = [];
    folderNotices.merged = ({ copy }) => { if (copy) notices.push(copy); };
    file.createWritable = async () => {
      file.createWritable = original;
      const writable = await original();
      return { ...writable, write: async (data: string) => { await writable.write(data); await createFolderAdapter(root).write('docs/a.md', 'de fora'); } };
    };
    await adapter.write('docs/a.md', 'meu');
    await new Promise((done) => setTimeout(done, 20));
    folderNotices.merged = undefined;
    expect(await adapter.read('docs/a.md')).toBe('meu');
    expect(notices).toHaveLength(1);
    expect(await createFolderAdapter(root).read(notices[0]!)).toBe('de fora');
  });
});

describe('a write that meets another program', () => {
  /** `docs/a.md` holding "um", with `meanwhile` run between the comparison and the close of each later write. */
  async function opened(meanwhile: (docs: DirHandleLike) => Promise<void>) {
    const root = fakeDir('loja');
    const adapter = createFolderAdapter(root);
    await adapter.write('strukt.json', '{"docs":[{"slug":"a"}]}');
    await adapter.write('docs/a.md', 'um');
    await adapter.read('docs/a.md');
    const docs = await (await root.getDirectoryHandle('.arch')).getDirectoryHandle('docs');
    const handle = docs.getFileHandle.bind(docs);
    docs.getFileHandle = async (name, options) => {
      await meanwhile(docs);
      return handle(name, options);
    };
    return { adapter, docs, handle };
  }

  it('gives up with an ordinary failure, in the person\'s language, when the file never stops changing', async () => {
    let n = 0, busy = false;
    // Another program writes a new text every time the app goes for the handle.
    const { adapter } = await opened(async (docs) => {
      if (busy) return;
      busy = true;
      const writable = await (await docs.getFileHandle('a.md', { create: true })).createWritable();
      await writable.write(`fora ${++n}`);
      await writable.close();
      busy = false;
    });
    const failed = await adapter.write('docs/a.md', 'dois').catch((error: unknown) => error);
    expect(failed).not.toBeInstanceOf(StorageConflict);
    expect((failed as Error).message).toBe('o arquivo mudou enquanto era gravado.');
  });

  it('leaves no empty file or copy of it when the file is removed right after the comparison', async () => {
    const merged = vi.fn();
    folderNotices.merged = merged;
    let calls = 0;
    // The first go for the handle reads for the comparison; before the second, the file is removed.
    const { adapter, docs, handle } = await opened(async (dir) => { if (++calls === 2) await dir.removeEntry('a.md'); });
    await adapter.write('docs/a.md', 'dois');
    expect(await (await (await handle('a.md')).getFile()).text()).toBe('dois');
    expect(await adapter.list()).toEqual(['docs/a.md', 'strukt.json']);
    const names: string[] = [];
    for await (const entry of docs.values()) names.push(entry.name);
    expect(names).toEqual(['a.md']);
    await new Promise((done) => setTimeout(done, 0));
    expect(merged).not.toHaveBeenCalled();
    folderNotices.merged = undefined;
  });
});
