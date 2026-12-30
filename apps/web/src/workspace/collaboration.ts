import { BETA_PLAN } from '@strukt/workspace';
import { fromServer, uiText } from '../i18n';
import { printDiagramJson } from '@strukt/json';
import * as Y from 'yjs';
import { COLLAB_ACK, COLLAB_CLOSE_BUSY, COLLAB_CLOSE_NOT_FOUND, COLLAB_CLOSE_REVOKED, COLLAB_ERROR, COLLAB_GONE, COLLAB_PRESENCE, COLLAB_PROJECTED, COLLAB_SYNC, COLLAB_UPDATE, COLLAB_WORKSPACE_FULL, collaborationPacket, readCollaborativeDiagram, sanitizePresence } from '@strukt/workspace/collaboration';
import type { PresenceState } from '@strukt/workspace/collaboration';
import { showToast } from '../ui/uiStore';
import { ACCESS_ENDED, accessEnded, accessStore, checkSession } from './accessEnded';
import { bumpCollaborationEpoch } from './collaborationView';
import { nudgeManifestSync } from './manifestSync';
import { deletedHere } from './navigation';
import type { RemoteSession } from './remote';
import { authorOf, keepText, keptStore, quarantined, readUnsent, removeUnsent, titleOf, unsentEntries, unsentRoom, unsentStore, writeUnsent } from './unsent';


/** The host refuses updates above ~1 MB; stay under it so a big paste is never sent (and never loops). */
export const MAX_UPDATE_BYTES = 900_000;
export const MAX_DISCARDS = 3;
export const DISCARD_WINDOW_MS = 60_000;
const MAX_BACKOFF_MS = 30_000;
const STABLE_MS = 10_000;
/** A network that dies silently never closes the socket: no answer for this long means it is gone. */
export const ACK_TIMEOUT_MS = 5_000;
/** A socket that dies silently while nobody types says nothing: the room is asked this often. */
const PROBE_MS = 20_000;
/** Long enough for the shared list to have dropped a deleted item. */
const MAX_REJOINS = 5;
const GONE_RECHECK_MS = 5_000;
/** The answer can be queued behind a large update on a slow link: each wait that runs out doubles the next one. */
const PROBE_TIMEOUT_MS = 30_000;
const MAX_WAIT_MS = 120_000;
/** The room state can be large and slow to load. */
const JOIN_TIMEOUT_MS = 15_000;
const ITEM_GONE = uiText("Este item foi excluído.");
export const NO_ROOM = uiText("Sem espaço no servidor agora para este item. Nada foi perdido: o que você digitou fica guardado neste navegador e é enviado quando houver espaço.");
const SWEEP_MS = 3_000;
const ROOM_REPLACED = uiText("Este item foi recriado no servidor e o que estava por enviar não se encaixa mais nele.");
const ROOM_RESET = uiText("Este item foi recriado no servidor. A tela foi atualizada.");
/** The largest file Joinlet Cloud writes; its rooms take more, and would acknowledge what never reaches the file. */
export const MAX_FILE_BYTES = 1_000_000;
/** Cursors and pointers move far faster than anyone needs to see them: at most one update per this long. */
const PRESENCE_GAP_MS = 80;

/** New items reach the host only after the manifest is saved: wait for the pending autosave before joining. */
async function saveFirst(): Promise<void> {
  try { await (await import('./appWorkspace')).workspace.flush(); } catch { /* the host refuses the join if it is still missing */ }
}

export interface CollaborationOptions {
  gate?: () => Promise<void>;
  onDiscard?: (client: CollaborationClient, reason: string) => void;
  /** A while after the host said the item is gone. */
  onGone?: (client: CollaborationClient) => void;
}

export type CollaborationStatus = 'connecting' | 'connected' | 'disconnected' | 'error' | 'busy';
export type Collaborator = { id: string; name: string; color: string; cid?: string; state?: PresenceState };
type Listener = () => void;

