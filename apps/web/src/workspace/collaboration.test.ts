import { COLLAB_ACK, COLLAB_CLOSE_NOT_FOUND, COLLAB_CLOSE_REVOKED, COLLAB_ERROR, COLLAB_GONE, COLLAB_PRESENCE, COLLAB_PROJECTED, COLLAB_SYNC, COLLAB_UPDATE, collaborationPacket } from '@strukt/workspace/collaboration';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { uiStore } from '../ui/uiStore';
// The default gate saves the workspace first; these tests have none.
vi.mock('./appWorkspace', () => ({ workspace: { flush: async () => {} } }));
import { accessEnded, setAccessEndedHandler } from './accessEnded';
import { ACK_TIMEOUT_MS, CollaborationClient, MAX_DISCARDS, MAX_UPDATE_BYTES, closeCollaborationClient, closeCollaborationClients, collaborationClient, renameCollaborator, watchUnsentEdits } from './collaboration';
import { authorOf, textsOf, dropKept, keptStore, readUnsent, unsentEntries, unsentRoom, unsentStore, writeUnsent } from './unsent';
import { deletedHere } from './navigation';

class FakeSocket {
  static all: FakeSocket[] = [];
  static OPEN = 1;
  readyState = 1;
  binaryType = '';
  sent: Uint8Array[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: URL) { FakeSocket.all.push(this); }
  send(data: Uint8Array) { this.sent.push(data); }
  close(code = 1000) { this.readyState = 3; queueMicrotask(() => this.onclose?.({ code })); }
  open() { this.onopen?.(); }
  receive(packet: Uint8Array) { this.onmessage?.({ data: packet.buffer.slice(packet.byteOffset, packet.byteOffset + packet.byteLength) as ArrayBuffer }); }
  serverClose(code: number) { this.readyState = 3; this.onclose?.({ code }); }
}

const session = { repo: 'proj', csrf: '', mcpUrl: '', mode: 'lan' as const };
const make = (onDiscard = vi.fn()) => ({ onDiscard, client: new CollaborationClient(session, 'doc:notas', { gate: async () => {}, onDiscard }) });

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('window', { location: new URL('http://localhost/') });
  vi.spyOn(Math, 'random').mockReturnValue(1);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The host's side of a join: its state vector, then its state. */
const join = (socket: FakeSocket, host = new Y.Doc()) => {
  socket.receive(collaborationPacket(COLLAB_SYNC, Y.encodeStateVector(host)));
  socket.receive(collaborationPacket(COLLAB_UPDATE, Y.encodeStateAsUpdate(host)));
};
const connectedSocket = async () => { await vi.advanceTimersByTimeAsync(0); const socket = FakeSocket.all.at(-1)!; socket.open(); return socket; };

