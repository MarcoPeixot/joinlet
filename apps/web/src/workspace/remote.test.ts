import { createDiagramStore } from '../state/diagramStore';
import { createWorkspace } from './workspace';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCESS_ENDED, setAccessEndedHandler } from './accessEnded';
import { StorageConflict, addItem, loadWorkspace, newWorkspace, printManifest, workspaceFiles } from '@strukt/workspace';
import type { Manifest } from '@strukt/workspace';
import { createRemoteAdapter, matchesRemoteSource, remoteSession } from './remote';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
afterEach(() => { vi.unstubAllGlobals(); setAccessEndedHandler(null); });

describe('opening a shared session', () => {
  it('binds Cloud diagram and document collaboration without exposing its scope in the label', () => {
    const session = { repo: 'cloud:workspace-id', csrf: 'c', mcpUrl: 'http://x', mode: 'cloud' as const };
    expect(matchesRemoteSource(session, 'Joinlet Cloud')).toBe(true);
    expect(matchesRemoteSource(session, 'IndexedDB')).toBe(false);
    expect(matchesRemoteSource(session, 'GitHub: cloud:workspace-id')).toBe(false);
  });
  it('reads the role the host gave this invite', async () => {
    vi.stubGlobal('fetch', async () => json({ repo: 'r', csrf: 'c', mcpUrl: 'http://x', mode: 'lan', role: 'comment', readOnly: true }));
    expect(await remoteSession()).toEqual({ kind: 'ready', session: { repo: 'r', csrf: 'c', mcpUrl: 'http://x', mode: 'lan', role: 'comment', readOnly: true } });
  });

  it('tells a person whose invite ended (not the generic "remote server unavailable")', async () => {
    vi.stubGlobal('fetch', async () => json({ error: 'Este convite foi revogado ou expirou. Peça um novo link a quem compartilhou.', code: 'invite_ended' }, 401));
    expect(await remoteSession()).toEqual({ kind: 'ended', message: 'Este convite foi revogado ou expirou. Peça um novo link a quem compartilhou.' });
  });

  it('keeps the login flow for the GitHub-hosted 401', async () => {
    vi.stubGlobal('fetch', async () => json({ mcpUrl: 'https://mcp.example' }, 401));
    expect(await remoteSession()).toEqual({ kind: 'login', mcpUrl: 'https://mcp.example' });
  });
});