export class CollaborationClient {
  readonly doc = new Y.Doc();
  status: CollaborationStatus = 'connecting';
  error: string | null = null;
  peers: Collaborator[] = [];
  ready = false;
  pending = 0;
  /** Local edits the server has not confirmed (merged); also kept in this browser under `unsentKey`. */
  private unsent: Uint8Array | null = null;
  readonly unsentKey: string;
  private readonly room: string;
  /** The content as of the last unconfirmed edit, readable without the room (kept if the server never takes it). */
  private text = '';
  /** Held while this page lives: a copy whose lock is free was left behind. */
  private release: (() => void) | null = null;
  private stored = true;
  /** True after the host said it could not write the room to its file, until it does. */
  unwritten = false;
  /** ...because the workspace is full. */
  full = false;
  /** This tab changed the room, so what it shows may hold what a restored copy of the room lacks. */
  private typed = false;
  /** The doc is past what the file can hold. */
  oversize = false;
  /** Acknowledged, but the host has not said it wrote the file yet. */
  unprojected = false;
  /** How far the host's room had got, per writer: a room that has less was recreated. */
  private seen: Map<number, number> | null = null;
  private title: string | undefined;
  /** True once this socket's room state arrived and what it lacked was sent; before that the host may not be listening. */
  private synced = false;
  private serverVector: Uint8Array | null = null;
  private socket: WebSocket | null = null;
  private deadline: ReturnType<typeof setTimeout> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private attempt = 0;
  /** True while waiting for any answer to a `check`. */
  private probing = false;
  /** Probes and joins that ran out since the room last answered in full. */
  private misses = 0;
  private beat: ReturnType<typeof setInterval> | null = null;
  private readonly wake = () => this.check();
  private openedAt = 0;
  private refused = 0;
  /** True once the session gave up (too many discards): no reconnect, the banner offers "Recarregar". */
  fatal = false;
  /** The server had no room for this item, and has not taken what is waiting since: the screen keeps saying so. */
  private noRoom = false;
  private listeners = new Set<Listener>();
  private identity = { name: uiText("Colaborador"), color: '#3972dc', cid: randomClientId() };
  private state: PresenceState | null = null;
  private stateSentAt = 0;
  private stateTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly session: RemoteSession, readonly item: string, private readonly options: CollaborationOptions = {}) {
    try {
      const existing = sessionStorage.getItem('strukt:collaborator');
      const saved = existing ? JSON.parse(existing) as Partial<typeof this.identity> : null;
      this.identity = {
        name: saved?.name ?? uiText("Colaborador {0}", [Math.floor(Math.random() * 90) + 10]),
        color: saved?.color ?? ['#3972dc', '#c75c8f', '#319b77', '#a572d4', '#c08235'][Math.floor(Math.random() * 5)]!,
        cid: saved?.cid ?? this.identity.cid,
      };
      sessionStorage.setItem('strukt:collaborator', JSON.stringify(this.identity));
    } catch { /* Session storage may be blocked. */ }
    this.title = titleOf(item);
    this.room = unsentRoom(session.repo, item);
    this.unsentKey = this.room + randomClientId();
    void globalThis.navigator?.locks?.request(this.unsentKey, () => new Promise<void>((release) => { this.release = release; }));
    this.restore();
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      this.title = titleOf(this.item) ?? this.title;
      this.measure();
      if (origin === this) return;
      this.typed = true;
      this.unsent = this.unsent ? Y.mergeUpdates([this.unsent, update]) : update;
      this.text = this.content() || this.text;
      this.stored = writeUnsent(this.unsentKey, this.unsent, this.text, authorOf(this.session), this.title);
      if (this.synced && this.socket?.readyState === WebSocket.OPEN) this.send(update);
      // Left out of this connection: a later ACK must not count it as confirmed.
      else this.synced = false;
      this.emit();
    });
    live.add(this);
    this.beat = setInterval(this.wake, PROBE_MS);
    globalThis.window?.addEventListener?.('online', this.wake);
    globalThis.document?.addEventListener?.('visibilitychange', this.wake);
    void (options.gate ?? saveFirst)().then(() => this.connect());
  }

  /** `status` and `error` as the screen says them: a refusal for room outlasts the reconnections it causes. */
  get shownStatus(): CollaborationStatus { return this.noRoom ? 'busy' : this.status; }
  get shownError(): string | null { return this.noRoom ? NO_ROOM : this.error; }

  /** Takes over the edits an earlier page left unconfirmed: they reach the server with the next sync. */
  private restore(): Uint8Array | null {
    // A viewer's updates are never accepted, so there is nothing it could deliver.
    if (this.session.readOnly) return null;
    const taken: { key: string; update: Uint8Array }[] = [];
    for (const { key, update, text } of readUnsent(this.room, authorOf(this.session))) {
      if (key === this.unsentKey || quarantined.has(key)) continue;
      try { Y.applyUpdate(this.doc, update, this); } catch { removeUnsent(key); continue; }
      this.text = !this.text || this.text === text ? text : `${this.text}\n\n---\n\n${text}`;
      taken.push({ key, update });
    }
    if (!taken.length) return null;
    const added = Y.mergeUpdates(taken.map((copy) => copy.update));
    this.unsent = this.unsent ? Y.mergeUpdates([this.unsent, added]) : added;
    if (writeUnsent(this.unsentKey, this.unsent, this.content() || this.text, authorOf(this.session), this.title)) for (const { key } of taken) removeUnsent(key);
    return added;
  }

  /** Takes over the copies of a tab that closed while this one was open, and sends them. */
  adopt(): void {
    const added = this.restore();
    if (!added) return;
    if (this.synced && this.socket?.readyState === WebSocket.OPEN) {
      if (this.stranded()) return this.discard(ROOM_REPLACED, this.text);
      this.send(added);
    }
    this.emit();
  }

  /** What was restored or typed refers to content this room does not have: Yjs holds it aside, it is not in the doc. */
  private stranded(): boolean {
    return this.dirty && (this.doc.store.pendingStructs !== null || this.doc.store.pendingDs !== null);
  }

  /** The item as text a person can copy; empty while the room's state is not here. */
  private content(): string {
    if (this.item.startsWith('doc:')) return this.doc.getText('content').toString();
    const read = readCollaborativeDiagram(this.doc);
    return read ? printDiagramJson(read.model) : '';
  }

  private measure(): void {
    if (this.session.mode !== 'cloud' || !this.item.startsWith('doc:')) return;
    const text = this.doc.getText('content');
    // Three bytes per unit at most: short texts are not encoded on every keystroke.
    this.oversize = text.length > MAX_FILE_BYTES / 3 && new TextEncoder().encode(text.toString()).length > MAX_FILE_BYTES;
  }

  /** Puts what was not sent where the person can copy it; false leaves this browser's copy where it is. */
  private keep(text: string): boolean {
    const stored = keepText({ repo: this.session.repo, item: this.item, text, title: this.title, member: authorOf(this.session) });
    if (!stored) quarantined.add(this.unsentKey);
    return stored;
  }

  /** Lets go of unsent edits that will never be delivered, offering their text back first. */
  salvage(text = this.content() || this.text): void {
    if (!this.dirty || this.keep(text)) return this.forget();
    live.delete(this);
    publishSync();
  }

  /** True while something typed here is not confirmed by the server. */
  get dirty(): boolean { return this.unsent !== null; }
  /** True when that something could not be copied to this browser either: closing the page loses it. */
  get volatile(): boolean { return this.dirty && !this.stored; }

  private confirmed(): void {
    this.noRoom = false;
    this.unsent = null;
    removeUnsent(this.unsentKey);
  }

  /** The unconfirmed edits will never be accepted (refused, or the item was deleted). */
  forget(): void {
    this.confirmed();
    live.delete(this);
    publishSync();
  }

  /** Changes the name the others see (the choice also lives in the tab's `strukt:collaborator` record, see comments/identity). */
  setName(name: string): void {
    this.identity = { ...this.identity, name };
    try { sessionStorage.setItem('strukt:collaborator', JSON.stringify(this.identity)); } catch { /* Session storage may be blocked. */ }
    this.sendPresence();
  }

  /** This client's id in the announced list. */
  get selfCid(): string { return this.identity.cid; }

  /** Everyone in the room but this client. */
  get others(): Collaborator[] { return this.peers.filter((peer) => peer.cid !== this.identity.cid); }

  /** Tells the room where this client's cursor is. Throttled; the latest state always goes out, the rest are skipped. */
  setPresence(state: PresenceState | null): void {
    this.state = state;
    if (this.stateTimer) return;
    const wait = PRESENCE_GAP_MS - (Date.now() - this.stateSentAt);
    if (wait <= 0) return this.flushPresence();
    this.stateTimer = setTimeout(() => { this.stateTimer = null; this.flushPresence(); }, wait);
  }

  private flushPresence(): void {
    this.stateSentAt = Date.now();
    this.sendPresence();
  }

  private sendPresence(): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    const payload = { ...this.identity, ...(this.state ? { state: this.state } : {}) };
    this.socket.send(collaborationPacket(COLLAB_PRESENCE, new TextEncoder().encode(JSON.stringify(payload))));
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener();
    return () => this.listeners.delete(listener);
  }

  /** Sends an update unless it is too big for the host; then the local copy is discarded and rebuilt from the server. */
  private send(update: Uint8Array): void {
    if (update.length > MAX_UPDATE_BYTES) {
      this.discard(uiText("A alteração é grande demais para sincronizar (limite de {0} KB). Ela foi desfeita para manter todos em sincronia.", [Math.round(MAX_UPDATE_BYTES / 1000)]));
      return;
    }
    this.socket?.send(collaborationPacket(COLLAB_UPDATE, update));
    // Only what was typed here is waited for: a peer that may not write gets no ACK and must not reconnect over it.
    if (this.pending++ === 0 && this.dirty) this.expect(ACK_TIMEOUT_MS + update.length / 10);
  }

  /** Asks a quiet room for what this copy lacks: the usual sync packet, so any host answers it. */
  private check(): void {
    if (!this.synced || this.deadline || this.socket?.readyState !== WebSocket.OPEN) return;
    this.probing = true;
    this.expect(this.patient(PROBE_TIMEOUT_MS));
    this.socket.send(collaborationPacket(COLLAB_SYNC, Y.encodeStateVector(this.doc)));
  }

  private patient(ms: number): number { return Math.min(ms * 2 ** this.misses, MAX_WAIT_MS); }

  private unwatch(): void {
    if (this.beat) clearInterval(this.beat);
    globalThis.window?.removeEventListener?.('online', this.wake);
    globalThis.document?.removeEventListener?.('visibilitychange', this.wake);
  }

  /** Drops the connection unless something arrives to cancel or renew this within `ms` (0 cancels). */
  private expect(ms: number): void {
    if (this.deadline) clearTimeout(this.deadline);
    this.deadline = ms ? setTimeout(() => {
      // Not for an unconfirmed edit: only the waits that a large download can hold back.
      if (this.probing || !this.synced) this.misses++;
      const socket = this.socket!;
      const closed = socket.onclose;
      // Closing a dead socket can take minutes to report back: stop listening and reconnect now.
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      socket.close();
      closed?.call(socket, { code: 1006 } as CloseEvent);
    }, ms) : null;
  }

  /** Never keep a forked doc: drop the unacknowledged local state; the owner rebuilds the client from the host. */
  private discard(reason: string, text = this.content() || this.text): void {
    if (this.stopped) return;
    this.retire();
    this.salvage(text);
    this.options.onDiscard?.(this, reason);
  }

  /** Stops the socket and timers but leaves the doc readable for consumers that are about to remount. */
  retire(): void {
    this.stopped = true;
    this.unprojected = false;
    this.unwatch();
    this.expect(0);
    if (this.timer) clearTimeout(this.timer);
    if (this.stateTimer) clearTimeout(this.stateTimer);
    this.socket?.close();
  }

  giveUp(message: string): void {
    this.fatal = true;
    this.status = 'error';
    this.error = message;
    this.emit();
  }

  private emit() { publishSync(); for (const listener of this.listeners) listener(); }

  /** "Tentar de novo": drops whatever attempt is under way and opens a new connection now. */
  retryNow(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.expect(0);
    if (this.socket) {
      this.socket.onopen = this.socket.onmessage = this.socket.onerror = this.socket.onclose = null;
      this.socket.close();
    }
    this.attempt = 0;
    this.openedAt = 0;
    this.synced = false;
    this.connect();
  }

  private connect() {
    if (this.stopped) return;
    const { ended } = accessStore.getState();
    if (ended) return this.giveUp(ended.message);
    this.status = 'connecting';
    this.emit();
    const url = new URL(`${this.session.apiBase ?? '/api'}/collaboration`, window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const [kind, slug] = this.item.split(':');
    url.searchParams.set('repo', this.session.repo);
    url.searchParams.set('kind', kind!);
    url.searchParams.set('slug', slug!);
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    socket.onopen = () => {
      this.openedAt = Date.now();
      this.pending = 0;
      this.synced = false;
      this.serverVector = null;
      this.error = null;
      this.full = false;
      this.unwritten = false; // the host says so again on join if the file is still behind
      this.unprojected = false;
      this.expect(this.patient(JOIN_TIMEOUT_MS));
      socket.send(collaborationPacket(COLLAB_SYNC, Y.encodeStateVector(this.doc)));
      this.sendPresence();
      this.emit();
    };
    socket.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      const packet = new Uint8Array(event.data);
      const data = packet.subarray(1);
      if (this.probing) {
        this.probing = false;
        this.expect(this.pending && this.dirty ? ACK_TIMEOUT_MS + this.unsent!.length / 10 : 0);
      }
      if (packet[0] === COLLAB_SYNC) {
        // Answered after the state that follows: what was restored or typed offline is compared against both.
        this.serverVector = data.slice();
      } else if (packet[0] === COLLAB_UPDATE) {
        if (!this.synced && this.serverVector) {
          // Before applying: sending a recreated room what the old one gave us would write it all twice.
          const now = Y.decodeStateVector(this.serverVector);
          if (this.seen && [...this.seen].some(([writer, clock]) => (now.get(writer) ?? 0) < clock)) {
            // Confirmed text leaves the screen too when the room went back: what this tab typed goes to the box.
            if (!this.dirty && this.typed) this.keep(this.content() || this.text);
            return this.discard(this.dirty ? ROOM_REPLACED : ROOM_RESET);
          }
          this.seen = now;
        }
        try { Y.applyUpdate(this.doc, data, this); this.ready = true; } catch { return this.discard(uiText("Não foi possível ler a atualização recebida. A sessão foi recarregada.")); }
        if (!this.synced && this.serverVector) {
          if (this.stranded()) return this.discard(ROOM_REPLACED, this.text);
          this.synced = true;
          this.misses = 0;
          this.expect(0);
          // Only now: an open socket proves nothing on a network that swallows what it carries.
          if (this.status !== 'error') this.status = 'connected';
          if (!this.dirty) this.noRoom = false;
          const diff = Y.encodeStateAsUpdate(this.doc, this.serverVector);
          if (diff.length > 2) this.send(diff);
          else this.confirmed();
        }
      } else if (packet[0] === COLLAB_ACK) {
        this.attempt = 0; // the host accepted something: only now is the connection healthy
        this.pending = Math.max(0, this.pending - 1);
        if (this.pending === 0 && this.synced) {
          this.confirmed();
          this.unprojected = true;
        }
        this.expect(this.pending && this.dirty ? ACK_TIMEOUT_MS + this.unsent!.length / 10 : 0);
      } else if (packet[0] === COLLAB_PRESENCE) {
        this.peers = parsePeers(data);
      } else if (packet[0] === COLLAB_ERROR) {
        // A projection failure only shows; a refused update is followed by a 1011 close (see onclose), which rebuilds.
        this.status = 'error';
        this.unwritten = true;
        const said = new TextDecoder().decode(data);
        this.full = said === COLLAB_WORKSPACE_FULL;
        this.error = said || uiText("O servidor recusou a alteração.");
        if (said) void fromServer(said).then((sentence) => {
          if (this.error !== said) return;
          this.error = sentence;
          this.emit();
        });
      } else if (packet[0] === COLLAB_GONE) {
        // Deleted by someone (or `git rm`): the host no longer writes it; never keep editing or reconnecting.
        this.retire();
        this.salvage();
        this.giveUp(ITEM_GONE);
        showToast(ITEM_GONE);
        nudgeManifestSync(); // the manifest that drops it is on its way: the list and the open view follow it
        // Unless the deletion was undone first: then nothing leaves the list, and the room has to be joined again.
        setTimeout(() => this.options.onGone?.(this), GONE_RECHECK_MS);
        return;
      } else if (packet[0] === COLLAB_PROJECTED) {
        this.status = 'connected';
        this.error = null;
        this.unwritten = false;
        this.full = false;
        this.unprojected = false;
      }
      this.emit();
    };
    socket.onclose = (event: CloseEvent) => {
      this.synced = this.probing = false;
      this.expect(0);
      if (this.stopped) return;
      // 4401, or refused before opening again and again: the session may be over, which no retry fixes.
      if (event?.code === 4401 || (!this.openedAt && this.attempt > 0)) void checkSession(this.session);
      if (this.openedAt && Date.now() - this.openedAt >= STABLE_MS) this.attempt = 0;
      this.openedAt = 0;
      if (event?.code === 4429) {
        this.retire();
        const message = uiText('Este workspace atingiu o limite de {0} pessoas simultâneas do Joinlet Beta. Tente novamente quando alguém sair.', [BETA_PLAN.limits.participants]);
        this.giveUp(message);
        accessEnded(message);
        return;
      }
      if (event?.code === COLLAB_CLOSE_REVOKED) {
        // The invite was revoked or expired: never reconnect (it would only be refused again).
        this.retire();
        this.giveUp(ACCESS_ENDED);
        accessEnded();
        return;
      }
      if (event?.code === 1011 && this.error) return this.discard(this.error);
      // No room on the server for now: what was typed stays here and the retries go on.
      this.noRoom = event?.code === COLLAB_CLOSE_BUSY;
      if (event?.code === COLLAB_CLOSE_NOT_FOUND && ++this.refused === 3) showToast(uiText("Salve o novo item antes de iniciar a colaboração."));
      if (this.status !== 'error') this.status = 'disconnected';
      this.emit();
      const delay = Math.min(MAX_BACKOFF_MS, 500 * 2 ** this.attempt++);
      this.timer = setTimeout(() => this.connect(), delay * (0.5 + Math.random() * 0.5));
    };
    socket.onerror = () => socket.close();
    // The handshake too: on a network that swallows it, the browser waits minutes before giving up.
    this.expect(this.patient(JOIN_TIMEOUT_MS));
  }

  destroy() {
    this.stopped = true;
    this.unwatch();
    this.expect(0);
    if (this.timer) clearTimeout(this.timer);
    if (this.stateTimer) clearTimeout(this.stateTimer);
    this.socket?.close();
    this.doc.destroy();
    this.listeners.clear();
    this.release?.();
    live.delete(this);
    publishSync();
  }
}

