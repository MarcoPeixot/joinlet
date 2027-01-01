import { afterEach, describe, expect, it, vi } from 'vitest';
import { newWorkspace, parseManifest, printManifest } from '@strukt/workspace';
import { createDiagramStore } from '../state/diagramStore';
import { createRepositoryAdapter } from './repository';
import { createWorkspace } from './workspace';

vi.mock('./repositoryEvents', () => ({ showMerged: vi.fn() }));

type Change = { path: string; text: string; expected: string | null };
/** The local engine's file API: a write is refused when the file is not what the writer last saw. */
function engine(disk: Map<string, string>) {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!init) {
      const query = new URL(url, 'http://x').searchParams;
      if (query.has('copies')) return Response.json({ files: [...disk.keys()].filter((path) => path.startsWith('.joinlet-disco/')) });
      return Response.json({ text: disk.get(query.get('path')!) ?? null });
    }
    const body = JSON.parse(String(init.body)) as Change & { changes?: Change[]; remove?: boolean };
    if (body.remove && (body.expected === undefined || body.expected === (disk.get(body.path) ?? null))) { disk.delete(body.path); return Response.json({ ok: true }); }
    const changes = body.changes ?? [body];
    if (changes.some((c) => c.expected !== undefined && (disk.get(c.path) ?? null) !== c.expected)) return Response.json({ error: 'mudou' }, { status: 409 });
    for (const c of changes) if (c.text === null) disk.delete(c.path); else disk.set(c.path, c.text);
    return Response.json({ ok: true });
  });
}
const doc = (...lines: string[]) => lines.join('\n') + '\n';
/** The disk versions kept aside for `path`. */
const copies = (disk: Map<string, string>, path: string) => [...disk].filter(([name]) => name.startsWith(`.joinlet-disco/${path}.`)).map(([, text]) => text);