describe('the remote adapter', () => {
  const session = { repo: 'r', csrf: 'c', mcpUrl: 'http://x', mode: 'lan' as const };

  /** A host that can save and lose the answer, or fail without saving. */
  const flakyHost = () => {
    const stored = new Map<string, string>(), next = { answer: 'ok' as 'ok' | 'lost' | 'failed' };
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return json({ text: stored.get(new URL(url, 'http://x').searchParams.get('path')!) ?? null });
      const body = JSON.parse(String(init.body)) as { path: string; text: string; expected: string | null; writes?: { path: string; text: string; expected: string | null }[] };
      const items = body.writes ?? [body];
      const answer = next.answer;
      next.answer = 'ok';
      if (answer === 'failed') return json({ error: 'Bad gateway.' }, 502);
      if (items.some(({ path, expected }) => (stored.get(path) ?? null) !== expected)) return json({ error: 'This file changed.' }, 409);
      for (const { path, text } of items) stored.set(path, text);
      if (answer === 'lost') throw new DOMException('deadline', 'TimeoutError');
      return json({ ok: true });
    });
    return { stored, next };
  };
  const path = 'sketches/a.excalidraw';
  /** A shared session saves file by file; GitHub mode (no `mode`) sends `writes`. */
  describe.each([['cloud'], ['lan'], [undefined]] as const)('after an answer that never came (%s)', (mode) => {
    const open = () => {
      const adapter = createRemoteAdapter({ ...session, mode });
      return { write: (text: string) => mode ? adapter.write(path, text) : adapter.writeBatch!([{ path, text }]) };
    };

    it('writing again is no conflict', async () => {
      const host = flakyHost(), { write } = open();
      host.next.answer = 'lost';
      await expect(write('um')).rejects.toThrow('deadline');
      await write('um dois');
      expect(host.stored.get(path)).toBe('um dois');
    });

    it('a failure in between does not bring the conflict back', async () => {
      const host = flakyHost(), { write } = open();
      host.next.answer = 'lost';
      await expect(write('um')).rejects.toThrow('deadline');
      host.next.answer = 'failed';
      await expect(write('um dois')).rejects.toThrow();
      await write('um dois três');
      expect(host.stored.get(path)).toBe('um dois três');
    });

    it('two answers lost in a row and a failure still end in no conflict', async () => {
      const host = flakyHost(), { write } = open();
      host.next.answer = 'lost';
      await expect(write('um')).rejects.toThrow('deadline');
      host.next.answer = 'failed';
      await expect(write('um dois')).rejects.toThrow();
      host.next.answer = 'failed';
      await expect(write('um dois três')).rejects.toThrow();
      await write('um dois três quatro');
      expect(host.stored.get(path)).toBe('um dois três quatro');
    });

    it('someone else writing in between is still a conflict and keeps their text', async () => {
      const host = flakyHost(), { write } = open();
      host.next.answer = 'lost';
      await expect(write('um')).rejects.toThrow('deadline');
      host.stored.set(path, 'de outra pessoa');
      await expect(write('um dois')).rejects.toBeInstanceOf(StorageConflict);
      expect(host.stored.get(path)).toBe('de outra pessoa');
    });
  });

  it('cuts silence, not a slow download', async () => {
    vi.useFakeTimers();
    try {
      let send!: ReadableStreamDefaultController<Uint8Array>;
      vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => new Response(new ReadableStream<Uint8Array>({ start(c) { send = c; init!.signal!.addEventListener('abort', () => c.error(init!.signal!.reason)); } })));
      const bytes = new TextEncoder(), adapter = createRemoteAdapter(session);
      const slow = adapter.read('docs/a.md');
      for (const part of ['{"te', 'xt":', '"a', '"}']) { await vi.advanceTimersByTimeAsync(25_000); send.enqueue(bytes.encode(part)); }
      send.close();
      expect(await slow).toBe('a');
      const silent = expect(adapter.read('docs/a.md')).rejects.toMatchObject({ name: 'TimeoutError' });
      await vi.advanceTimersByTimeAsync(31_000);
      await silent;
    } finally { vi.useRealTimers(); }
  });

  it('gives every request a deadline, so a dead connection does not hold the save', async () => {
    const signals: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => { signals.push(init?.signal); return json({ files: [], contents: {} }); });
    const adapter = createRemoteAdapter(session);
    await adapter.list();
    await adapter.write('docs/a.md', 'a');
    expect(signals).toEqual([expect.any(AbortSignal), expect.any(AbortSignal)]);
  });

  it('loads a workspace with one request and still saves against what it read', async () => {
    const files = workspaceFiles(addItem(addItem(newWorkspace('x'), 'diagram', 'A').data, 'doc', 'Nota').data);
    const asked: string[] = [], sent: { expected: unknown }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') { sent.push(JSON.parse(String(init.body))); return json({ ok: true }); }
      asked.push(url);
      return json({ files: Object.keys(files), contents: files });
    });
    const adapter = createRemoteAdapter(session);
    const loaded = await loadWorkspace(adapter, await adapter.snapshot!());
    expect(loaded?.data.manifest.diagrams).toHaveLength(1);
    expect(asked).toEqual(['/api/remote/workspace?repo=r&all=1']);
    const note = `docs/${loaded!.data.manifest.docs[0]!.slug}.md`;
    await adapter.write(note, 'new');
    await adapter.write('evidence.json', '{}');
    expect(sent.map((body) => body.expected)).toEqual([files[note], null]);
  });

  it('asks one by one for what the host left out, and nothing for what does not exist', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return json(url.includes('&path=') ? { text: 'T' } : { files: ['strukt.json', 'comments/a.json'] });
    });
    const read = await createRemoteAdapter(session).snapshot!();
    expect(await read('comments/a.json')).toBe('T');
    expect(await read('board.json')).toBeNull();
    expect(asked).toHaveLength(2);
  });

  it('keeps each Cloud adapter pinned to its workspace when another tab is opened',async()=>{
    const scopes:string[]=[];
    vi.stubGlobal('fetch',async(_url:string,init?:RequestInit)=>{scopes.push(new Headers(init?.headers).get('x-joinlet-workspace')!);return json({text:null});});
    const first=createRemoteAdapter({...session,mode:'cloud',repo:'cloud:first'}),second=createRemoteAdapter({...session,mode:'cloud',repo:'cloud:second'});
    await first.read('docs/note.md');await second.read('docs/note.md');await first.write('docs/note.md','First project');
    expect(scopes).toEqual(['cloud:first','cloud:second','cloud:first']);
  });

  it('a request refused because the invite ended tells the app once and fails with the host\'s words', async () => {
    const ended = vi.fn();
    setAccessEndedHandler(ended);
    vi.stubGlobal('fetch', async () => json({ error: 'Este convite foi revogado ou expirou.', code: 'invite_ended' }, 401));
    const adapter = createRemoteAdapter(session);
    await expect(adapter.read('strukt.json')).rejects.toThrow('Este convite foi revogado ou expirou.');
    await expect(adapter.list()).rejects.toThrow('revogado ou expirou');
    expect(ended).toHaveBeenCalledTimes(1);
    expect(ended).toHaveBeenCalledWith(ACCESS_ENDED);
  });

  it('an ordinary failure does not end the session', async () => {
    const ended = vi.fn();
    setAccessEndedHandler(ended);
    vi.stubGlobal('fetch', async () => json({ error: 'Arquivo alterado fora da sessão.' }, 409));
    await expect(createRemoteAdapter(session).write('docs/a.md', 'x')).rejects.toThrow('Arquivo alterado');
    expect(ended).not.toHaveBeenCalled();
  });

  it('a refused write for a file that changed is a conflict the comments store can retry', async () => {
    vi.stubGlobal('fetch', async () => json({ error: 'Arquivo alterado fora da sessão.' }, 409));
    await expect(createRemoteAdapter(session).write('comments/diagram-a.json', 'x')).rejects.toBeInstanceOf(StorageConflict);
  });

  it('a comment link sends comment files and nothing else; a view link sends nothing', async () => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') sent.push(JSON.parse(String(init.body)).path);
      return json({ ok: true, text: null });
    });
    const comment = createRemoteAdapter({ ...session, role: 'comment', readOnly: true, member: 'i:1' });
    await comment.write('comments/diagram-a.json', '{}');
    await comment.write('docs/a.md', 'x');
    await comment.remove('comments/diagram-a.json');
    await comment.remove('strukt.json');
    const view = createRemoteAdapter({ ...session, role: 'view', readOnly: true, member: 'i:2' });
    await view.write('comments/diagram-a.json', '{}');
    expect(sent).toEqual(['comments/diagram-a.json', 'comments/diagram-a.json']);
  });
});