function randomClientId(): string {
  const bytes = globalThis.crypto?.getRandomValues(new Uint8Array(12)) ?? Array.from({ length: 12 }, () => Math.floor(Math.random() * 256));
  return Array.from(bytes, (byte) => 'abcdefghijklmnopqrstuvwxyz0123456789'[byte % 36]).join('');
}

/** The host's announced list, read defensively: an entry that does not pass the same checks the host applies is skipped. */
function parsePeers(data: Uint8Array): Collaborator[] {
  let list: unknown;
  try { list = JSON.parse(new TextDecoder().decode(data)); } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: unknown) => {
    const id = typeof (entry as { id?: unknown } | null)?.id === 'string' ? (entry as { id: string }).id : null;
    const info = sanitizePresence(entry);
    return id && info ? [{ id, ...info }] : [];
  });
}

const clients = new Map<string, CollaborationClient>();
/** Every client that may still hold unconfirmed edits, for what the screen says about them. */
const live = new Set<CollaborationClient>();
type Exists = (kind: string, slug: string) => boolean;
/** The open session, to also count what other tabs of this browser left unsent. */
let watched: { repo: string; member?: string; exists: Exists } | null = null;
const present = (exists: Exists, item: string) => { const [kind, slug] = item.split(':'); return exists(kind!, slug!); };

