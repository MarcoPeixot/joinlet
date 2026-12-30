import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { COLLAB_ERROR, COLLAB_PROJECTED, COLLAB_UPDATE, collaborationPacket, createCollaborationRooms } from './collaborationRoom';
import { collaborationRoomName, createCollaborationStore } from './collaborationStore';
import type { PersistedCollaborationRoom } from './collaborationStore';
import { printManifest } from './manifest';
import { createMemoryAdapter } from './storage';
import type { StorageAdapter } from './storage';
import { addItem, newWorkspace } from './workspace';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const FILE = 'docs/nota.md';
const ROOM = collaborationRoomName('w', 'doc:nota');

async function host(wrap: (disk: StorageAdapter) => StorageAdapter & { flush?: () => Promise<unknown> }) {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const disk = createMemoryAdapter({});
  const data = addItem(newWorkspace('w'), 'doc', 'Nota', 'inicio\n').data;
  await disk.write('strukt.json', printManifest(data.manifest));
  await disk.write(FILE, 'inicio\n');
  const records = new Map<string, PersistedCollaborationRoom>();
  /** `stale`: the files are written but the database keeps the older baseline, as the previous version left it. */
  const database = { stale: false };
  /** A new store over the same files and database: the server started again. */
  const start = async (adapter = wrap(disk)) => {
    const errors: string[] = [];
    const rooms: ReturnType<typeof createCollaborationRooms> = createCollaborationRooms(createCollaborationStore({
      adapter: async () => adapter,
      persistence: {
        load: async (name) => records.get(name) ?? null,
        append: async (name, update) => { records.get(name)!.updates.push(update); },
        replace: async (name, state, baseline) => { records.set(name, { updates: [state], baseline }); },
        baseline: async (name, baseline) => { if (!database.stale) records.get(name)!.baseline = baseline; },
      },
      onError: (_room, error) => { errors.push(String(error)); },
      onProjected: () => void rooms.projected(ROOM),
      delayMs: 100,
    }));
    const doc = new Y.Doc(), got: number[] = [];
    const peer = {
      id: 'p', close: () => {},
      send: (packet: Uint8Array) => { got.push(packet[0]!); if (packet[0] === COLLAB_UPDATE) Y.applyUpdate(doc, packet.subarray(1)); },
    };
    await rooms.join(ROOM, peer);
    const screen = () => doc.getText('content').toString();
    const type = async (text: string, wait = 3_000) => {
      const vector = Y.encodeStateVector(doc);
      doc.getText('content').insert(screen().length, text);
      await rooms.receive(ROOM, peer, collaborationPacket(COLLAB_UPDATE, Y.encodeStateAsUpdate(doc, vector)));
      await vi.advanceTimersByTimeAsync(wait);
    };
    /** Rewrites `word`; the server stops before writing it anywhere but the database. */
    const rewrite = async (word: string, by: string) => {
      const vector = Y.encodeStateVector(doc), at = screen().indexOf(word);
      doc.transact(() => { doc.getText('content').delete(at, word.length); doc.getText('content').insert(at, by); });
      await rooms.receive(ROOM, peer, collaborationPacket(COLLAB_UPDATE, Y.encodeStateAsUpdate(doc, vector)));
    };
    return { rooms, type, rewrite, screen, got, errors };
  };
  return { disk, database, start, file: () => disk.read(FILE) };
}

const TYPED = 'inicio\nAAA BBB CCC ';
const noContext = (disk: StorageAdapter): StorageAdapter => ({
  ...disk,
  write: async (path, text) => { if (path.startsWith('context/')) throw new Error('Workspace file is invalid or too large.'); return disk.write(path, text); },
});

describe('a save that fails after the files were written', () => {
  it('types each thing once when the context does not fit, and says it was saved', async () => {
    const { start, file } = await host(noContext);
    const first = await start();
    await first.type('AAA '); await first.type('BBB '); await first.type('CCC ');
    expect(await file()).toBe(TYPED);
    expect(first.screen()).toBe(TYPED);
    expect(first.got).toContain(COLLAB_PROJECTED);
    expect(first.got).not.toContain(COLLAB_ERROR);
    expect(first.errors).toEqual([]);
    await first.rooms.shutdown();
    const again = await start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(again.screen()).toBe(TYPED);
    expect(await file()).toBe(TYPED);
  });

  it('does not type again when a flushing host stores the files and then fails to answer', async () => {
    // GitHub: the commit landed, the response was lost.
    const { start, file } = await host((disk) => ({ ...disk, flush: async () => { throw new Error('network'); } }));
    const first = await start();
    await first.type('AAA ', 25_000); await first.type('BBB ', 25_000); await first.type('CCC ', 25_000);
    expect(await file()).toBe(TYPED);
    expect(first.screen()).toBe(TYPED);
  });

  it('does not type again when the server is killed while the context is being generated', async () => {
    let hang = false, written = false;
    const { disk, start, file } = await host((files) => ({
      ...files,
      write: async (path, text) => { await files.write(path, text); written ||= path === FILE; },
      // The context generator is the first to read the manifest once the file is on disk.
      read: async (path) => { if (written && path === 'strukt.json') { hang = true; return new Promise<never>(() => {}); } return files.read(path); },
    }));
    const first = await start();
    await first.type('AAA ');
    expect(hang).toBe(true);
    await first.type('BBB CCC ');
    const again = await start(disk);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(again.screen()).toBe(TYPED);
    expect(await file()).toBe(TYPED);
  });
});

describe('a room whose host stopped with the file and the database apart', () => {
  /** The host dies with 'AAA ' in the file and 'BBB ' only in the database; `after` then changes the file. */
  async function killed({ stale = false, after }: { stale?: boolean; after?: string } = {}) {
    const { disk, database, start } = await host((files) => files);
    const first = await start();
    database.stale = stale;
    await first.type('AAA ');
    await first.type('BBB ', 0);
    vi.clearAllTimers();
    database.stale = false;
    if (after !== undefined) await disk.write(FILE, after);
    const again = await start(disk);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await disk.read(FILE)).toBe(again.screen());
    return again.screen();
  }

  it('keeps the newer database text when the file is one the room wrote, typing nothing twice', async () => {
    expect(await killed({ stale: true })).toBe('inicio\nAAA BBB ');
  });

  it('takes a line added outside and the typing on another, nothing twice and no heading', async () => {
    expect(await killed({ after: 'agente\ninicio\nAAA ' })).toBe('agente\ninicio\nAAA BBB ');
  });

  it('keeps both of what was added at the same point, without a warning', async () => {
    expect(await killed({ after: 'inicio\nAAA ZZZ ' })).toBe('inicio\nAAA BBB ZZZ ');
  });

  it('keeps both texts of a stretch both sides rewrote, with a warning', async () => {
    const { disk, start } = await host((files) => files);
    const first = await start();
    await first.rewrite('inicio', 'da sala');
    vi.clearAllTimers();
    await disk.write(FILE, 'de fora\n');
    const text = (await start(disk)).screen();
    for (const piece of ['da sala', 'de fora', 'Aviso do Joinlet']) expect(text.split(piece)).toHaveLength(2);
  });
});
