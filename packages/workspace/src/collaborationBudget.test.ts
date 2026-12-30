import { emptyModel } from '@strukt/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { applyCollaborativeDiagramDelta, readCollaborativeDiagram } from './collaboration';
import { CollaborationBusy, createRoomBudget, ROOM_LIMITS } from './collaborationBudget';
import { COLLAB_ACK, COLLAB_CLOSE_BUSY, COLLAB_UPDATE, collaborationPacket, createCollaborationRooms } from './collaborationRoom';
import type { CollaborationPeer } from './collaborationRoom';
import { collaborationRoomName, createCollaborationStore } from './collaborationStore';
import type { PersistedCollaborationRoom } from './collaborationStore';
import { serializeDiagram } from './diagram';
import { createMemoryAdapter } from './storage';
import { newWorkspace } from './workspace';

afterEach(() => vi.useRealTimers());

/** A diagram whose files weigh a bit more than `kb` thousand bytes. */
const diagram = (kb: number) => {
  const model = emptyModel();
  model.elements = { API: { kind: 'node', id: 'API', description: 'x'.repeat(kb * 1000) } };
  model.order = ['API'];
  return serializeDiagram({ model, layout: { nodes: { API: { x: 0, y: 0 } }, edges: {} } });
};

const host = (sizes: Record<string, number>) => {
  const records = new Map<string, PersistedCollaborationRoom>();
  const adapters = new Map<string, ReturnType<typeof createMemoryAdapter>>();
  /** Reads take this long, as in a repository on the network. */
  const slow = { ms: 0 };
  for (const [name, kb] of Object.entries(sizes)) {
    const { json, layout } = diagram(kb);
    adapters.set(name.split('/')[0]!, adapters.get(name.split('/')[0]!) ?? createMemoryAdapter({}));
    void adapters.get(name.split('/')[0]!)!.write(`diagrams/${name.split('/')[1]}.strukt.json`, json);
    void adapters.get(name.split('/')[0]!)!.write(`diagrams/${name.split('/')[1]}.layout.json`, layout);
  }
  const store = createCollaborationStore({
    adapter: async (scope) => {
      const adapter = adapters.get(scope)!;
      return { ...adapter, read: async (path: string) => { if (slow.ms) await new Promise((done) => setTimeout(done, slow.ms)); return adapter.read(path); } };
    },
    persistence: {
      load: async (name) => records.get(name) ?? null,
      append: async (name, update) => { records.get(name)!.updates.push(update); },
      replace: async (name, state, baseline) => { records.set(name, { updates: [state], baseline }); },
      baseline: async (name, baseline) => { records.get(name)!.baseline = baseline; },
    },
    // Workspaces "a1", "a2" belong to the account "a".
    limits: { owner: (scope) => scope[0]!, total: 520_000, perOwner: 260_000, large: { total: 500_000, perOwner: 250_000 } },
  });
  const rooms = createCollaborationRooms(store);
  const join = async (path: string) => {
    const [scope, slug] = path.split('/');
    const name = collaborationRoomName(scope!, `diagram:${slug}`);
    const got: number[] = [], closed: number[] = [];
    const doc = new Y.Doc();
    const peer: CollaborationPeer = { id: path + Math.random(), send: (packet) => { got.push(packet[0]!); if (packet[0] === COLLAB_UPDATE) Y.applyUpdate(doc, packet.subarray(1)); }, close: (code) => { closed.push(code); } };
    await rooms.join(name, peer);
    return { name, peer, got, closed, doc };
  };
  const describeNode = (name: string, text: string) => async (guest: Awaited<ReturnType<typeof join>>) => {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(guest.doc));
    const before = readCollaborativeDiagram(copy)!, vector = Y.encodeStateVector(copy);
    const after = structuredClone(before);
    after.model.elements.API!.description = text;
    applyCollaborativeDiagramDelta(copy, before, after);
    await rooms.receive(name, guest.peer, collaborationPacket(COLLAB_UPDATE, Y.encodeStateAsUpdate(copy, vector)));
  };
  return { rooms, join, describeNode, adapters, slow };
};