describe('the manifest is shared by every guest (P1: a second guest\'s new item used to be lost)', () => {
  const session = { repo: 'r', csrf: 'c', mcpUrl: 'http://x', mode: 'lan' as const };
  const manifest = (...slugs: string[]): Manifest => ({ version: 1, name: 'Loja', diagrams: slugs.map((slug) => ({ slug, title: slug })), docs: [], sketches: [] });

  /** A tiny host: one `strukt.json`, refusing a write whose `expected` is not what it holds (like the REST surface). */
  function host(initial: Manifest) {
    const state = { text: printManifest(initial), writes: 0 };
    const fetcher = async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { text: string; expected: string | null };
        if (body.expected !== state.text) return json({ error: 'Arquivo alterado fora da sessão.' }, 409);
        state.text = body.text;
        state.writes++;
        return json({ ok: true, revision: 1 });
      }
      return json({ text: state.text });
    };
    return { state, fetcher };
  }

  it('a write over a manifest that moved on keeps both guests\' items, tells the app, and is retried by the next save', async () => {
    const remote = host(manifest('mapa'));
    vi.stubGlobal('fetch', remote.fetcher);
    const cris = createRemoteAdapter(session);
    await cris.read('strukt.json'); // Cris loads the list: only Mapa
    const merged: { base: string | null; theirs: string }[] = [];
    cris.onManifestMerged((update) => { merged.push(update); update.accept?.(); }); // the app applies it
    remote.state.text = printManifest(manifest('mapa', 'do-ana')); // Ana saved her item meanwhile
    await cris.write('strukt.json', printManifest(manifest('mapa', 'do-cris')));
    expect((JSON.parse(remote.state.text) as Manifest).diagrams.map((d) => d.slug)).toEqual(['mapa', 'do-ana', 'do-cris']);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.theirs).toBe(remote.state.text);
    // The baseline moved to what is on the host: the next save is not a conflict again.
    await cris.write('strukt.json', printManifest(manifest('mapa', 'do-ana', 'do-cris', 'terceiro')));
    expect((JSON.parse(remote.state.text) as Manifest).diagrams.map((d) => d.slug)).toEqual(['mapa', 'do-ana', 'do-cris', 'terceiro']);
    expect(merged).toHaveLength(1);
  });

  it('after a failed save the retry still works (the baseline is the host\'s text, not the stale one)', async () => {
    const remote = host(manifest('mapa'));
    let failOnce = true;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && failOnce) { failOnce = false; remote.state.text = printManifest(manifest('mapa', 'do-ana')); }
      return remote.fetcher(url, init);
    });
    const cris = createRemoteAdapter(session);
    await cris.read('strukt.json');
    await cris.write('strukt.json', printManifest(manifest('mapa', 'do-cris')));
    expect((JSON.parse(remote.state.text) as Manifest).diagrams.map((d) => d.slug)).toEqual(['mapa', 'do-ana', 'do-cris']);
  });

  it('polling reports a manifest someone else saved, once, and nothing when it is unchanged', async () => {
    const remote = host(manifest('mapa'));
    vi.stubGlobal('fetch', remote.fetcher);
    const guest = createRemoteAdapter(session);
    const first = await guest.read('strukt.json');
    expect(await guest.pollManifest()).toBeNull();
    remote.state.text = printManifest(manifest('mapa', 'novo'));
    const update = await guest.pollManifest();
    expect(update).toMatchObject({ base: first, theirs: remote.state.text });
    // Offered again until the app says it holds it.
    expect(await guest.pollManifest()).toMatchObject({ theirs: remote.state.text });
    update!.accept!();
    expect(await guest.pollManifest()).toBeNull();
  });

  it('its own save is never reported back as somebody else\'s', async () => {
    const remote = host(manifest('mapa'));
    vi.stubGlobal('fetch', remote.fetcher);
    const guest = createRemoteAdapter(session);
    await guest.read('strukt.json');
    await guest.write('strukt.json', printManifest(manifest('mapa', 'meu')));
    expect(await guest.pollManifest()).toBeNull();
  });
});

