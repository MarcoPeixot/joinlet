import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { COLLAB_SYNC, COLLAB_UPDATE, collaborationPacket, createCollaborationRooms } from './collaborationRoom';
import { collaborationRoomName, createCollaborationStore } from './collaborationStore';
import type { PersistedCollaborationRoom } from './collaborationStore';
import { printManifest } from './manifest';
import { createMemoryAdapter } from './storage';
import type { StorageAdapter } from './storage';
import { addItem, newWorkspace } from './workspace';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const FILE = 'docs/nota.md';
const ROOM = collaborationRoomName('w', 'doc:nota');

/** Which of the next operations fail. `answer`: GitHub took the commit and the response was lost. */
interface Faults { disk: boolean; append: boolean; baseline: boolean; commit: boolean; answer: boolean }
const healthy = (): Faults => ({ disk: false, append: false, baseline: false, commit: false, answer: false });

async function world(github: boolean) {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const files = createMemoryAdapter({});
  const data = addItem(newWorkspace('w'), 'doc', 'Nota', 'inicio\n').data;
  await files.write('strukt.json', printManifest(data.manifest));
  await files.write(FILE, 'inicio\n');
  const faults = healthy();
  const fail = (what: keyof Faults) => { if (faults[what]) throw new Error(what); };
  const records = new Map<string, PersistedCollaborationRoom>();

  /** A fresh one per save, like the GitHub adapter: writes are staged and `flush` commits them. */
  const adapter = (): StorageAdapter & { flush?: () => Promise<void> } => {
    const local: StorageAdapter = { ...files, write: async (path, text) => { fail('disk'); await files.write(path, text); } };
    if (!github) return local;
    const staged = new Map<string, string>(), seen = new Map<string, string | null>();
    return {
      ...local,
      read: async (path) => { if (staged.has(path)) return staged.get(path)!; const text = await files.read(path); seen.set(path, text); return text; },
      write: async (path, text) => { staged.set(path, text); },
      flush: async () => {
        fail('commit');
        for (const path of staged.keys()) if (seen.has(path) && await files.read(path) !== seen.get(path)) throw new Error('the branch moved');
        for (const [path, text] of staged) await files.write(path, text);
        fail('answer');
      },
    };
  };

  const start = () => createCollaborationRooms(createCollaborationStore({
    adapter: async () => adapter(),
    persistence: {
      load: async (name) => records.get(name) ?? null,
      append: async (name, update) => { fail('append'); records.get(name)!.updates.push(update); },
      replace: async (name, state, baseline) => { fail('append'); records.set(name, { updates: [state], baseline }); },
      baseline: async (name, baseline) => { fail('baseline'); records.get(name)!.baseline = baseline; },
    },
    delayMs: 100,
  }), () => {});
  let rooms = start(), serial = 0, connected = false;

  // The person's tab: it keeps its document across restarts and sends what the server lacks when it reconnects.
  const doc = new Y.Doc();
  const peer = {
    id: 'p',
    close: () => { connected = false; },
    send: (packet: Uint8Array) => {
      if (packet[0] === COLLAB_UPDATE) Y.applyUpdate(doc, packet.subarray(1));
      if (packet[0] === COLLAB_SYNC) serial++;
    },
  };
  let vector: Uint8Array | null = null;
  const connect = async () => {
    if (connected) return;
    const send = peer.send;
    peer.send = (packet) => { if (packet[0] === COLLAB_SYNC) vector = packet.slice(1); send(packet); };
    try { await rooms.join(ROOM, peer); connected = true; } finally { peer.send = send; }
    await rooms.receive(ROOM, peer, collaborationPacket(COLLAB_UPDATE, Y.encodeStateAsUpdate(doc, vector!)));
  };
  const screen = () => doc.getText('content').toString();

  return {
    faults, screen,
    file: async () => (await files.read(FILE))!,
    connected: () => connected,
    connect,
    async type(text: string) {
      const before = Y.encodeStateVector(doc);
      doc.getText('content').insert(screen().length, text);
      if (connected) await rooms.receive(ROOM, peer, collaborationPacket(COLLAB_UPDATE, Y.encodeStateAsUpdate(doc, before)));
    },
    async outside(text: string, atStart = false) {
      const current = (await files.read(FILE))!;
      await files.write(FILE, atStart ? `${text}${current}` : `${current}${text}`);
    },
    async restart(clean: boolean) {
      if (clean) await rooms.shutdown().catch(() => {});
      vi.clearAllTimers();
      rooms = start();
      connected = false;
    },
    wait: (ms: number) => vi.advanceTimersByTimeAsync(ms),
  };
}

