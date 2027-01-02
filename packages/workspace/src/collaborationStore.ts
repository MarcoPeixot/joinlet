import { createRoomBudget, roomWeight } from './collaborationBudget';
import type { RoomLimits } from './collaborationBudget';
import { writeBatch } from './repository/transaction';
import { refreshGeneratedContext } from './contextStorage';
import * as Y from 'yjs';
import { COLLAB_EXTERNAL, COLLAB_REPAIR, arrangeCollaborativeDiagram, checkCollaborativeDiagramBounds, inspectCollaborativeDiagram, repairCollaborativeDiagram, stripCarriageReturns } from './collaboration';
import { assertCollaborationFilesFit, brokenDiagramText, importCollaborationFiles, keepLineEndings, parseCollaborationItem, projectedCollaborationFiles, readCollaborationFiles, seedCollaborationFiles, writtenByRoom } from './collaborationFiles';
import type { CollaborationItem } from './collaborationFiles';
import type { CollaborationRoomStore } from './collaborationRoom';
import { CollaborationRefusal } from './collaborationSanitize';
import type { CollaborativeRepair } from './collaborationSanitize';
import { MANIFEST_PATH, diagramPath, docPath, layoutPath, parseManifest } from './manifest';
import { deserializeDiagram, serializeDiagram } from './diagram';
import type { StorageAdapter } from './storage';
import { TRASH_DIR, listTrash } from './trash';

export interface PersistedCollaborationRoom {
  updates: Uint8Array[];
  baseline: Record<string, string | null>;
}

export interface CollaborationPersistence {
  load(room: string): Promise<PersistedCollaborationRoom | null>;
  append(room: string, update: Uint8Array): Promise<void>;
  replace(room: string, state: Uint8Array, baseline: Record<string, string | null>): Promise<void>;
  baseline(room: string, files: Record<string, string | null>): Promise<void>;
  /** Forgets a room whose item was deleted: a new item with the same slug starts from its own files. */
  drop?(room: string): Promise<void>;
}

const COMPACT_MIN = 1_000_000;

type ProjectableAdapter = StorageAdapter & { flush?: () => Promise<unknown> };

/**
 * The room's item was deleted (by a guest, the owner's app or `git rm`): every file it had is gone, or one is and the
 * manifest no longer lists the item. A missing file would otherwise read as an empty diagram (or text): merged into
 * the room, it empties it for every peer, and the projection recreates the files outside the manifest.
 * A file that was out while the item is still listed is read again into `disk`: a deletion undone, or a checkout that
 * was replacing it, between the two reads.
 */
async function deletedItem(adapter: StorageAdapter, item: CollaborationItem, baseline: Record<string, string | null>, disk: Record<string, string | null>): Promise<boolean> {
  const paths = Object.keys(disk);
  if (!paths.some((path) => disk[path] === null)) return false;
  if (paths.every((path) => disk[path] === null) && paths.some((path) => (baseline[path] ?? null) !== null)) return true;
  const text = await adapter.read(MANIFEST_PATH).catch(() => null);
  if (text === null) return false;
  try {
    const { manifest } = parseManifest(text);
    if (!(item.kind === 'diagram' ? manifest.diagrams : manifest.docs).some((entry) => entry.slug === item.slug)) return true;
  } catch { /* unreadable: nothing says it was deleted */ }
  for (const path of paths) disk[path] ??= await adapter.read(path);
  return false;
}

/**
 * The room's files. While the only difference from `disk` is the host's own arrangement, they go without it: opening
 * writes no position. Any edit writes them whole.
 */