describe('a cloud batch that meets another writer', () => {
  /** A host that stores files and refuses a batch whose `expected` is not what is stored, as the Cloud does. */
  function cloud(files: Record<string, string>) {
    const posts: number[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return json({ text: files[new URL(url, 'http://x').searchParams.get('path')!] ?? null });
      const { changes } = JSON.parse(String(init.body)) as { changes: { path: string; text: string | null; expected: string | null }[] };
      const refused = changes.some((c) => (files[c.path] ?? null) !== c.expected && !(c.text === null && !(c.path in files)));
      posts.push(refused ? 409 : 200);
      if (refused) return json({ error: 'changed' }, 409);
      for (const c of changes) if (c.text === null) delete files[c.path]; else files[c.path] = c.text;
      return json({ ok: true });
    });
    const adapter = createRemoteAdapter({ repo: 'r', csrf: 'c', mcpUrl: 'http://x', mode: 'cloud' });
    const save = (path: string, text: string, expected: string | null) => adapter.batch!([{ path, text, expected }]);
    return { files, posts, adapter, save };
  }
  const board = (...notes: [string, string][]) => JSON.stringify({ cards: notes.map(([id, text]) => ({ id, text })) });
  const notes = (text: string) => Object.fromEntries((JSON.parse(text) as { cards: { id: string; text: string }[] }).cards.map((c) => [c.id, c.text]));

  it('goes back to one request per save after a merge, without writing the merge away', async () => {
    const host = cloud({ 'board.json': board(['a', '1']) });
    await host.adapter.read('board.json');
    host.files['board.json'] = board(['a', '1'], ['b', 'theirs']);
    await host.save('board.json', board(['a', '2']), board(['a', '1']));
    host.posts.length = 0;
    await host.save('board.json', board(['a', '3']), board(['a', '2']));
    await host.save('board.json', board(['a', '4']), board(['a', '3']));
    expect(host.posts).toEqual([200, 200]);
    expect(notes(host.files['board.json']!)).toEqual({ a: '4', b: 'theirs' });
  });

  it('keeps the stored text when both changed it, says so, and still saves the other files', async () => {
    const host = cloud({ 'diagrams/a.strukt.json': board(['a', 'start']) });
    await host.adapter.read('diagrams/a.strukt.json');
    host.files['diagrams/a.strukt.json'] = board(['a', 'theirs']);
    const save = () => host.adapter.batch!([{ path: 'diagrams/a.strukt.json', text: board(['a', 'mine']), expected: board(['a', 'start']) }, { path: 'sketches/s.excalidraw', text: '{}', expected: null }]);
    await expect(save()).rejects.toBeInstanceOf(StorageConflict);
    await expect(save()).rejects.toBeInstanceOf(StorageConflict);
    expect(notes(host.files['diagrams/a.strukt.json']!)).toEqual({ a: 'theirs' });
    expect(host.files['sketches/s.excalidraw']).toBe('{}');
  });

  it('never merges into a file another tab created under the same name', async () => {
    const host = cloud({ 'sketches/s.excalidraw': '{"elements":[{"id":"theirs"}]}' });
    await expect(host.save('sketches/s.excalidraw', '{"elements":[{"id":"mine"}]}', null)).rejects.toBeInstanceOf(StorageConflict);
    expect(host.files['sketches/s.excalidraw']).toContain('theirs');
    expect(host.files['sketches/s.excalidraw']).not.toContain('mine');
  });
});