describe('CollaborationClient', () => {
  it('backs off exponentially and resets the attempt only after an ACK', async () => {
    const { client } = make();
    let socket = await connectedSocket();
    for (const wait of [500, 1000, 2000]) {
      socket.serverClose(1006); // opened but never accepted anything
      const count = FakeSocket.all.length;
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(FakeSocket.all.length).toBe(count);
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeSocket.all.length).toBe(count + 1);
      socket = FakeSocket.all.at(-1)!;
      socket.open();
    }
    socket.receive(collaborationPacket(COLLAB_ACK));
    socket.serverClose(1006);
    const count = FakeSocket.all.length;
    await vi.advanceTimersByTimeAsync(500);
    expect(FakeSocket.all.length).toBe(count + 1);
    client.retire();
  });

  it('gives up on a connection that never opens and tries again', async () => {
    make();
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(FakeSocket.all.length).toBeGreaterThan(1);
  });

  it('caps the backoff at 30 s', async () => {
    const { client } = make();
    let socket = await connectedSocket();
    for (let i = 0; i < 10; i++) { socket.serverClose(1006); await vi.advanceTimersByTimeAsync(30_000); socket = FakeSocket.all.at(-1)!; socket.open(); }
    const count = FakeSocket.all.length;
    socket.serverClose(1006);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(FakeSocket.all.length).toBe(count);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.all.length).toBe(count + 1);
    client.retire();
  });

  it('does not send an update above the size limit and asks its owner to rebuild the room', async () => {
    const { client, onDiscard } = make();
    const socket = await connectedSocket();
    join(socket);
    const before = socket.sent.length;
    client.doc.getText('content').insert(0, 'x'.repeat(MAX_UPDATE_BYTES + 10));
    expect(socket.sent.length).toBe(before);
    expect(onDiscard).toHaveBeenCalledOnce();
    expect(onDiscard.mock.calls[0]![1]).toContain('grande demais');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(1); // retired: no reconnect with the forked doc
  });

  it('rebuilds after a refused update (COLLAB_ERROR then 1011) instead of reconnecting the forked doc', async () => {
    const { onDiscard } = make();
    const socket = await connectedSocket();
    socket.receive(collaborationPacket(COLLAB_ERROR, new TextEncoder().encode('Atualização recusada: grande demais.')));
    socket.serverClose(1011);
    expect(onDiscard).toHaveBeenCalledWith(expect.anything(), 'Atualização recusada: grande demais.');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('a projection error without a close keeps the session (no discard)', async () => {
    const { client, onDiscard } = make();
    const socket = await connectedSocket();
    socket.receive(collaborationPacket(COLLAB_ERROR, new TextEncoder().encode('Falha ao publicar.')));
    expect(client.status).toBe('error');
    expect(onDiscard).not.toHaveBeenCalled();
    // The file is behind: never "Salvo" until the host says it wrote it.
    expect(unsentStore.getState().sync).toBe('unwritten');
    socket.receive(collaborationPacket(COLLAB_PROJECTED));
    expect(unsentStore.getState().sync).toBe('saved');
    client.destroy();
  });

  it('ignores unknown message types', async () => {
    const { client } = make();
    const socket = await connectedSocket();
    expect(() => socket.receive(new Uint8Array([99, 1, 2]))).not.toThrow();
    client.retire();
  });

  it('warns once when the host keeps refusing the join (item not saved yet)', async () => {
    const { client } = make();
    let socket = await connectedSocket();
    uiStore.setState({ toast: null });
    for (let i = 0; i < 2; i++) { socket.serverClose(1006); await vi.advanceTimersByTimeAsync(10_000); socket = FakeSocket.all.at(-1)!; socket.open(); }
    expect(uiStore.getState().toast).toBeNull(); // a network failure is not a refusal
    for (let i = 0; i < 2; i++) { socket.serverClose(COLLAB_CLOSE_NOT_FOUND); await vi.advanceTimersByTimeAsync(10_000); socket = FakeSocket.all.at(-1)!; socket.open(); }
    expect(uiStore.getState().toast).toBeNull();
    socket.serverClose(COLLAB_CLOSE_NOT_FOUND);
    expect(uiStore.getState().toast).toContain('Salve o novo item');
    client.retire();
  });

  it('stops syncing an item the host says was deleted, says so and never reconnects', async () => {
    const { client, onDiscard } = make();
    const socket = await connectedSocket();
    socket.receive(collaborationPacket(COLLAB_GONE));
    expect(uiStore.getState().toast).toContain('Este item foi excluído');
    expect(client.status).toBe('error');
    expect(client.fatal).toBe(true);
    socket.serverClose(1001);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(onDiscard).not.toHaveBeenCalled();
    client.destroy();
  });

  it('a revoked or expired invite (4403) ends the session for good: no reconnect, the person is told once', async () => {
    const ended = vi.fn();
    setAccessEndedHandler(ended);
    const { client, onDiscard } = make();
    const socket = await connectedSocket();
    socket.serverClose(COLLAB_CLOSE_REVOKED);
    expect(client.status).toBe('error');
    expect(client.fatal).toBe(true);
    expect(client.error).toContain('revogado ou expirou');
    expect(ended).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(onDiscard).not.toHaveBeenCalled();
    accessEnded();
    expect(ended).toHaveBeenCalledTimes(1);
    client.destroy();
    setAccessEndedHandler(null);
  });

  it('leaving a deleted item\'s room destroys its client: the next one for that item is fresh', async () => {
    const first = collaborationClient(session, 'doc:apagado');
    closeCollaborationClient(session, 'doc:apagado');
    const second = collaborationClient(session, 'doc:apagado');
    expect(second).not.toBe(first);
    expect(collaborationClient(session, 'doc:apagado')).toBe(second);
    closeCollaborationClients();
  });

  it('sends what it holds on connect (its diff against the host\'s state vector) and counts pending until ACK', async () => {
    const { client } = make();
    client.doc.getText('content').insert(0, 'offline'); // before the socket opens: held, not sent
    const socket = await connectedSocket();
    expect(socket.sent.map((packet) => packet[0])).toEqual([COLLAB_SYNC, COLLAB_PRESENCE]);
    // The host answers (it has nothing yet): the client sends exactly what it holds.
    join(socket);
    const diff = socket.sent.at(-1)!;
    expect(diff[0]).toBe(COLLAB_UPDATE);
    const host = new Y.Doc();
    Y.applyUpdate(host, diff.subarray(1));
    expect(host.getText('content').toString()).toBe('offline');
    expect(client.pending).toBe(1);
    // A later state from the host does not send it again.
    const count = socket.sent.length;
    socket.receive(collaborationPacket(COLLAB_UPDATE, Y.encodeStateAsUpdate(host)));
    expect(socket.sent).toHaveLength(count);
    client.doc.getText('content').insert(7, '!');
    expect(client.pending).toBe(2);
    socket.receive(collaborationPacket(COLLAB_ACK));
    socket.receive(collaborationPacket(COLLAB_ACK));
    expect(client.pending).toBe(0);
    client.retire();
  });

  it('gives up after 3 discards within a minute: fatal (the banner\'s "Recarregar"), a toast action, no reconnect', async () => {
    const item = 'doc:recusado';
    const seen: CollaborationClient[] = [];
    for (let i = 0; i < MAX_DISCARDS; i++) {
      const client = collaborationClient(session, item);
      expect(seen).not.toContain(client); // each discard rebuilt the room with a fresh client
      seen.push(client);
      const socket = await connectedSocket();
      socket.receive(collaborationPacket(COLLAB_ERROR, new TextEncoder().encode('Atualização recusada.')));
      socket.serverClose(1011);
      expect(client.fatal).toBe(i === MAX_DISCARDS - 1);
    }
    const last = seen.at(-1)!;
    expect(last.status).toBe('error');
    expect(last.error).toContain('pausada');
    expect(uiStore.getState().toast).toContain('A colaboração parou');
    expect(uiStore.getState().toastAction?.label).toBe('Recarregar');
    // The dead client stays: bound views keep showing the banner instead of rebuilding again.
    expect(collaborationClient(session, item)).toBe(last);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(MAX_DISCARDS);
    closeCollaborationClients();
  });
});

