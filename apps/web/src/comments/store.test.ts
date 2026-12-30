import { StorageConflict, StorageRefused, commentsPath, createMemoryAdapter, parseComments, printComments } from '@strukt/workspace';
import type { StorageAdapter } from '@strukt/workspace';
import { describe, expect, it, vi } from 'vitest';
import type { Who } from './identity';
import { createOutbox } from './outbox';
import { identifyNavigation } from '../workspace/navigation';
import { createCommentsStore } from './store';
import type { CommentTarget, CommentsDeps } from './store';

const ANA: Who = { name: 'Ana Souza', color: '#3972dc', cid: 'aaaaaaaaaaaa', owner: 'i:ana', moderator: true, canWrite: true, named: true };
const BIA: Who = { name: 'Bia', color: '#c75c8f', cid: 'bbbbbbbbbbbb', owner: 'i:bia', moderator: false, canWrite: true, named: true };
const VERA: Who = { name: 'Vera', color: '#319b77', cid: 'cccccccccccc', owner: 'i:vera', moderator: false, canWrite: false, named: true };
const MAPA: CommentTarget = { kind: 'diagram', slug: 'mapa' };
const PATH = commentsPath('diagram', 'mapa');
const node = (id = 'API'): { type: 'node'; id: string } => ({ type: 'node', id });

/** What the host's REST surface does for a guest: a write names the text it read, and loses if the file changed since. */
function checking(shared: StorageAdapter, hook?: () => Promise<void>): StorageAdapter {
  const baseline = new Map<string, string | null>();
  return {
    ...shared,
    read: async (path) => { const text = await shared.read(path); baseline.set(path, text); return text; },
    write: async (path, text) => {
      await hook?.();
      if ((await shared.read(path)) !== (baseline.get(path) ?? null)) throw new StorageConflict('Arquivo alterado fora da sessão.');
      await shared.write(path, text);
    },
  };
}