function publishSync(): void {
  const dirty = [...live].filter((client) => client.dirty);
  const mine = new Set([...live].map((client) => client.unsentKey));
  const elsewhere = watched !== null && unsentEntries(watched.repo, watched.member).some(({ key, item }) => !mine.has(key) && present(watched!.exists, item));
  const sync = dirty.some((client) => client.status !== 'connected' && !client.unwritten) ? 'offline'
    : [...live].some((client) => client.unwritten || client.oversize) ? 'unwritten'
    : dirty.length || elsewhere || [...live].some((client) => client.unprojected) ? 'saving' : 'saved';
  unsentStore.setState({ sync, full: [...live].some((client) => client.full), tooBig: [...live].some((client) => client.oversize), volatile: dirty.some((client) => client.volatile) || keptStore.getState().kept.some((entry) => entry.unstored) });
}
keptStore.subscribe(publishSync);

export function hasUnacknowledgedCollaborationEdits(): boolean {
  return [...clients.values()].some(client => client.dirty);
}

/** Delivers the copies nobody is looking after: left by a page before this one, or by a tab that closed since. */
async function sweepUnsent(session: RemoteSession, exists: Exists): Promise<void> {
  publishSync();
  // Without Web Locks (plain http on a LAN) every copy is taken over; applying one twice changes nothing.
  const held = new Set((await globalThis.navigator?.locks?.query())?.held?.map((lock) => lock.name));
  if (watched?.repo !== session.repo) return;
  for (const { key, item } of unsentEntries(session.repo, authorOf(session))) {
    if (held.has(key) || quarantined.has(key) || deletedHere.has(item)) continue;
    if (!present(exists, item)) { bury(session, key); continue; }
    const client = clients.get(JSON.stringify([session.repo, item]));
    if (!client) collaborationClient(session, item);
    else if (key !== client.unsentKey) client.adopt();
  }
}