describe('presence', () => {
  const decode = (packet: Uint8Array) => JSON.parse(new TextDecoder().decode(packet.subarray(1)));
  const presencePackets = (socket: FakeSocket) => socket.sent.filter((packet) => packet[0] === COLLAB_PRESENCE).map(decode);

  it('announces its identity with a stable client id when it connects', async () => {
    const { client } = make();
    const socket = await connectedSocket();
    const [identity] = presencePackets(socket);
    expect(identity).toMatchObject({ name: expect.any(String), color: expect.stringMatching(/^#[0-9a-f]{6}$/) });
    expect(identity.cid).toMatch(/^[A-Za-z0-9_-]{6,32}$/);
    expect(client.selfCid).toBe(identity.cid);
    client.retire();
  });

  it('a rename (the name comments are signed with) reaches the room at once, keeping the same id and color', async () => {
    const { client } = make();
    const socket = await connectedSocket();
    const [first] = presencePackets(socket);
    client.setName('Bia Lima');
    expect(presencePackets(socket).at(-1)).toEqual({ ...first, name: 'Bia Lima' });
    client.retire();
  });

  it('renameCollaborator renames the client of every open item', async () => {
    const open = collaborationClient(session, 'doc:notas');
    const socket = await connectedSocket();
    renameCollaborator('Cadu');
    expect(presencePackets(socket).at(-1)).toMatchObject({ name: 'Cadu' });
    closeCollaborationClients();
    open.retire();
  });

  it('sends state updates at most every 80 ms and always ends on the latest one', async () => {
    const { client } = make();
    const socket = await connectedSocket();
    const before = presencePackets(socket).length;
    client.setPresence({ diagram: { nodes: ['A'] } });
    client.setPresence({ diagram: { nodes: ['B'] } });
    client.setPresence({ diagram: { nodes: ['C'] } });
    expect(presencePackets(socket).length).toBe(before + 1);
    expect(presencePackets(socket).at(-1).state).toEqual({ diagram: { nodes: ['A'] } });
    await vi.advanceTimersByTimeAsync(100);
    expect(presencePackets(socket).length).toBe(before + 2);
    expect(presencePackets(socket).at(-1).state).toEqual({ diagram: { nodes: ['C'] } });
    client.retire();
  });

  it('keeps the latest state for the next connection', async () => {
    const { client } = make();
    const first = await connectedSocket();
    client.setPresence({ diagram: { nodes: ['Z'] } });
    first.serverClose(1006);
    await vi.advanceTimersByTimeAsync(1000);
    const second = FakeSocket.all.at(-1)!;
    second.open();
    expect(presencePackets(second)[0].state).toEqual({ diagram: { nodes: ['Z'] } });
    client.retire();
  });

  it('reads the announced list defensively and tells the others from itself', async () => {
    const { client } = make();
    const socket = await connectedSocket();
    const self = client.selfCid;
    const list = [
      { id: 'me', name: 'Eu', color: '#3972dc', cid: self },
      { id: 'ana', name: 'Ana', color: '#c75c8f', cid: 'ana-123456', state: { diagram: { pointer: { x: 1, y: 2 }, evil: 1 } } },
      { id: 'bad', name: '', color: 'nope' },
    ];
    socket.receive(collaborationPacket(COLLAB_PRESENCE, new TextEncoder().encode(JSON.stringify(list))));
    expect(client.peers.map((peer) => peer.name)).toEqual(['Eu', 'Ana']);
    expect(client.others.map((peer) => peer.name)).toEqual(['Ana']);
    expect(client.others[0]!.state).toEqual({ diagram: { pointer: { x: 1, y: 2 } } });
    client.retire();
  });
});

describe('unconfirmed edits', () => {
  const saved = new Map<string, string>();
  /** The browser refuses to store anything more. */
  let full = false;
  beforeEach(() => {
    full = false;
    saved.clear();
    keptStore.setState({ kept: [] });
    vi.stubGlobal('localStorage', new Proxy({
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { if (full) throw new Error('QuotaExceededError'); saved.set(key, value); },
      removeItem: (key: string) => void saved.delete(key),
    }, { ownKeys: () => [...saved.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }));
  });
  const text = (client: CollaborationClient) => client.doc.getText('content').toString();
  /** A host that applies every update the socket carries. */
  const apply = (host: Y.Doc, socket: FakeSocket) => { for (const packet of socket.sent) if (packet[0] === COLLAB_UPDATE) Y.applyUpdate(host, packet.subarray(1)); };

  it('keeps them in this browser until the host confirms, and a reloaded page delivers them once', async () => {
    const host = new Y.Doc();
    const first = make().client;
    const socket = await connectedSocket();
    join(socket, host);
    first.doc.getText('content').insert(0, 'um ');
    socket.serverClose(1006);
    first.doc.getText('content').insert(3, 'dois');
    expect(unsentStore.getState().sync).toBe('offline');
    expect(saved.size).toBe(1);
    first.destroy(); // the page is gone, with 'um ' sent but never confirmed

    apply(host, socket);
    const second = make().client;
    expect(text(second)).not.toContain('um um');
    const next = await connectedSocket();
    join(next, host);
    apply(host, next);
    expect(host.getText('content').toString()).toBe('um dois');
    expect(text(second)).toBe('um dois');
    expect(second.dirty).toBe(true);
    next.receive(collaborationPacket(COLLAB_ACK));
    expect(second.dirty).toBe(false);
    expect(saved.size).toBe(0);
    // Acknowledged is not written: "Salvo" waits for the file.
    expect(unsentStore.getState().sync).toBe('saving');
    next.receive(collaborationPacket(COLLAB_PROJECTED));
    expect(unsentStore.getState().sync).toBe('saved');
    second.destroy();
  });

  it('holds what is typed before the host has sent the room state, so none of it counts as sent', async () => {
    const { client } = make();
    const socket = await connectedSocket();
    client.doc.getText('content').insert(0, 'cedo');
    expect(socket.sent.map((packet) => packet[0])).not.toContain(COLLAB_UPDATE);
    join(socket);
    expect(client.pending).toBe(1);
    expect(client.dirty).toBe(true);
    client.destroy();
  });

  it('leaves a connection that stopped answering, and says the text is not sent', async () => {
    const { client } = make();
    const socket = await connectedSocket();
    join(socket);
    client.doc.getText('content').insert(0, 'x');
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS + 100);
    expect(socket.readyState).toBe(3);
    expect(unsentStore.getState().sync).toBe('offline');
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.all).toHaveLength(2);
    // The next socket opens but nothing comes back: still not connected.
    FakeSocket.all.at(-1)!.open();
    expect(client.status).toBe('connecting');
    expect(unsentStore.getState().sync).toBe('offline');
    client.destroy();
  });

  it('waits twice as long after each probe or join that ran out, up to two minutes, until the room answers', async () => {
    const { client } = make();
    let socket = await connectedSocket();
    join(socket);
    /** How long the current socket is left waiting before it is replaced. */
    const lasts = async () => {
      const waiting = socket;
      let ms = 0;
      while (waiting.readyState === 1) { await vi.advanceTimersByTimeAsync(1000); ms += 1000; }
      while (FakeSocket.all.at(-1) === waiting) await vi.advanceTimersByTimeAsync(1000);
      socket = FakeSocket.all.at(-1)!;
      socket.open();
      return ms;
    };
    expect(await lasts()).toBe(50_000); // the 20 s beat, then the probe
    // A large state that does not arrive in time: 30, 60, 120, and no longer.
    expect([await lasts(), await lasts(), await lasts(), await lasts()]).toEqual([30_000, 60_000, 120_000, 120_000]);
    join(socket);
    // Back to the start: the next beat, up to 20 s away, then 30 s.
    expect(await lasts()).toBeLessThanOrEqual(50_000);
    client.destroy();
  });

  it('keeps a quiet connection that answers when asked, and replaces one that does not', async () => {
    const { client } = make();
    const socket = await connectedSocket();
    join(socket);
    client.doc.getText('content').insert(0, 'x');
    socket.receive(collaborationPacket(COLLAB_ACK));
    socket.send = (packet) => { socket.sent.push(packet); if (packet[0] === COLLAB_SYNC) queueMicrotask(() => socket.receive(collaborationPacket(COLLAB_UPDATE, Y.encodeStateAsUpdate(new Y.Doc())))); };
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeSocket.all).toHaveLength(1);
    socket.send = () => {};
    await vi.advanceTimersByTimeAsync(60_000);
    expect(socket.readyState).toBe(3);
    expect(FakeSocket.all.length).toBeGreaterThan(1);
    client.destroy();
  });

  it('drops the copy when this tab deletes the item', async () => {
    deletedHere.add('doc:daqui');
    const client = collaborationClient(session, 'doc:daqui');
    client.doc.getText('content').insert(0, 'x');
    closeCollaborationClient(session, 'doc:daqui');
    expect(saved.size).toBe(0);
  });

  it('moves what was not confirmed to the recovery box when the item is deleted', async () => {
    const client = collaborationClient(session, 'doc:some');
    client.doc.getText('content').insert(0, 'x');
    expect(saved.size).toBe(1);
    closeCollaborationClient(session, 'doc:some');
    expect([...saved.keys()].map((key) => key.split(':')[1])).toEqual(['refused']);
  });

  it('offers the text back when somebody else deleted the item while it was unsent', () => {
    const client = collaborationClient(session, 'doc:alheio');
    client.doc.getText('content').insert(0, 'NAO PODE SUMIR');
    closeCollaborationClient(session, 'doc:alheio');
    expect(keptStore.getState().kept.map((entry) => entry.text)).toEqual(['NAO PODE SUMIR']);
  });

  it('keeps the copy when the recovery box cannot be stored, and asks before the page is left', () => {
    const client = collaborationClient(session, 'doc:cheio');
    client.doc.getText('content').insert(0, 'ainda aqui');
    full = true;
    closeCollaborationClient(session, 'doc:cheio');
    expect(saved.size).toBe(1);
    expect(keptStore.getState().kept).toMatchObject([{ text: 'ainda aqui', unstored: true }]);
    expect(unsentStore.getState().volatile).toBe(true);
  });

  it('does not resend to a room that was recreated while the tab stayed open', async () => {
    const onDiscard = vi.fn();
    const client = new CollaborationClient(session, 'doc:recriado', { gate: async () => {}, onDiscard });
    const socket = await connectedSocket();
    const old = new Y.Doc();
    old.getText('content').insert(0, 'base');
    join(socket, old);
    socket.serverClose(1006);
    client.doc.getText('content').insert(4, ' SO OFFLINE');
    await vi.advanceTimersByTimeAsync(1_000);
    const again = FakeSocket.all.at(-1)!;
    again.open();
    const fresh = new Y.Doc();
    fresh.getText('content').insert(0, 'base');
    join(again, fresh);
    expect(again.sent.map((packet) => packet[0])).not.toContain(COLLAB_UPDATE);
    expect(onDiscard).toHaveBeenCalled();
    expect(keptStore.getState().kept.map((entry) => entry.text)).toEqual(['base SO OFFLINE']);
  });

  it('never calls saved a Cloud document too large for its file', () => {
    const client = collaborationClient({ ...session, mode: 'cloud' }, 'doc:grande');
    client.doc.getText('content').insert(0, 'á'.repeat(500_001));
    expect(client.oversize).toBe(true);
    closeCollaborationClient({ ...session, mode: 'cloud' }, 'doc:grande');
  });

  const typed = async (item = 'doc:notas', host = new Y.Doc()) => {
    const client = collaborationClient(session, item);
    const socket = await connectedSocket();
    join(socket, host);
    client.doc.getText('content').insert(0, 'offline work');
    return { client, socket, host };
  };

  it('keeps the copy when the host fails for now (1013), and never calls it saved', async () => {
    const { client, socket } = await typed();
    socket.serverClose(1013);
    expect(client.dirty).toBe(true);
    expect(saved.size).toBe(1);
    expect(unsentStore.getState().sync).toBe('offline');
    await vi.advanceTimersByTimeAsync(1000);
    const next = FakeSocket.all.at(-1)!;
    next.open();
    join(next);
    expect(client.pending).toBe(1);
    closeCollaborationClients();
  });

  it('leaves a refused edit to be copied', async () => {
    const { socket } = await typed('doc:recusa');
    socket.receive(collaborationPacket(COLLAB_ERROR, new TextEncoder().encode('Arquivo grande demais.')));
    socket.serverClose(1011);
    expect(keptStore.getState().kept.map((kept) => [kept.item, kept.text])).toEqual([['doc:recusa', 'offline work']]);
    expect([...saved.keys()].map((key) => key.split(':')[1])).toEqual(['refused']);
    dropKept(keptStore.getState().kept[0]!.key);
    expect(saved.size).toBe(0);
    closeCollaborationClients();
  });

  it('does not discard a copy that no longer fits a recreated room without offering its text', async () => {
    const first = new Y.Doc();
    first.getText('content').insert(0, 'the old room');
    const { client, socket } = await typed('doc:recriado', first);
    socket.serverClose(1006);
    client.doc.getText('content').insert(client.doc.getText('content').length, ' and more');
    client.destroy();
    closeCollaborationClients();
    collaborationClient(session, 'doc:recriado');
    const next = await connectedSocket();
    const recreated = new Y.Doc();
    recreated.getText('content').insert(0, 'a new item with the same name');
    join(next, recreated);
    expect(next.sent.map((packet) => packet[0])).not.toContain(COLLAB_UPDATE);
    expect(keptStore.getState().kept.at(-1)!.text).toContain('and more');
    for (const kept of keptStore.getState().kept) dropKept(kept.key);
    closeCollaborationClients();
  });

  it('is not "saved" while a closed tab left something here, and sends it', async () => {
    const stop = watchUnsentEdits(session, () => true);
    const host = new Y.Doc();
    const tabB = collaborationClient(session, 'doc:duas');
    const socket = await connectedSocket();
    join(socket, host);
    socket.serverClose(1006);
    // Another tab of this browser typed offline and was closed.
    const tabA = make().client.doc;
    tabA.getText('content').insert(0, 'from the closed tab');
    writeUnsent(unsentRoom(session.repo, 'doc:duas') + 'closed', Y.encodeStateAsUpdate(tabA), 'from the closed tab');
    await vi.advanceTimersByTimeAsync(3000);
    expect(tabB.doc.getText('content').toString()).toBe('from the closed tab');
    expect(unsentStore.getState().sync).toBe('offline');
    stop();
    closeCollaborationClients();
  });
});


describe('copies of another account', () => {
  it('are neither sent nor shown', () => {
    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', new Proxy({
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
    }, { ownKeys: () => [...saved.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }));
    writeUnsent(`${unsentRoom('cloud:a', 'doc:x')}tab`, new Uint8Array([0, 0]), 'de outra pessoa', 'u:1');
    expect(readUnsent(unsentRoom('cloud:a', 'doc:x'), 'u:2')).toEqual([]);
    expect(unsentEntries('cloud:a', 'u:2')).toEqual([]);
    expect(unsentEntries('cloud:a', 'u:1')).toHaveLength(1);
  });
});

describe('a GitHub repository session (no `member`)', () => {
  it('keeps one account\'s text from another', () => {
    expect(authorOf({ account: 'gh:1' })).toBe('gh:1');
    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', new Proxy({
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
    }, { ownKeys: () => [...saved.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }));
    writeUnsent(`${unsentRoom('org/repo', 'doc:x')}tab`, new Uint8Array([0, 0]), 'de quem digitou', authorOf({ account: 'gh:1' }));
    expect(readUnsent(unsentRoom('org/repo', 'doc:x'), authorOf({ account: 'gh:2' }))).toEqual([]);
    expect(textsOf('gh:2')).toEqual([]);
    expect(textsOf('gh:1')).toHaveLength(1);
  });
});