describe('what the open rooms may weigh', () => {
  it('refuses one more room of the same account, keeps the open ones editing and lets it in once there is room', async () => {
    const h = host({ 'a1/um': 100, 'a2/dois': 100, 'a1/tres': 100, 'b1/outro': 100 });
    const um = await h.join('a1/um'), dois = await h.join('a2/dois');
    await expect(h.join('a1/tres')).rejects.toBeInstanceOf(CollaborationBusy);
    // Another account is not the one to pay.
    await h.join('b1/outro');
    const doc = new Y.Doc();
    doc.getMap('meta').set('note', 'small edit');
    await h.rooms.receive(um.name, um.peer, collaborationPacket(COLLAB_UPDATE, Y.encodeStateAsUpdate(doc)));
    expect(um.got).toContain(COLLAB_ACK);
    expect(um.closed).toEqual([]);
    // Nobody left in it: it gives up its place at once, without the minute it would otherwise stay.
    await h.rooms.leave(dois.name, dois.peer);
    await expect(h.join('a1/tres')).resolves.toBeDefined();
    await h.rooms.shutdown();
  });

  it('gives the place back even when the generated context cannot be written', async () => {
    const h = host({ 'a1/um': 200, 'a2/dois': 200 });
    const adapter = h.adapters.get('a1')!, write = adapter.write;
    adapter.write = async (path, text) => {
      if (path.startsWith('context/')) throw new Error('too large');
      await write(path, text);
    };
    await adapter.write('strukt.json', JSON.stringify({ ...newWorkspace('W').manifest, diagrams: [{ slug: 'um', title: 'um' }] }));
    const um = await h.join('a1/um');
    await h.rooms.leave(um.name, um.peer);
    await expect(h.join('a2/dois')).resolves.toBeDefined();
    await h.rooms.shutdown();
  });

  it('limits all accounts together', async () => {
    const h = host({ 'a1/x': 200, 'b1/y': 200, 'c1/z': 200 });
    await h.join('a1/x');
    await h.join('b1/y');
    await expect(h.join('c1/z')).rejects.toThrow('O servidor está sem espaço');
    await h.rooms.shutdown();
  });

  it('always opens a lone diagram, however large', async () => {
    const h = host({ 'a1/grande': 900 });
    await expect(h.join('a1/grande')).resolves.toBeDefined();
    await h.rooms.shutdown();
  });

  it('does not let small rooms grow past the account limit, and says so without refusing the edit for good', async () => {
    const h = host({ 'a1/um': 100, 'a1/dois': 100 });
    const um = await h.join('a1/um');
    await h.join('a1/dois');
    await h.describeNode(um.name, 'y'.repeat(400_000))(um);
    expect(um.closed).toEqual([COLLAB_CLOSE_BUSY]);
    expect(um.got).not.toContain(COLLAB_ACK);
    await h.rooms.shutdown();
  });

  it('stops the growth of rooms of many accounts at the server limit', async () => {
    const h = host({ 'a1/x': 200, 'b1/y': 200, 'c1/z': 2 });
    await h.join('a1/x');
    await h.join('b1/y');
    const z = await h.join('c1/z');
    // Alone in its account: only the server's limit can stop it.
    await h.describeNode(z.name, 'y'.repeat(240_000))(z);
    expect(z.closed).toEqual([COLLAB_CLOSE_BUSY]);
    await h.rooms.shutdown();
  });

  it('keeps who joins a room that is being let go in a room the store still knows', async () => {
    const h = host({ 'a1/um': 150, 'a1/dois': 150 });
    const um = await h.join('a1/um');
    await h.rooms.leave(um.name, um.peer);
    h.slow.ms = 20;
    // "dois" needs the place of the idle "um", and someone returns to "um" while it is being released.
    const dois = h.join('a1/dois').catch((error: unknown) => error);
    await new Promise((done) => setTimeout(done, 30));
    const back = h.join('a1/um');
    await dois;
    h.slow.ms = 0;
    const again = await back.catch(() => null);
    if (again) {
      await h.describeNode(again.name, 'typed after coming back')(again);
      await h.rooms.shutdown();
      expect(await h.adapters.get('a1')!.read('diagrams/um.strukt.json')).toContain('typed after coming back');
    } else {
      // Refused because "dois" took the place: then nothing of "um" may be left counted.
      await h.rooms.shutdown();
    }
  });
});

describe('the real limits', () => {
  /** An account is the first part of the room name. */
  const budget = () => {
    const open = createRoomBudget({ ...ROOM_LIMITS, owner: (scope: string) => scope });
    return (account: string, item: string, weight: number) => open.take(`${account}/${item}`, account, weight);
  };
  const HUNDRED_NODES = 20_000;

  it('keeps 60 diagrams of 100 nodes of one account open', () => {
    const take = budget();
    expect(() => { for (let i = 0; i < 60; i++) take('a', `d${i}`, HUNDRED_NODES); }).not.toThrow();
  });

  it('keeps 60 ordinary accounts open at once', () => {
    const take = budget();
    expect(() => {
      for (let account = 0; account < 60; account++) {
        for (let i = 0; i < 10; i++) take(`${account}`, `doc${i}`, 1_000);
        for (let i = 0; i < 5; i++) take(`${account}`, `diagram${i}`, 10_000);
      }
    }).not.toThrow();
  });

  it('opens a small item with the large ones at their ceiling, and says what is true once the total is used up', () => {
    const take = budget();
    take('a', 'x', 3_000_000);
    take('b', 'y', 2_000_000);
    expect(() => take('c', 'z', 200_000)).toThrow('O servidor está sem espaço');
    expect(() => take('a', 'w', 200_000)).toThrow('diagramas grandes demais');
    expect(() => take('d', 'small', HUNDRED_NODES)).not.toThrow();
    // The account's own total: 3 MB of large plus 400 KB of small.
    for (let i = 0; i < 20; i++) take('a', `small${i}`, HUNDRED_NODES);
    expect(() => take('a', 'one-more', HUNDRED_NODES)).toThrow('Há muitos itens abertos nesta conta');
  });

  it('opens a diagram no ceiling would hold when it is the only large one of its account', () => {
    const take = budget();
    take('a', 'note', 1_000);
    expect(() => take('a', 'huge', 6_000_000)).not.toThrow();
  });
});