/** A copy of an item somebody else deleted: it can no longer be delivered, so it is offered back. */
function bury(session: RemoteSession, key: string): void {
  const copy = unsentEntries(session.repo, authorOf(session)).find((entry) => entry.key === key);
  if (!copy || [...live].some((client) => client.unsentKey === key)) return;
  if (keepText({ repo: session.repo, item: copy.item, text: copy.text, title: copy.title ?? titleOf(copy.item), member: authorOf(session) })) removeUnsent(key);
  else quarantined.add(key);
}

export function watchUnsentEdits(session: RemoteSession, exists: Exists): () => void {
  if (session.readOnly) return () => {};
  watched = { repo: session.repo, member: authorOf(session), exists };
  const sweep = () => void sweepUnsent(session, exists);
  const timer = setInterval(sweep, SWEEP_MS);
  window.addEventListener?.('storage', publishSync);
  sweep();
  return () => {
    clearInterval(timer);
    window.removeEventListener?.('storage', publishSync);
    watched = null;
    publishSync();
  };
}

// No access any more: every room stops, keeping in this browser what it still had to send.
accessStore.subscribe(({ ended }) => {
  if (!ended) return;
  for (const client of clients.values()) {
    client.retire();
    client.giveUp(ended.message);
  }
});

export function collaborationClient(session: RemoteSession, item: string): CollaborationClient {
  const key = JSON.stringify([session.repo, item]);
  let client = clients.get(key);
  if (!client) {
    client = new CollaborationClient(session, item, {
      onDiscard: (dead, reason) => discardClient(key, dead, reason),
      onGone: (dead) => rejoinIfListed(key, item, dead),
    });
    clients.set(key, client);
  }
  return client;
}