function projection(doc: Y.Doc, item: CollaborationItem, disk: Record<string, string | null>, onRepair?: (repairs: CollaborativeRepair[]) => void): Record<string, string> {
  const read = item.kind === 'diagram' ? inspectCollaborativeDiagram(doc) : null;
  const files = projectedCollaborationFiles(doc, item, onRepair, read);
  const arranged = doc.getMap<string>('arranged');
  if (!read || !arranged.size) return files;
  const { model, layout } = read.snapshot;
  const nodes = Object.fromEntries(Object.entries(layout.nodes).filter(([id, box]) => arranged.get(id) !== `${box.x},${box.y}`));
  const bare = projectedCollaborationFiles(doc, item, undefined, { ...read, snapshot: { model, layout: { ...layout, nodes } } });
  const held = serializeDiagram(deserializeDiagram(disk[diagramPath(item.slug)] ?? null, disk[layoutPath(item.slug)] ?? null).snapshot);
  return bare[diagramPath(item.slug)] === held.json && bare[layoutPath(item.slug)] === held.layout ? bare : files;
}

export function collaborationRoomName(scope: string, item: string): string {
  if (!parseCollaborationItem(item)) throw new Error('Sala inválida.');
  return JSON.stringify([scope, item]);
}

function parts(name: string) {
  const value: unknown = JSON.parse(name);
  if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string' || typeof value[1] !== 'string') throw new Error('Sala inválida.');
  const item = parseCollaborationItem(value[1]);
  if (!item) throw new Error('Sala inválida.');
  return { scope: value[0], item };
}