describe('createRepositoryAdapter with two windows', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps both changes, also on the next save of the window that has not reloaded', async () => {
    const disk = new Map([['docs/a.md', doc('um', '-', 'dois', '-', 'três')]]);
    engine(disk);
    const [first, second] = [createRepositoryAdapter('/p'), createRepositoryAdapter('/p')];
    await first.read('docs/a.md'); await second.read('docs/a.md');
    await first.write('docs/a.md', doc('UM', '-', 'dois', '-', 'três'));
    await second.write('docs/a.md', doc('um', '-', 'dois', '-', 'TRÊS'));
    await second.write('docs/a.md', doc('um', '-', 'DOIS', '-', 'TRÊS'));
    expect(disk.get('docs/a.md')).toBe(doc('UM', '-', 'DOIS', '-', 'TRÊS'));
  });

  it('merges the files the editor saves together', async () => {
    const disk = new Map([['docs/a.md', doc('um', '-', 'dois')], ['docs/b.md', doc('b')]]);
    engine(disk);
    const [first, second] = [createRepositoryAdapter('/p'), createRepositoryAdapter('/p')];
    for (const adapter of [first, second]) { await adapter.read('docs/a.md'); await adapter.read('docs/b.md'); }
    await first.write('docs/a.md', doc('UM', '-', 'dois'));
    await second.batch!([{ path: 'docs/a.md', text: doc('um', '-', 'DOIS'), expected: null }, { path: 'docs/b.md', text: doc('B'), expected: null }]);
    expect(disk.get('docs/a.md')).toBe(doc('UM', '-', 'DOIS'));
    expect(disk.get('docs/b.md')).toBe(doc('B'));
  });

  it('after a reload writes what was left unwritten, and shows what clashes', async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key), get length() { return stored.size; }, key: (i: number) => [...stored.keys()][i] ?? null });
    const disk = new Map([['docs/a.md', doc('um')], ['docs/b.md', doc('b')]]);
    engine(disk);
    const closing = createRepositoryAdapter('/p');
    await closing.read('docs/a.md'); await closing.read('docs/b.md');
    closing.stash!([['docs/a.md', doc('da aba')], ['docs/b.md', doc('B')]]);
    disk.set('docs/a.md', doc('de outro'));
    const reopened = createRepositoryAdapter('/p');
    await reopened.snapshot!();
    expect(disk.get('docs/a.md')).toBe(doc('da aba'));
    expect(disk.get('docs/b.md')).toBe(doc('B'));
    expect(copies(disk, 'docs/a.md')).toEqual([doc('de outro')]);
    expect([...stored.keys()].filter((key) => key.startsWith('joinlet:pending:'))).toEqual([]);
  });

  it('keeps what two tabs left unwritten in the same file', async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key), get length() { return stored.size; }, key: (i: number) => [...stored.keys()][i] ?? null });
    const disk = new Map([['docs/a.md', doc('um')]]);
    engine(disk);
    const tabs = [createRepositoryAdapter('/two'), createRepositoryAdapter('/two')];
    for (const [i, tab] of tabs.entries()) { await tab.read('docs/a.md'); tab.stash!([['docs/a.md', doc(`aba ${i}`)]]); }
    await createRepositoryAdapter('/two').snapshot!();
    expect(disk.get('docs/a.md')).toBe(doc('aba 1'));
    expect(copies(disk, 'docs/a.md')).toContain(doc('aba 0'));
    expect([...stored.keys()].filter((key) => key.startsWith('joinlet:pending:'))).toEqual([]);
  });

  it('writes what is on screen over the same line and keeps the disk version, for a write and a removal', async () => {
    const disk = new Map([['docs/a.md', doc('um')]]);
    engine(disk);
    const [first, second] = [createRepositoryAdapter('/p'), createRepositoryAdapter('/p')];
    await first.read('docs/a.md'); await second.read('docs/a.md');
    await first.write('docs/a.md', doc('primeira'));
    await second.write('docs/a.md', doc('segunda'));
    expect(disk.get('docs/a.md')).toBe(doc('segunda'));
    expect(copies(disk, 'docs/a.md')).toEqual([doc('primeira')]);
    await first.remove('docs/a.md');
    expect(disk.has('docs/a.md')).toBe(false);
    expect(copies(disk, 'docs/a.md')).toContain(doc('segunda'));
  });

  it('does not bring back a document that left the disk and its list, and keeps only the last three', async () => {
    const disk = new Map([['docs/a.md', doc('um')], ['strukt.json', '{"docs":[]}']]);
    engine(disk);
    const adapter = createRepositoryAdapter('/p');
    await adapter.read('docs/a.md');
    disk.delete('docs/a.md');
    for (let i = 0; i < 5; i++) { await adapter.write('docs/a.md', doc(`digitado ${i}`)); await new Promise((done) => setTimeout(done, 2)); }
    expect(disk.has('docs/a.md')).toBe(false);
    expect(copies(disk, 'docs/a.md')).toEqual([2, 3, 4].map((i) => doc(`digitado ${i}`)));
  });

  it('meets the disk again when it is written between the read and the resend, keeping one copy of each text', async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) });
    const disk = new Map([['docs/a.md', doc('um')]]);
    engine(disk);
    const served = globalThis.fetch;
    let outside: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const body = init && JSON.parse(String(init.body)) as { path: string };
      if (body?.path === 'docs/a.md' && outside.length) disk.set('docs/a.md', outside.shift()!);
      return served(url, init);
    });
    const adapter = createRepositoryAdapter('/again');
    await adapter.read('docs/a.md');
    outside = [doc('de fora'), doc('de fora')];
    await adapter.write('docs/a.md', doc('meu'));
    expect(disk.get('docs/a.md')).toBe(doc('meu'));
    expect(copies(disk, 'docs/a.md')).toEqual([doc('de fora')]);
    outside = [1, 2, 3, 4].map((i) => doc(`fora ${i}`));
    await expect(adapter.write('docs/a.md', doc('meu 2'))).rejects.toThrow('mudou');
  });
});