/** Leaves one item's room (it was deleted here): the next `collaborationClient` for it starts a fresh one. */
export function closeCollaborationClient(session: RemoteSession, item: string): void {
  const key = JSON.stringify([session.repo, item]);
  const client = clients.get(key);
  if (deletedHere.has(item)) client?.forget();
  else client?.salvage();
  client?.destroy();
  clients.delete(key);
}

/** Everyone this tab is connected as takes the new name. */
export function renameCollaborator(name: string): void {
  for (const client of clients.values()) client.setName(name);
}

export function closeCollaborationClients(): void {
  for (const client of clients.values()) client.destroy();
  clients.clear();
}

const rejoined = new Map<string, number[]>();

/**
 * A room that said "deleted" for an item still listed is stale (an undo): start a fresh client. A few times a minute,
 * so deleting and undoing twice works and a listed item with no file does not rejoin forever.
 */
function rejoinIfListed(key: string, item: string, client: CollaborationClient): void {
  if (clients.get(key) !== client || !watched || !present(watched.exists, item)) return;
  const now = Date.now();
  const recent = (rejoined.get(key) ?? []).filter((at) => now - at < DISCARD_WINDOW_MS);
  if (recent.length >= MAX_REJOINS) {
    setTimeout(() => rejoinIfListed(key, item, client), DISCARD_WINDOW_MS - (now - recent[0]!));
    return;
  }
  rejoined.set(key, [...recent, now]);
  clients.delete(key);
  client.destroy();
  bumpCollaborationEpoch();
}

const discards = new Map<string, number[]>();

/** Toast the reason, then rebuild the room from the host (fresh doc + full sync) unless it keeps failing. */
function discardClient(key: string, client: CollaborationClient, reason: string): void {
  const now = Date.now();
  const recent = [...(discards.get(key) ?? []), now].filter((at) => now - at < DISCARD_WINDOW_MS);
  discards.set(key, recent);
  if (recent.length >= MAX_DISCARDS) {
    client.giveUp(uiText("{0} A colaboração foi pausada depois de várias recusas.", [reason]));
    showToast(uiText("A colaboração parou depois de várias recusas do servidor."), { label: uiText("Recarregar"), run: () => window.location.reload() });
    return;
  }
  showToast(reason);
  if (clients.get(key) === client) clients.delete(key);
  bumpCollaborationEpoch();
}