/** Keeps CRDT updates durable; file writes are grouped projections with conflict detection. */
export function createCollaborationStore(options: {
  persistence: CollaborationPersistence;
  adapter(scope: string): Promise<ProjectableAdapter>;
  onError?(room: string, error: unknown): void;
  onProjected?(room: string, paths: string[]): void;
  /** The room's item was deleted: tell its peers (once); the room never writes its files again while they stay gone. */
  onGone?(room: string): void;
  /** Repairs the room's diagram needed (a merged parent cycle, a hostile peer): the first of each kind, once per room. */
  onRepair?(room: string, repairs: CollaborativeRepair[]): void;
  /** Debounce before the files are written; a function picks it per workspace. */
  delayMs?: number | ((scope: string) => number);
  /** Bounds what the open rooms weigh, on a host that serves more than its owner. */
  limits?: RoomLimits;
  /** A steady stream of edits still projects at least this often (the debounce alone would wait for a pause). */
  maxWaitMs?: number;
}): CollaborationRoomStore {
  /** `base`: the doc's state when `baseline` was projected from it (unknown right after a load that still has to project). */
  /** `stored`: bytes persisted for the room since the last compaction; `live`: the doc's state size then. */
  type Entry = {
    doc: Y.Doc; baseline: Record<string, string | null>; base?: Uint8Array; timer?: ReturnType<typeof setTimeout>;
    projection?: Promise<void>; since?: number; stored: number; live: number;
    /** The item was deleted (see `deletedItem`): nothing is written until its files are back (an undone delete). */
    gone?: boolean;
    /** The last projection sent to storage: a write that failed after storing it must not read back as an outside one. */
    attempted?: { files: Record<string, string | null>; base: Uint8Array };
    /** When the item's files were last seen. */
    present?: number;
    /** What the files held before this room last wrote them. */
    replaced?: Record<string, string | null>;
  };
  const active = new Map<string, Entry>();
  const budget = options.limits && createRoomBudget(options.limits);
  const delay = options.delayMs ?? 1500;
  const delayOf = (name: string) => typeof delay === 'function' ? delay(parts(name).scope) : delay;
  const maxWait = options.maxWaitMs ?? 5000;
  const reported = new Map<string, Set<string>>();
  /** `validate`'s read of its doc, for the `repair` the room runs right after on the same doc; any change drops it. */
  let inspected: { doc: Y.Doc; read: ReturnType<typeof inspectCollaborativeDiagram> } | null = null;
  const forget = () => {
    inspected?.doc.off('update', forget);
    inspected = null;
  };
  const report = (name: string) => (repairs: CollaborativeRepair[]) => {
    const seen = reported.get(name) ?? new Set<string>();
    reported.set(name, seen);
    const fresh: CollaborativeRepair[] = [];
    for (const repair of repairs) {
      if (seen.has(repair.kind)) continue;
      seen.add(repair.kind);
      fresh.push(repair);
    }
    if (fresh.length) options.onRepair?.(name, fresh);
  };

  /**
   * Merges a write made outside the session (baseline → disk) into the live doc, as `load` does: the edit is made on a
   * copy of the doc as it was when `baseline` was projected, so peers' edits made since survive (a text edit too), then
   * applied with origin `COLLAB_EXTERNAL` (the room sends it to every peer) and persisted. A file with errors or past
   * the caps throws: nothing is merged and the disk is left as is.
   */
  /**
   * Persisted updates keep what later edits overwrote (a merge of updates cannot collect it), so a room is compacted
   * from its live doc (garbage-collected) once what is stored passes 1 MB and 4× the live state, and on release.
   * The doc holds every update appended before this one (the room applies each right after persisting it), so the
   * compacted state plus `update` is everything.
   */
  const persist = async (name: string, update: Uint8Array): Promise<void> => {
    const entry = active.get(name);
    if (!entry) return options.persistence.append(name, update);
    entry.stored += update.length;
    if (entry.stored > COMPACT_MIN && entry.stored > 4 * entry.live) {
      const state = Y.encodeStateAsUpdate(entry.doc);
      entry.live = state.length;
      if (entry.stored > 4 * entry.live) {
        const merged = Y.mergeUpdates([state, update]);
        await options.persistence.replace(name, merged, entry.baseline);
        entry.stored = merged.length;
        return;
      }
    }
    await options.persistence.append(name, update);
  };
  /** `\r` in a text room is taken out, kept in the database and (for a live room) sent to the peers. */
  const unixLines = async (name: string, doc: Y.Doc) => {
    if (parts(name).item.kind !== 'doc' || !doc.getText('content').toString().includes('\r')) return;
    const vector = Y.encodeStateVector(doc);
    stripCarriageReturns(doc.getText('content'), COLLAB_EXTERNAL);
    await persist(name, Y.encodeStateAsUpdate(doc, vector));
  };

  const compact = async (name: string, entry: Entry): Promise<void> => {
    const state = Y.encodeStateAsUpdate(entry.doc);
    await options.persistence.replace(name, state, entry.baseline);
    entry.stored = entry.live = state.length;
  };

  const merge = async (name: string, entry: Entry, item: ReturnType<typeof parts>['item'], disk: Record<string, string | null>) => {
    const source = new Y.Doc();
    try {
      // A diagram merges from the doc as it was at the baseline; a text is merged by `importCollaborationFiles` itself,
      // from the doc as it is (an older copy would type again what a half-recorded save had already written).
      Y.applyUpdate(source, (item.kind === 'diagram' && entry.base) || Y.encodeStateAsUpdate(entry.doc));
      const before = Y.encodeStateVector(source);
      importCollaborationFiles(source, item, entry.baseline, disk, !!entry.attempted && entry.attempted.files !== entry.baseline);
      const delta = Y.encodeStateAsUpdate(source, before);
      // Stored, then applied, then the baseline moves: a later failure must not merge the same outside write again.
      await persist(name, delta);
      Y.applyUpdate(entry.doc, delta, COLLAB_EXTERNAL);
      entry.baseline = disk;
      entry.base = item.kind === 'diagram' ? Y.encodeStateAsUpdate(source) : undefined;
      await options.persistence.baseline(name, disk);
    } finally { source.destroy(); }
    if (item.kind !== 'diagram') return;
    const { update, repairs } = repairCollaborativeDiagram(entry.doc, COLLAB_EXTERNAL);
    if (repairs.length) report(name)(repairs);
    if (update) await persist(name, update);
    const arranged = await arrangeCollaborativeDiagram(entry.doc, COLLAB_EXTERNAL);
    if (arranged) await persist(name, arranged);
  };

  /**
   * An agent deleted the item without sealing this room (the stdio MCP is another process): what the room has and the
   * files never got goes into the trash copy, so restoring brings it back.
   */
  const rescue = async (name: string, entry: Entry, item: CollaborationItem, adapter: StorageAdapter) => {
    if (adapter.trash === false) return;
    const found = (await listTrash(adapter)).find((each) => each.kind === item.kind && each.slug === item.slug);
    if (!found) return;
    const root = `${TRASH_DIR}/${found.id}/`;
    const copy = Object.fromEntries(await Promise.all(Object.keys(entry.baseline).map(async (path) => [path, await adapter.read(root + path)] as const)));
    if (!Object.values(copy).some((text) => text !== null)) return;
    if (JSON.stringify(copy) !== JSON.stringify(entry.baseline)) {
      // An older copy under the same slug is another item's: never written over.
      if (!(Date.parse(found.deletedAt) >= (entry.present ?? Infinity) - 60_000)) return;
      // Only what the agent changed, and the room had not read, is merged. A copy of what the room holds (the live text
      // of a full workspace) would come in twice; one of what it has since written over (the delete raced a
      // projection in another process) would undo what was typed.
      const held = projectedCollaborationFiles(entry.doc, item);
      const theirs = Object.fromEntries(Object.entries(copy).map(([path, text]) =>
        [path, text === null || text === held[path] || text === entry.replaced?.[path] ? entry.baseline[path]! : text]));
      if (JSON.stringify(theirs) !== JSON.stringify(entry.baseline)) await merge(name, entry, item, theirs);
    }
    const files = projectedCollaborationFiles(entry.doc, item, report(name));
    for (const [path, text] of Object.entries(files)) if (text !== null && text !== copy[path]) await adapter.write(root + path, text);
    // The copy left the trash meanwhile (the deletion was refused, or someone restored it): what the room has is still
    // to be written to the item itself.
    if (!await adapter.read(`${root}item.json`)) return;
    entry.baseline = files;
    entry.base = Y.encodeStateAsUpdate(entry.doc);
    await options.persistence.baseline(name, files);
  };

  const project = async (name: string, leaving = false): Promise<void> => {
    const entry = active.get(name);
    if (!entry) return;
    if (entry.projection) return entry.projection;
    const work = async () => {
      // Before anything compares the room's text with the disk.
      await unixLines(name, entry.doc);
      const { scope, item } = parts(name);
      const adapter = await options.adapter(scope);
      const seen = Date.now();
      const disk = await readCollaborationFiles(adapter, item);
      if (await deletedItem(adapter, item, entry.baseline, disk)) {
        await rescue(name, entry, item, adapter);
        if (!entry.gone) options.onGone?.(name);
        entry.gone = true;
        return;
      }
      entry.gone = false;
      entry.present = seen;
      // Merging our own write into a doc that already holds it would type everything again.
      const sent = entry.attempted;
      if (sent && JSON.stringify(disk) === JSON.stringify(sent.files)) { entry.baseline = sent.files; entry.base = sent.base; }
      // After adopting our own write: what this room wrote is not outside growth.
      if (JSON.stringify(disk) !== JSON.stringify(entry.baseline)) {
        // An outside write (an agent, a REST save) grows the room like an edit does.
        budget?.take(name, scope, roomWeight(disk, item.kind === 'doc'), true);
        await merge(name, entry, item, disk);
      }
      const vector = Y.encodeStateVector(entry.doc);
      const files = keepLineEndings(projection(entry.doc, item, disk, report(name)), disk);
      const base = Y.encodeStateAsUpdate(entry.doc);
      const mutations=Object.entries(files).filter(([path,text])=>disk[path]!==text).map(([path,text])=>({path,text,expected:disk[path]??null}));
      entry.attempted = { files, base };
      // What is stored is the baseline from then on: recorded before anything else that may fail or kill the host.
      const stored = async () => {
        if (mutations.length) entry.replaced = disk;
        entry.baseline = files;
        entry.base = base;
        await options.persistence.baseline(name, files);
      };
      await writeBatch(adapter,mutations);
      // A flushing adapter (GitHub) only stages until `flush`, which commits the context along with the files.
      if (!adapter.flush) await stored();
      // The context is derived, and can pass the file limit: once the files are saved it must not keep a room that
      // is being let go in memory for ever.
      await refreshGeneratedContext(adapter).catch((error) => {
        if (!leaving) throw error;
        options.onError?.(name, error);
      });
      if (adapter.flush) { await adapter.flush(); await stored(); }
      options.onProjected?.(name,mutations.map(change=>change.path));
      const now = Y.encodeStateVector(entry.doc);
      if (now.length !== vector.length || now.some((byte, index) => byte !== vector[index])) schedule(name, 0);
    };
    entry.projection = work().finally(() => { entry.projection = undefined; });
    return entry.projection;
  };

  const schedule = (name: string, ms = delayOf(name)) => {
    const entry = active.get(name);
    if (!entry) return;
    clearTimeout(entry.timer);
    // `since`: the first edit not projected yet; the debounce never pushes its projection past `maxWait`.
    const wait = entry.since === undefined ? ms : Math.max(0, Math.min(ms, entry.since + maxWait - Date.now()));
    entry.timer = setTimeout(() => {
      entry.since = undefined;
      void project(name).catch((error) => {
        options.onError?.(name, error);
        schedule(name, 10_000);
      });
    }, wait);
  };

  const open = async (name: string, scope: string, item: ReturnType<typeof parts>['item'], adapter: ProjectableAdapter, disk: Record<string, string | null>): Promise<Y.Doc> => {
    // A diagram file with errors is backed up (once: same text, no write) and kept as is until an edit rewrites it,
    // as a single-user load does; the room keeps what it holds, or seeds what could be read.
    const broken = brokenDiagramText(item, disk);
    if (broken !== null) {
      const backup = `${diagramPath(item.slug)}.bak`;
      if (await adapter.read(backup) !== broken) await adapter.write(backup, broken);
    }
    const saved = await options.persistence.load(name);
    const doc = new Y.Doc();
    if (saved) for (const update of saved.updates) Y.applyUpdate(doc, update);
    else seedCollaborationFiles(doc, item, disk);
    await unixLines(name, doc);
    if (saved && await deletedItem(adapter, item, saved.baseline, disk)) {
      // Deleted while the room was closed: it opens as it was (whoever joins is told) and writes nothing.
      const stored = saved.updates.reduce((sum, update) => sum + update.length, 0);
      active.set(name, { doc, baseline: saved.baseline, stored, live: Y.encodeStateAsUpdate(doc).length, gone: true });
      return doc;
    }
    let baseline = saved?.baseline ?? disk;
    if (broken !== null && JSON.stringify(disk) !== JSON.stringify(baseline)) {
      baseline = disk;
      await options.persistence.baseline(name, baseline);
    } else if (JSON.stringify(disk) !== JSON.stringify(baseline)) {
      if (JSON.stringify(disk) !== JSON.stringify(projectedCollaborationFiles(doc, item, report(name)))) {
        const vector = Y.encodeStateVector(doc);
        const path = docPath(item.slug);
        // A file the room wrote and did not record changes nothing: the database is ahead of it.
        if (!(item.kind === 'doc' && writtenByRoom(saved!.updates, baseline[path] ?? '', disk[path] ?? ''))) importCollaborationFiles(doc, item, baseline, disk, true);
        const delta = Y.encodeStateAsUpdate(doc, vector);
        await options.persistence.append(name, delta);
      }
      baseline = disk;
      await options.persistence.baseline(name, baseline);
    }
    if (item.kind === 'diagram') {
      const arranged = await arrangeCollaborativeDiagram(doc);
      if (arranged && saved) await options.persistence.append(name, arranged);
    }
    const state = Y.encodeStateAsUpdate(doc);
    const stored = (saved?.updates ?? []).reduce((sum, update) => sum + update.length, 0);
    const entry: Entry = { doc, baseline, stored, live: state.length, present: Date.now() };
    active.set(name, entry);
    if (!saved || (stored > COMPACT_MIN && stored > 4 * state.length)) await compact(name, entry);
    if (broken !== null) return doc;
    if (JSON.stringify(keepLineEndings(projection(doc, item, disk, report(name)), disk)) !== JSON.stringify(disk)) schedule(name, 0);
    else entry.base = Y.encodeStateAsUpdate(doc);
    return doc;
  };

  return {
    async load(name) {
      const { scope, item } = parts(name);
      const adapter = await options.adapter(scope);
      const disk = await readCollaborationFiles(adapter, item);
      assertCollaborationFilesFit(item, disk);
      // Before anything is built from the files: that is where the memory goes.
      budget?.take(name, scope, roomWeight(disk, item.kind === 'doc'));
      try { return await open(name, scope, item, adapter, disk); }
      catch (error) { budget?.free(name); throw error; }
    },
    append: persist,
    files: (name, doc) => projectedCollaborationFiles(doc, parts(name).item),
    gone: (name) => active.get(name)?.gone === true,
    validate(name, doc) {
      const { item } = parts(name);
      forget();
      if (item.kind === 'diagram') checkCollaborativeDiagramBounds(doc);
      const read = item.kind === 'diagram' ? inspectCollaborativeDiagram(doc) : null;
      const files = projectedCollaborationFiles(doc, item, undefined, read);
      if (Object.values(files).some((text) => new TextEncoder().encode(text).length > 2_000_000)) throw new CollaborationRefusal('Arquivo grande demais para colaboração.');
      budget?.take(name, parts(name).scope, roomWeight(files, item.kind === 'doc'), true);
      if (read) {
        inspected = { doc, read };
        doc.on('update', forget);
      }
    },
    repair(name, doc) {
      const { item } = parts(name);
      if (item.kind !== 'diagram') return null;
      // The room repairs right after validating the same candidate: its read is reused while the doc is unchanged.
      const cached = inspected?.doc === doc ? inspected.read : undefined;
      forget();
      const { update, repairs } = repairCollaborativeDiagram(doc, COLLAB_REPAIR, cached);
      if (repairs.length) report(name)(repairs);
      return update;
    },
    project(name, doc) {
      const entry = active.get(name);
      // Without a doc it is the host noticing an outside write: a pending projection reads the files anyway, and
      // restarting its debounce would only hold back what was typed.
      if (!doc && entry?.since !== undefined) return;
      if (entry) entry.since ??= Date.now();
      schedule(name);
    },
    /** Writes now what the debounce still holds for `scope`, so that a page opened right after reads the latest files. */
    async flushScope(scope) {
      await Promise.all([...active].filter(([name]) => parts(name).scope === scope).map(async ([name, entry]) => {
        if (entry.since === undefined && !entry.projection) return;
        await entry.projection?.catch(() => {});
        clearTimeout(entry.timer);
        entry.since = undefined;
        await project(name).catch((error: unknown) => {
          options.onError?.(name, error);
          schedule(name, 10_000);
        });
      }));
    },
    async flush(name) {
      const entry = active.get(name);
      if (!entry) return;
      await entry.projection?.catch(() => {});
      clearTimeout(entry.timer);
      entry.since = undefined;
      await project(name);
    },
    async release(name) {
      const entry = active.get(name);
      if (!entry) return;
      // A projection in flight may miss what changed after it started: wait for it, then project the final state.
      await entry.projection?.catch(() => {});
      clearTimeout(entry.timer);
      await project(name, true);
      clearTimeout(entry.timer);
      if (entry.gone && options.persistence.drop) await options.persistence.drop(name);
      else await compact(name, entry);
      active.delete(name);
      reported.delete(name);
      budget?.free(name);
    },
  };
}