describe('a list saved while the workspace is read again', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** `Base` and `T2` listed, `T2` then deleted outside; `during` runs once, after the reload has read the list. */
  async function deletedOutside() {
    const disk = new Map<string, string>();
    engine(disk);
    const served = globalThis.fetch;
    let during: (() => void) | null = null;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const query = new URL(url, 'http://x').searchParams;
      const answer = !init && !query.has('path') && !query.has('copies') ? Response.json({ files: query.has('trash') ? [] : [...disk.keys()], stamps: {} }) : await served(url, init);
      if (!init && url.includes('base.md') && during) { const act = during; during = null; act(); await new Promise((done) => setTimeout(done, 20)); }
      return answer;
    });
    const diagram = createDiagramStore();
    const workspace = createWorkspace(diagram, { saveDelay: 5 });
    await workspace.open(createRepositoryAdapter('/list'), () => newWorkspace('Loja', { title: 'V', snapshot: diagram.getState() }));
    await workspace.create('doc', 'Base');
    const t2 = await workspace.create('doc', 'T2');
    await workspace.flush();
    const list = parseManifest(disk.get('strukt.json')!).manifest;
    disk.set('strukt.json', printManifest({ ...list, docs: list.docs.filter((item) => item.slug !== t2) }));
    disk.delete(`docs/${t2}.md`);
    return { workspace, meanwhile: (act: () => void) => { during = act; }, listed: () => parseManifest(disk.get('strukt.json')!).manifest.docs.map((item) => item.title) };
  }

  it.each([['and one is saved meanwhile', true], ['and none is', false]] as const)('a second read follows, %s: the deleted item stays deleted and the new one stays', async (_name, save) => {
    const { workspace, meanwhile, listed } = await deletedOutside();
    let created: Promise<unknown>, flushed: Promise<unknown>, again: Promise<unknown>;
    meanwhile(() => { created = workspace.create('doc', 'T3'); flushed = save ? workspace.flush() : Promise.resolve(); again = workspace.reload(); });
    await workspace.reload();
    await Promise.all([created!, flushed!, again!]);
    await workspace.flush();
    expect(listed()).toEqual(['Base', 'T3']);
  });

  it('a read given up on does not let the next save go over what is on disk', async () => {
    const { workspace, listed } = await deletedOutside();
    const off = workspace.onBeforeSwitch(() => { throw new Error('not now'); });
    await expect(workspace.reload()).rejects.toThrow('not now');
    off();
    await workspace.create('doc', 'T3');
    await workspace.flush();
    expect(listed()).toEqual(['Base', 'T3']);
  });

  it('a read given up on does not turn the save that was on its way into a clash with itself', async () => {
    const disk = new Map<string, string>();
    engine(disk);
    const served = globalThis.fetch;
    let gate: Promise<void> | null = null, open = () => {};
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const query = new URL(url, 'http://x').searchParams;
      if (init && gate) await gate;
      return !init && !query.has('path') && !query.has('copies') ? Response.json({ files: query.has('trash') ? [] : [...disk.keys()], stamps: {} }) : served(url, init);
    });
    const diagram = createDiagramStore();
    const workspace = createWorkspace(diagram, { saveDelay: 5 });
    await workspace.open(createRepositoryAdapter('/way'), () => newWorkspace('Loja', { title: 'V', snapshot: diagram.getState() }));
    const slug = await workspace.create('doc', 'Base');
    await workspace.flush();
    const path = `docs/${slug}.md`, wait = () => new Promise((done) => setTimeout(done, 30));
    gate = new Promise<void>((done) => { open = () => { gate = null; done(); }; });
    workspace.setDoc(slug, doc('um'));
    const flushing = workspace.flush();
    await wait();
    const off = workspace.onBeforeSwitch(async () => { open(); await wait(); throw new Error('not now'); });
    setTimeout(() => open(), 60);
    await expect(workspace.reload()).rejects.toThrow('not now');
    off();
    await flushing;
    workspace.setDoc(slug, doc('dois'));
    await workspace.flush();
    expect(disk.get(path)).toBe(doc('dois'));
    expect(copies(disk, path)).toEqual([]);
  });

  it('what this tab saves in the middle of the read is not taken for a change from outside', async () => {
    const disk = new Map<string, string>();
    engine(disk);
    const served = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const query = new URL(url, 'http://x').searchParams;
      return !init && !query.has('path') && !query.has('copies') ? Response.json({ files: query.has('trash') ? [] : [...disk.keys()], stamps: {} }) : served(url, init);
    });
    const diagram = createDiagramStore();
    const workspace = createWorkspace(diagram, { saveDelay: 5 });
    await workspace.open(createRepositoryAdapter('/mid'), () => newWorkspace('Loja', { title: 'V', snapshot: diagram.getState() }));
    const slug = await workspace.create('doc', 'Base');
    await workspace.flush();
    let typed = false;
    workspace.onBeforeSwitch(async () => {
      if (typed) return;
      typed = true;
      workspace.setDoc(slug, 'um');
      await workspace.flush();
      workspace.setDoc(slug, 'um dois');
    });
    await workspace.reload();
    await workspace.flush();
    expect(workspace.store.getState().data!.docs[slug]).toBe('um dois');
    expect(disk.get(`docs/${slug}.md`)).toBe('um dois');
    expect(copies(disk, `docs/${slug}.md`)).toEqual([]);
  });
});