describe('two guests of the local host saving the board', () => {
  it('keeps what both added', async () => {
    let held = JSON.stringify({ cards: [] as { id: string }[] });
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return json({ text: held });
      const body = JSON.parse(String(init.body)) as { text: string; expected: string | null };
      if (body.expected !== held) return json({ error: 'conflito' }, 409);
      held = body.text;
      return json({ ok: true, revision: 1 });
    });
    const cris = createRemoteAdapter({ repo: 'r', csrf: 'c', mcpUrl: 'http://x', mode: 'lan' });
    await cris.read('board.json');
    held = JSON.stringify({ cards: [{ id: 'do-ana' }] });
    await cris.write('board.json', JSON.stringify({ cards: [{ id: 'do-cris' }] }));
    expect((JSON.parse(held) as { cards: { id: string }[] }).cards.map((card) => card.id).sort()).toEqual(['do-ana', 'do-cris']);
  });
});

it.each(['lan', 'cloud'] as const)('two people changing one sketch element never stop the save (%s)', async (mode) => {
  const scene = (...elements: [string, number][]) => JSON.stringify({ elements: elements.map(([id, version]) => ({ id, version })) });
  const path = 'sketches/s.excalidraw';
  let held = scene(['a', 1]);
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return json({ text: held });
    const body = JSON.parse(String(init.body)) as { text?: string; expected?: string; changes?: { text: string; expected: string }[] };
    const change = body.changes?.[0] ?? (body as { text: string; expected: string });
    if (change.expected !== held) return json({ error: 'conflito' }, 409);
    held = change.text;
    return json({ ok: true, revision: 1 });
  });
  const cris = createRemoteAdapter({ repo: 'r', csrf: 'c', mcpUrl: 'http://x', mode });
  await cris.read(path);
  const save = (text: string, expected: string) => mode === 'cloud' ? cris.batch!([{ path, text, expected }]) : cris.write(path, text);
  held = scene(['a', 3], ['ana', 1]);
  await save(scene(['a', 2], ['cris', 1]), scene(['a', 1]));
  await save(scene(['a', 2], ['cris', 2]), scene(['a', 2], ['cris', 1]));
  expect((JSON.parse(held) as { elements: { id: string; version: number }[] }).elements.map((e) => [e.id, e.version])).toEqual([['a', 3], ['ana', 1], ['cris', 2]]);
});