const once = (text: string, pieces: string[]) => Object.fromEntries(pieces.map((piece) => [piece, text.split(piece).length - 1]));
const ones = (pieces: string[]) => Object.fromEntries(pieces.map((piece) => [piece, 1]));

describe('an outside write when the save that follows it fails', () => {
  it.each([['disk', false], ['commit', true], ['answer', true]] as const)('comes in once after failures of the %s', async (fault, github) => {
    const room = await world(github);
    await room.connect();
    await room.type('AAA;'); await room.wait(3_000);
    await room.outside('EXT;');
    room.faults[fault] = true;
    await room.type('BBB;');
    await room.wait(35_000);
    room.faults[fault] = false;
    await room.wait(35_000);
    expect(once(room.screen(), ['AAA;', 'EXT;', 'BBB;'])).toEqual(ones(['AAA;', 'EXT;', 'BBB;']));
    expect(await room.file()).toBe(room.screen());
  });

  it('still opens, with it once, when the database refuses the new baseline and the server restarts', async () => {
    const room = await world(false);
    await room.connect();
    await room.type('AAA;'); await room.wait(3_000);
    await room.outside('EXT;');
    room.faults.baseline = true;
    await room.type('BBB;'); await room.wait(3_000);
    await room.restart(false);
    room.faults.baseline = false;
    await room.connect(); await room.wait(35_000);
    expect(once(room.screen(), ['AAA;', 'EXT;', 'BBB;'])).toEqual(ones(['AAA;', 'EXT;', 'BBB;']));
    expect(await room.file()).toBe(room.screen());
  });
});

describe('an agent appending while the person types at the end', () => {
  it('keeps both, with nothing else in the document', async () => {
    const room = await world(false);
    await room.connect();
    await room.type('minha nota\n');
    await room.outside('- item do agente\n');
    await room.wait(35_000);
    expect(room.screen()).toBe('inicio\nminha nota\n- item do agente\n');
    expect(await room.file()).toBe(room.screen());
  });
});

describe('writes, failures and restarts in any order', () => {
  it('always opens, with each piece once', async () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= Number(process.env.SEEDS ?? 300); seed++) {
      let state = seed;
      const random = (n: number) => { state = (state * 48_271) % 2_147_483_647; return state % n; };
      const room = await world(seed % 2 === 0);
      const pieces: string[] = [], steps: string[] = [];
      await room.connect();
      for (let step = 0; step < 14; step++) {
        const what = random(9);
        try {
          if (what <= 1) { const piece = `t${step};`; pieces.push(piece); steps.push(`type ${piece}`); await room.type(piece); }
          else if (what === 2) { const piece = `x${step};`; pieces.push(piece); const atStart = random(2) === 0; steps.push(`outside ${piece} ${atStart ? 'start' : 'end'}`); await room.outside(piece, atStart); }
          else if (what === 3) { const fault = (['disk', 'append', 'baseline', 'commit', 'answer'] as const)[random(5)]!; room.faults[fault] = !room.faults[fault]; steps.push(`${fault} ${room.faults[fault] ? 'fails' : 'works'}`); }
          else if (what === 4) { const clean = random(2) === 0; steps.push(clean ? 'restart' : 'kill'); await room.restart(clean); }
          else if (what === 5) { steps.push('connect'); await room.connect(); }
          else { const ms = [0, 50, 500, 3_000, 15_000][random(5)]!; steps.push(`wait ${ms}`); await room.wait(ms); }
        } catch (error) { steps.push(`! ${(error as Error).message}`); }
      }
      Object.assign(room.faults, healthy());
      try {
        await room.connect();
        await room.wait(60_000);
        // A save only follows an edit or a restart: restart once so anything written from outside is read.
        await room.restart(true);
        await room.connect();
        await room.wait(60_000);
        const wrong = pieces.filter((piece) => room.screen().split(piece).length !== 2);
        const file = await room.file();
        if (wrong.length || file !== room.screen()) failures.push(`seed ${seed}: wrong ${wrong.join(' ')} screen ${JSON.stringify(room.screen())} file ${JSON.stringify(file)}\n  ${steps.join(' | ')}`);
      } catch (error) { failures.push(`seed ${seed}: does not open: ${(error as Error).message}\n  ${steps.join(' | ')}`); }
      vi.useRealTimers();
    }
    expect({ count: failures.length, first: failures.slice(0, 4) }).toEqual({ count: 0, first: [] });
  }, 120_000);
});