function setup(adapter: StorageAdapter | null, who: Who, extra: Partial<CommentsDeps> = {}) {
  let clock = 1_000_000;
  let serial = 0;
  const ticks: Array<{ ms: number; fn: () => void; live: boolean }> = [];
  const notes: string[] = [];
  const seen = new Map<string, number>();
  const deps: CommentsDeps = {
    adapter: () => adapter, who: () => who, now: () => ++clock, newId: () => `${who.cid.slice(0, 2)}${++serial}x`, notify: (message) => void notes.push(message),
    every: (ms, fn) => { const entry = { ms, fn, live: true }; ticks.push(entry); return () => { entry.live = false; }; },
    seen: { get: (key) => seen.get(key) ?? 0, set: (key, at) => void seen.set(key, at) },
    names: () => ['Ana Souza', 'Bia', 'Vera'],
    ...extra,
  };
  const comments = createCommentsStore(deps);
  const tick = async (ms: number) => { for (const entry of ticks.filter((e) => e.live && e.ms === ms)) entry.fn(); await new Promise((resolve) => setTimeout(resolve, 5)); };
  return { comments, state: () => comments.store.getState(), notes, seen, tick, ticks, advance: (ms: number) => { clock += ms; } };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('opening an item', () => {
  it('loads what is in the file, and an item without comments is simply empty', async () => {
    const adapter = createMemoryAdapter();
    const first = setup(adapter, ANA);
    first.comments.attach(MAPA);
    await settled();
    expect(first.state()).toMatchObject({ loaded: true, broken: null, error: null });
    expect(first.state().file.threads).toEqual([]);
    await first.comments.createThread(node(), 'Sobre a API');
    const second = setup(adapter, BIA);
    second.comments.attach(MAPA);
    await settled();
    expect(second.state().file.threads.map((t) => t.messages[0]!.text)).toEqual(['Sobre a API']);
  });

  it('reports a broken file and refuses to write over it', async () => {
    const adapter = createMemoryAdapter({ [PATH]: '<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> x\n' });
    const { comments, state, notes } = setup(adapter, ANA);
    comments.attach(MAPA);
    await settled();
    expect(state().broken).toMatch(/JSON/);
    expect(await comments.createThread(node(), 'oi')).toBe(false);
    expect(notes[0]).toMatch(/Corrija ou apague/);
    expect(await adapter.read(PATH)).toContain('<<<<<<<');
  });

  it('switching item forgets the last one, and a late answer for it is dropped', async () => {
    const adapter = createMemoryAdapter();
    const slow = { ...adapter, read: vi.fn(async (path: string) => { if (path.endsWith('diagram-mapa.json')) await new Promise((resolve) => setTimeout(resolve, 40)); return adapter.read(path); }) };
    await adapter.write(commentsPath('diagram', 'mapa'), printComments({ version: 1, threads: [{ id: 't1', anchor: node(), by: 'i:ana', created: 1, status: 'open', statusAt: 1, messages: [{ id: 'm1', owner: 'i:ana', author: { name: 'Ana Souza', color: '#3972dc' }, text: 'do mapa', at: 1 }] }] }));
    const { comments, state } = setup(slow, ANA);
    comments.attach(MAPA);
    comments.attach({ kind: 'diagram', slug: 'outro' });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(state().target).toEqual({ kind: 'diagram', slug: 'outro' });
    expect(state().file.threads).toEqual([]);
  });
});

describe('writing', () => {
  it('shows a new conversation at once and has it in the file when it resolves', async () => {
    const adapter = createMemoryAdapter();
    const { comments, state } = setup(adapter, ANA);
    comments.attach(MAPA);
    await settled();
    const done = comments.createThread(node('API'), 'Esse serviço fala com @Bia?');
    expect(state().file.threads).toHaveLength(1);
    expect(await done).toBe(true);
    const thread = state().file.threads[0]!;
    expect(thread).toMatchObject({ anchor: node('API'), by: 'i:ana', status: 'open' });
    expect(thread.messages[0]).toMatchObject({ owner: 'i:ana', author: { name: 'Ana Souza', color: '#3972dc' }, mentions: ['Bia'], text: 'Esse serviço fala com @Bia?' });
    expect(state().active).toBe(thread.id);
    expect(parseComments(await adapter.read(PATH), 'diagram').file.threads).toHaveLength(1);
  });

  it('reply, edit, resolve, reopen and delete reach the file', async () => {
    const adapter = createMemoryAdapter();
    const { comments, state } = setup(adapter, ANA);
    comments.attach(MAPA);
    await settled();
    await comments.createThread(node(), 'Primeira');
    const id = state().file.threads[0]!.id;
    expect(await comments.reply(id, 'Segunda')).toBe(true);
    const reply = state().file.threads[0]!.messages[1]!;
    expect(await comments.edit(id, reply.id, 'Segunda corrigida @Vera')).toBe(true);
    expect(await comments.setStatus(id, 'resolved')).toBe(true);
    let disk = parseComments(await adapter.read(PATH), 'diagram').file.threads[0]!;
    expect(disk).toMatchObject({ status: 'resolved', statusBy: { name: 'Ana Souza' } });
    expect(disk.messages[1]).toMatchObject({ text: 'Segunda corrigida @Vera', mentions: ['Vera'] });
    expect(await comments.setStatus(id, 'open')).toBe(true);
    expect(await comments.remove(id, reply.id)).toBe(true);
    disk = parseComments(await adapter.read(PATH), 'diagram').file.threads[0]!;
    expect(disk.status).toBe('open');
    expect(disk.messages[1]).toMatchObject({ text: '', deleted: expect.any(Number) });
    expect(await comments.deleteThread(id)).toBe(true);
    expect(state().file.threads[0]!.deleted).toBeDefined();
    expect(await adapter.read(PATH)).not.toContain('Primeira');
  });

  it('takes the change back and keeps the error when the write fails', async () => {
    const adapter = createMemoryAdapter();
    const failing: StorageAdapter = { ...adapter, write: async () => { throw new Error('Este convite só pode comentar.'); } };
    const { comments, state, notes } = setup(failing, ANA);
    comments.attach(MAPA);
    await settled();
    const done = comments.createThread(node(), 'não vai');
    expect(state().file.threads).toHaveLength(1);
    expect(await done).toBe(false);
    expect(state().file.threads).toEqual([]);
    expect(state().error).toMatch(/só pode comentar/);
    expect(notes[0]).toMatch(/Não foi possível salvar/);
    expect(state().draft).toBeNull();
  });

  it('refuses at once what the rules forbid: an empty comment, someone else\'s message, a read-only link', async () => {
    const adapter = createMemoryAdapter();
    const ana = setup(adapter, ANA);
    ana.comments.attach(MAPA);
    await settled();
    expect(await ana.comments.createThread(node(), '   ')).toBe(false);
    expect(ana.notes[0]).toMatch(/Escreva/);
    await ana.comments.createThread(node(), 'da Ana');
    const thread = ana.state().file.threads[0]!;
    const bia = setup(adapter, BIA);
    bia.comments.attach(MAPA);
    await settled();
    expect(await bia.comments.edit(thread.id, thread.messages[0]!.id, 'forjado')).toBe(false);
    expect(await bia.comments.remove(thread.id, thread.messages[0]!.id)).toBe(false);
    expect(await bia.comments.deleteThread(thread.id)).toBe(false);
    expect(bia.notes.join(' ')).toMatch(/próprios comentários/);
    // A moderator may.
    expect(await ana.comments.edit(thread.id, thread.messages[0]!.id, 'da Ana, corrigido')).toBe(true);
    const vera = setup(adapter, VERA);
    vera.comments.attach(MAPA);
    await settled();
    expect(await vera.comments.reply(thread.id, 'oi')).toBe(false);
    expect(vera.notes[0]).toMatch(/só permite ver/);
    expect(parseComments(await adapter.read(PATH), 'diagram').file.threads[0]!.messages).toHaveLength(1);
  });

  it('keeps the draft until the first message is in', async () => {
    const adapter = createMemoryAdapter();
    const { comments, state } = setup(adapter, ANA);
    comments.attach(MAPA);
    await settled();
    comments.startDraft({ type: 'point', x: 10, y: 20 });
    expect(state().draft).toEqual({ anchor: { type: 'point', x: 10, y: 20 } });
    comments.cancelDraft();
    expect(state().draft).toBeNull();
    comments.startDraft({ type: 'point', x: 10, y: 20 });
    await comments.createThread({ type: 'point', x: 10, y: 20 }, 'aqui');
    expect(state().draft).toBeNull();
    expect(state().file.threads[0]!.anchor).toEqual({ type: 'point', x: 10, y: 20 });
  });
});

describe('two people at once', () => {
  it('see each other\'s comments within a poll, and keep both when they write at the same moment', async () => {
    const shared = createMemoryAdapter();
    let race: (() => Promise<void>) | null = null;
    const ana = setup(checking(shared, async () => { const run = race; race = null; await run?.(); }), ANA);
    const bia = setup(checking(shared), BIA);
    ana.comments.attach(MAPA);
    bia.comments.attach(MAPA);
    await settled();
    // Bia's comment lands between Ana's read and Ana's write.
    race = async () => { await bia.comments.createThread(node('DB'), 'Da Bia'); };
    await ana.comments.createThread(node('API'), 'Da Ana');
    expect(parseComments(await shared.read(PATH), 'diagram').file.threads.map((t) => t.messages[0]!.text).sort()).toEqual(['Da Ana', 'Da Bia']);
    // Neither sees the other's until the next poll; after it, both see both.
    await bia.tick(3000);
    await ana.tick(3000);
    for (const person of [ana, bia]) expect(person.state().file.threads.map((t) => t.messages[0]!.text).sort()).toEqual(['Da Ana', 'Da Bia']);
    expect(ana.state().file).toEqual(bia.state().file);
  });

  it('a resolution travels to the other screen, and a reopened thread too', async () => {
    const shared = createMemoryAdapter();
    const ana = setup(checking(shared), ANA);
    const bia = setup(checking(shared), BIA);
    ana.comments.attach(MAPA);
    bia.comments.attach(MAPA);
    await settled();
    await ana.comments.createThread(node(), 'Pergunta');
    await bia.tick(3000);
    const id = bia.state().file.threads[0]!.id;
    await bia.comments.setStatus(id, 'resolved');
    await ana.tick(3000);
    expect(ana.state().file.threads[0]!.status).toBe('resolved');
    await ana.comments.setStatus(id, 'open');
    await bia.tick(3000);
    expect(bia.state().file.threads[0]!.status).toBe('open');
  });

  it('does not touch the screen when a poll finds nothing new', async () => {
    const adapter = createMemoryAdapter();
    const { comments, state, tick } = setup(adapter, ANA);
    comments.attach(MAPA);
    await settled();
    await comments.createThread(node(), 'oi');
    const before = state().file;
    await tick(3000);
    expect(state().file).toBe(before);
  });

  it('does not poll while the tab is hidden, and stops polling after it is detached', async () => {
    const adapter = createMemoryAdapter();
    let visible = true;
    const read = vi.spyOn(adapter, 'read');
    const { comments, tick } = setup(adapter, ANA, { visible: () => visible });
    comments.attach(MAPA);
    await settled();
    read.mockClear();
    visible = false;
    await tick(3000);
    expect(read).not.toHaveBeenCalled();
    visible = true;
    await tick(3000);
    expect(read).toHaveBeenCalledTimes(1);
    comments.detach();
    read.mockClear();
    await tick(3000);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('mentions for you', () => {
  async function room() {
    const adapter = createMemoryAdapter();
    const bia = setup(adapter, BIA);
    bia.comments.attach(MAPA);
    await settled();
    await bia.comments.createThread(node(), 'Ana Souza, olha @Ana Souza');
    await bia.comments.createThread(node('DB'), 'Sem menção');
    const docs = setup(adapter, BIA);
    docs.comments.attach({ kind: 'doc', slug: 'adr' });
    await settled();
    await docs.comments.createThread({ type: 'text', quote: 'x', prefix: '', suffix: '', from: 0 }, 'Outro item, @Ana Souza');
    return adapter;
  }

  it('counts, in the other items too, the open conversations that mention you, and what is new since you looked', async () => {
    const adapter = await room();
    const ana = setup(adapter, ANA);
    ana.comments.attach(MAPA);
    await settled();
    expect(ana.state().summary).toEqual({ 'diagram:mapa': { open: 2, mentions: 1, fresh: 1 }, 'doc:adr': { open: 1, mentions: 1, fresh: 1 } });
    ana.comments.markSeen();
    await ana.comments.scan();
    expect(ana.state().summary['diagram:mapa']).toEqual({ open: 2, mentions: 1, fresh: 0 });
    expect(ana.state().summary['doc:adr']!.fresh).toBe(1);
    expect(ana.state().seenAt).toBeGreaterThan(0);
    expect(ana.seen.has('diagram:mapa')).toBe(true);
  });

  it('nobody is told about their own mention of themselves', async () => {
    const adapter = await room();
    const bia = setup(adapter, BIA);
    bia.comments.attach(MAPA);
    await settled();
    expect(Object.values(bia.state().summary).map((entry) => entry.mentions)).toEqual([0, 0]);
  });
});

describe('a reload before the comment was written', () => {
  const kept = (adapter: StorageAdapter, storage: Storage) => {
    const outbox = createOutbox(() => adapter, () => storage, () => ANA.owner);
    return outbox.list(outbox.slot(MAPA)!);
  };
  const memory = (): Storage => {
    const items = new Map<string, string>();
    return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k) } as Storage;
  };
  const open = (adapter: StorageAdapter, storage: Storage) => {
    const session = setup(adapter, ANA, { outbox: createOutbox(() => adapter, () => storage, () => ANA.owner) });
    session.comments.attach(MAPA);
    return session;
  };

  it('sends it again when the item is opened, once, and then forgets it', async () => {
    const files = createMemoryAdapter();
    const storage = memory();
    // The page that goes away: its write never finishes.
    const stuck = identifyNavigation({ ...files, write: () => new Promise<void>(() => {}) }, 'w1');
    const before = open(stuck, storage);
    await settled();
    void before.comments.createThread(node(), 'Sobre a API');
    await settled();
    expect(await files.read(PATH)).toBeNull();

    const after = open(identifyNavigation({ ...files }, 'w1'), storage);
    await settled();
    expect(parseComments(await files.read(PATH), 'diagram').file.threads.map((t) => t.messages[0]!.text)).toEqual(['Sobre a API']);
    expect(after.state().file.threads).toHaveLength(1);
    expect(kept(stuck, storage)).toEqual([]);
  });

  it('never carries it to another workspace', async () => {
    const files = createMemoryAdapter();
    const storage = memory();
    const before = open(identifyNavigation({ ...files, write: () => new Promise<void>(() => {}) }, 'w1'), storage);
    await settled();
    void before.comments.createThread(node(), 'Só do primeiro');
    const other = createMemoryAdapter();
    open(identifyNavigation(other, 'w2'), storage);
    await settled();
    expect(await other.read(PATH)).toBeNull();
  });

  /** A workspace whose writes fail with `down.error` while it is set. */
  const flaky = (files: StorageAdapter) => {
    const down: { error: Error | null } = { error: null };
    const adapter = identifyNavigation({ ...files, write: async (path: string, text: string) => { if (down.error) throw down.error; await files.write(path, text); } }, 'w1');
    return { adapter, down };
  };
  const texts = async (files: StorageAdapter) => parseComments(await files.read(PATH), 'diagram').file.threads.flatMap((t) => t.messages.map((m) => m.text));

  it('keeps the copy when there was no answer, and drops it when the host refuses for good', async () => {
    const files = createMemoryAdapter();
    const storage = memory();
    const { adapter, down } = flaky(files);
    const first = open(adapter, storage);
    await settled();
    for (const error of [new TypeError('Failed to fetch'), new Error('503')]) {
      down.error = error;
      expect(await first.comments.createThread(node(error.name), error.name)).toBe(false);
    }
    down.error = new StorageRefused('Este convite só pode acrescentar.');
    expect(await first.comments.createThread(node('x'), 'recusado')).toBe(false);
    // Opened again while still down: the failed resend keeps the copies too.
    down.error = new TypeError('Failed to fetch');
    open(adapter, storage);
    await settled();
    expect(kept(adapter, storage)).toHaveLength(2);
    down.error = null;
    open(adapter, storage);
    await settled();
    expect(await texts(files)).toEqual(['TypeError', 'Error']);
    expect(kept(adapter, storage)).toEqual([]);
  });

  it('keeps a resend that fails after the person moved to another item', async () => {
    const files = createMemoryAdapter();
    const storage = memory();
    let fail = () => {};
    const adapter = identifyNavigation({ ...files, write: () => new Promise<void>((_, reject) => { fail = () => reject(new TypeError('abort')); }) }, 'w1');
    const first = open(adapter, storage);
    await settled();
    void first.comments.createThread(node(), 'Sobre a API');
    await settled();
    first.comments.attach({ kind: 'doc', slug: 'notas' });
    fail();
    await settled();
    expect(kept(adapter, storage)).toHaveLength(1);
  });

  it('is only seen and sent by the person who wrote it', async () => {
    const files = createMemoryAdapter();
    const storage = memory();
    const { adapter, down } = flaky(files);
    const as = (who: Who) => {
      const session = setup(adapter, who, { outbox: createOutbox(() => adapter, () => storage, () => who.owner) });
      session.comments.attach(MAPA);
      return session;
    };
    const ana = as(ANA);
    await settled();
    down.error = new TypeError('Failed to fetch');
    await ana.comments.createThread(node(), 'Da Ana');
    down.error = null;
    const bia = as(BIA);
    await settled();
    expect(await files.read(PATH)).toBeNull();
    expect(bia.state().file.threads).toEqual([]);
    as(ANA);
    await settled();
    expect(await texts(files)).toEqual(['Da Ana']);
  });

  it('never writes twice what is sent again from the box, or after a reload', async () => {
    const files = createMemoryAdapter();
    const storage = memory();
    let down = true;
    const adapter = identifyNavigation({ ...files, write: async (path: string, text: string) => { if (down) throw new TypeError('Failed to fetch'); await files.write(path, text); } }, 'w1');
    const session = open(adapter, storage);
    await settled();
    expect(await session.comments.createThread(node(), 'Primeira versão')).toBe(false);
    expect(await session.comments.createThread(node(), 'Primeira versão')).toBe(false);
    expect(kept(adapter, storage)).toHaveLength(1);
    down = false;
    expect(await session.comments.createThread(node(), 'Com um acerto')).toBe(true);
    expect(await texts(files)).toEqual(['Com um acerto']);
    open(adapter, storage);
    await settled();
    expect(await texts(files)).toEqual(['Com um acerto']);

    // A reply, sent again from a new box after a reload, with the same words.
    const id = session.state().file.threads[0]!.id;
    down = true;
    await session.comments.reply(id, 'Resposta');
    const after = open(adapter, storage);
    await settled();
    down = false;
    after.comments.open(id);
    await after.comments.reply(id, 'Resposta');
    expect(await texts(files)).toEqual(['Com um acerto', 'Resposta']);
  });

  /** Writes reach the file, but no answer comes back while `down`. */
  const unanswered = (files: StorageAdapter) => {
    const down = { is: true };
    const adapter = identifyNavigation({ ...files, write: async (path: string, text: string) => { await files.write(path, text); if (down.is) throw new TypeError('Failed to fetch'); } }, 'w1');
    return { adapter, down };
  };

  it('never turns what may be published into an edit of something else', async () => {
    const files = createMemoryAdapter();
    const { adapter, down } = unanswered(files);
    const session = open(adapter, memory());
    await settled();
    await session.comments.createThread(node(), 'Primeiro assunto', 'box');
    down.is = false;
    expect(await session.comments.createThread(node(), 'Outro assunto', 'box')).toBe(true);
    expect(await texts(files)).toEqual(['Primeiro assunto', 'Outro assunto']);
  });

  it('tells the box when what it sent is found in the file, and then keeps nothing', async () => {
    const files = createMemoryAdapter();
    const storage = memory();
    const { adapter } = unanswered(files);
    const session = open(adapter, storage);
    await settled();
    expect(await session.comments.createThread(node(), 'Chegou', 'box')).toBe(false);
    await settled();
    expect(session.state().arrived).toEqual({ box: 'Chegou' });
    expect(kept(adapter, storage)).toEqual([]);
  });

  it('gives up what a box could not send when the box is emptied, and only that', async () => {
    const files = createMemoryAdapter();
    const storage = memory();
    const { adapter, down } = flaky(files);
    const session = open(adapter, storage);
    await settled();
    down.error = new TypeError('Failed to fetch');
    await session.comments.createThread(node('a'), 'fica', 'one');
    await session.comments.createThread(node('b'), 'desisti', 'two');
    session.comments.discard('two');
    down.error = null;
    open(adapter, storage);
    await settled();
    expect(await texts(files)).toEqual(['fica']);
  });

  it.each([['drops', true], ['sends', false]])('%s a kept removal of a conversation, depending on whether someone else answered since', async (_, answer) => {
    const files = createMemoryAdapter();
    const storage = memory();
    const { adapter, down } = flaky(files);
    const session = open(adapter, storage);
    await settled();
    await session.comments.createThread(node(), 'Conversa');
    const id = session.state().file.threads[0]!.id;
    down.error = new TypeError('Failed to fetch');
    await session.comments.deleteThread(id);
    if (answer) {
      const bia = setup(files, BIA);
      bia.comments.attach(MAPA);
      await settled();
      await bia.comments.reply(id, 'Espera');
    }
    down.error = null;
    const again = open(adapter, storage);
    await settled();
    expect(parseComments(await files.read(PATH), 'diagram').file.threads[0]!.deleted !== undefined).toBe(!answer);
    expect(again.notes.some((note) => note.includes('não foi excluída'))).toBe(answer);
    expect(kept(adapter, storage)).toEqual([]);
  });

  it.each([['already published', false], ['still waiting', true]])('keeps the conversation the asker then answered, the answer %s', async (_, waiting) => {
    const files = createMemoryAdapter();
    const storage = memory();
    const { adapter, down } = flaky(files);
    const session = open(adapter, storage);
    await settled();
    await session.comments.createThread(node(), 'Conversa');
    const id = session.state().file.threads[0]!.id;
    down.error = new TypeError('Failed to fetch');
    await session.comments.deleteThread(id);
    if (!waiting) down.error = null;
    await session.comments.reply(id, 'Mudei de ideia');
    down.error = null;
    open(adapter, storage);
    await settled();
    const thread = parseComments(await files.read(PATH), 'diagram').file.threads[0]!;
    expect(thread.deleted).toBeUndefined();
    expect(thread.messages.map((m) => m.text)).toEqual(['Conversa', 'Mudei de ideia']);
    expect(kept(adapter, storage)).toEqual([]);
  });

  it('says that the kept copy gives way to what the box sends next', async () => {
    const { adapter, down } = flaky(createMemoryAdapter());
    const session = open(adapter, memory());
    await settled();
    down.error = new TypeError('Failed to fetch');
    await session.comments.createThread(node(), 'A');
    expect(session.notes.at(-1)).toContain('a menos que você apague o texto da caixa ou envie outro no lugar');
  });

  it.each([['a Cloud guest', 'g:abc', true], ['anyone else', 'u:1', false]])('tells %s how long the kept copy lasts', async (_, owner, limited) => {
    const { adapter, down } = flaky(createMemoryAdapter());
    const storage = memory();
    const session = setup(adapter, { ...ANA, owner }, { outbox: createOutbox(() => adapter, () => storage) });
    session.comments.attach(MAPA);
    await settled();
    down.error = new TypeError('Failed to fetch');
    await session.comments.createThread(node(), 'A');
    expect(session.notes.at(-1)!.includes('24 horas')).toBe(limited);
  });

  it('keeps a reply to a conversation that has not been written yet', async () => {
    const files = createMemoryAdapter();
    const storage = memory();
    let writes = 0;
    // Only the conversation's own write fails; the reply's finds no conversation and has nothing to write.
    const adapter = identifyNavigation({ ...files, write: async (path: string, text: string) => { if (++writes === 1) throw new TypeError('Failed to fetch'); await files.write(path, text); } }, 'w1');
    const session = open(adapter, storage);
    await settled();
    const started = session.comments.createThread(node(), 'Conversa');
    const id = session.state().file.threads[0]!.id;
    const replied = session.comments.reply(id, 'Resposta');
    await Promise.all([started, replied]);
    expect(kept(adapter, storage)).toHaveLength(2);
    open(adapter, storage);
    await settled();
    expect(await texts(files)).toEqual(['Conversa', 'Resposta']);
    expect(kept(adapter, storage)).toEqual([]);
  });
});