describe('a shared workspace read again', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a read given up on does not refuse the save after the one that was on its way', async () => {
    const disk = new Map<string, string>();
    let gate: Promise<void> | null = null, open = () => {};
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const query = new URL(url, 'http://x').searchParams;
      if (init?.method === 'POST') {
        if (gate) await gate;
        const body = JSON.parse(String(init.body)) as { path: string; text?: string; expected?: string | null; remove?: boolean };
        if (body.expected !== undefined && (disk.get(body.path) ?? null) !== body.expected) return json({ error: 'Arquivo alterado fora da sessão.' }, 409);
        if (body.remove) disk.delete(body.path); else disk.set(body.path, body.text!);
        return json({ ok: true });
      }
      if (query.has('path')) return json({ text: disk.get(query.get('path')!) ?? null });
      return json({ files: [...disk.keys()], contents: Object.fromEntries(disk) });
    });
    const diagram = createDiagramStore();
    const workspace = createWorkspace(diagram, { saveDelay: 5 });
    await workspace.open(createRemoteAdapter({ repo: 'r', csrf: 'c', mcpUrl: 'http://x', mode: 'lan' }), () => newWorkspace('Loja', { title: 'V', snapshot: diagram.getState() }));
    const slug = await workspace.create('doc', 'Base');
    await workspace.flush();
    const wait = () => new Promise((done) => setTimeout(done, 30));
    gate = new Promise<void>((done) => { open = () => { gate = null; done(); }; });
    workspace.setDoc(slug, 'um');
    const flushing = workspace.flush();
    await wait();
    const off = workspace.onBeforeSwitch(async () => { open(); await wait(); throw new Error('not now'); });
    setTimeout(() => open(), 60);
    await expect(workspace.reload()).rejects.toThrow('not now');
    off();
    await flushing;
    workspace.setDoc(slug, 'dois');
    await workspace.flush();
    expect(workspace.store.getState().saveError).toBeNull();
    expect(disk.get(`docs/${slug}.md`)).toBe('dois');
  });

  it.each(['lan', 'cloud'] as const)('what this tab saves in the middle of the read is not taken for a change from outside (%s)', async (mode) => {
    const disk = new Map<string, string>();
    type Change = { path: string; text: string | null; expected?: string | null };
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const query = new URL(url, 'http://x').searchParams;
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Change & { changes?: Change[]; remove?: boolean };
        const changes = body.changes ?? [{ ...body, text: body.remove ? null : body.text }];
        if (changes.some((c) => c.expected !== undefined && (disk.get(c.path) ?? null) !== c.expected)) return json({ error: 'Arquivo alterado fora da sessão.' }, 409);
        for (const c of changes) if (c.text === null) disk.delete(c.path); else disk.set(c.path, c.text);
        return json({ ok: true });
      }
      if (query.has('path')) return json({ text: disk.get(query.get('path')!) ?? null });
      return json({ files: [...disk.keys()], contents: Object.fromEntries(disk) });
    });
    const diagram = createDiagramStore();
    const workspace = createWorkspace(diagram, { saveDelay: 5 });
    await workspace.open(createRemoteAdapter({ repo: 'r', csrf: 'c', mcpUrl: 'http://x', mode }), () => newWorkspace('Loja', { title: 'V', snapshot: diagram.getState() }));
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
  });
});
