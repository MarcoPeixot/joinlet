import { uiText } from '../i18n';
import { analyticsEdit, analyticsSave, analyticsWorkspaceChanged, analyticsEnabled } from '../analytics/client';
import { isWorkspaceLogo, normalizeFolder, uniqueSlug } from '@strukt/workspace';
import { showToast } from '../ui/uiStore';
import type { RemoteAdapter } from './remote';
import { mergeJsonTexts } from './manifestMerge';
import {
  SCHEMA_PATH, StorageConflict, organizeWorkspace, BOARD_PATH, CONCERNS_PATH, parseManifest, reconcileBoard, EVIDENCE_PATH, ITEM_KINDS, ITEM_LIST, MANIFEST_PATH, SHARED_PATH, addItem, applyEntity, applyRelation, createFolder, createSaver, defaultDoc, deleteFolder, diagramPath, docPath, emptyDiagram, emptyShared, followRelationIds, flowsPath, layoutPath, loadWorkspace, moveItem,
  emptyTrash, listTrash, restoreTrash, deserializeDiagram, snapshotItem, printBoard, printConcerns, printEvidence, printFlows, printLayout, printManifest, printShared, removeComments, removeItem, removeVersions, restoreItem, renameFlowSteps, renameFolder, renameItem, sketchPath, workspaceFiles, writeFiles, LIBRARY_PATH, parseLibrary, printLibrary, parseBoard,
} from '@strukt/workspace';
import type { ItemSnapshot, Board, Concern, DiagramSnapshot, Evidence, FileContent, Flow, ItemKind, SaveStatus, Saver, StorageAdapter, WorkspaceData, WorkspaceLibrary, TrashEntry } from '@strukt/workspace';
import { ASSISTANTS_PATH, checkAssistants, printAssistants } from '@strukt/workspace';
import { perspectivesPath, printPerspectives, renamePerspectiveNodes } from '@strukt/workspace';
import type { Level, Perspective } from '@strukt/workspace';
import type { Assistant } from '@strukt/workspace';
import { diffModels, own, readChatEdit, splitDiagram } from '@strukt/core';
import type { DiagramPart, DiagramOp } from '@strukt/core';
import { printDiagramJson, printDiagramJsonSchema } from '@strukt/json';
import { createStore } from 'zustand/vanilla';
import type { DiagramStore } from '../state/diagramStore';
import { isSeeding } from '../state/seedPositions';
import { COLLAB_WAITING_LOCK, VIEW_LOCK, switchLockedMessage } from '../state/locks';
import { isCollaborativeSource } from './collaborativeSource';
import { shareWithPrevious } from './collabShare';
import { mergeManifests } from './manifestMerge';
import { evidenceFor } from './lookup';

/** What the main area shows. The diagram view edits `WorkspaceState.diagram` (the one in the diagram store). */
export type View = { kind: 'diagram' } | { kind: 'doc'; slug: string } | { kind: 'sketch'; slug: string } | { kind: 'board' };

export interface RemovedItem { kind: ItemKind; slug: string; title: string }

export interface WorkspaceState {
  data: WorkspaceData | null;
  /** Slug of the diagram loaded in the diagram store; `null` when the workspace has none. */
  diagram: string | null;
  view: View;
  source: { kind: StorageAdapter['kind']; label: string } | null;
  save: SaveStatus;
  saveError: string | null;
  /** Files that changed on disk outside the app (the watcher), until reload or dismissal. */
  external: { files: string[] } | null;
}

export type WorkspaceStore = ReturnType<typeof createWorkspaceStore>;

/** `diagramStore.load` silently refuses while an AI draft locks it (`readOnly`); the workspace must not pretend the switch happened. */
const PREVIOUS_UNSAVED = uiText("Algumas mudanças do workspace anterior não puderam ser salvas.");

/**
 * One opened workspace: its in-memory data and the storage it saves to. Every queued write keeps
 * the session it was scheduled in, so a write still pending when `open()` swaps workspaces is
 * computed from (and sent to) the workspace that queued it, never the new one.
 */
interface Session {
  /** The trash as last listed on screen. */
  trashed?: TrashEntry[];
  data: WorkspaceData;
  adapter: StorageAdapter;
}

/**
 * Flushes `saver` and disposes it, unsubscribing `stop`; disposal (and unsubscribing) always
 * happens, even if the flush rejects, so a broken write never leaves a saver still armed to write.
 */
export async function flushAndDispose(saver: Saver, stop: () => void): Promise<void> {
  try {
    await saver.flush();
  } finally {
    stop();
    saver.dispose();
  }
}

/** A host refuses a guest the name of a missing file that its trash holds: that file is taken too. */
const exists = (adapter: StorageAdapter, path: string): Promise<boolean> => adapter.read(path).then((text) => text !== null, (error) => {
  if (error instanceof StorageConflict) return true;
  throw error;
});

function createWorkspaceStore() {
  return createStore<WorkspaceState>()(() => ({
    data: null,
    diagram: null,
    view: { kind: 'board' },
    source: null,
    save: 'saved',
    saveError: null,
    external: null,
  }));
}

export type PreparedWorkspaceItem = { title: string; folder?: string } & ({ kind: 'diagram'; content: DiagramSnapshot } | { kind: 'doc' | 'sketch'; content: string });

export interface Workspace {
  store: WorkspaceStore;
  /**
   * Opens the workspace stored in `adapter`; an empty adapter is initialized with `init()`. Returns load
   * warnings, plus one when the previous workspace's pending writes could not be saved.
   */
  open(adapter: StorageAdapter, init: () => WorkspaceData, options?: { requireSaved?: boolean }): Promise<string[]>;
  openDiagram(slug: string): Promise<void>;
  show(view: View): Promise<void>;
  /** Creates an item (optional initial content) and opens it. Returns its slug. */
  create(kind: ItemKind, title: string, content?: DiagramSnapshot | string, folder?: string): Promise<string>;
  /** Validated partition: keeps the first part open, creates the rest, and returns a guarded undo. */
  splitDiagram(parts: DiagramPart[], signal: AbortSignal, guard?: () => boolean): Promise<{ slugs: string[]; undo: () => void }>;
  createItems(items: PreparedWorkspaceItem[], expected: WorkspaceData['manifest'], signal: AbortSignal, guard?: () => boolean): Promise<{ created: RemovedItem[]; undo: () => void }>;
  organize(ops: import('@strukt/core').WorkspaceOp[], expected: WorkspaceData['manifest']): () => void;
  rename(kind: ItemKind, slug: string, title: string): void;
  /** Sidebar folders (a path kept on the manifest; item files do not move). `null` = the root. */
  moveItem(kind: ItemKind, slug: string, folder: string | null): void;
  createFolder(kind: ItemKind, path: string): void;
  renameFolder(kind: ItemKind, from: string, to: string): void;
  deleteFolder(kind: ItemKind, path: string): void;
  /** Resolves to what "Desfazer" writes back: the item as it was stored when it was removed. */
  remove(kind: ItemKind, slug: string): Promise<ItemSnapshot | null>;
  /** Puts a deleted item (snapshot from `snapshotItem`) back where it was and opens it; rejects when its slug is taken again. */
  restore(snapshot: ItemSnapshot): Promise<void>;
  /** A deleted item someone else wrote to meanwhile: it was not removed and is back in the list. */
  onDeletionRefused(listener: (snapshot: ItemSnapshot) => void): () => void;
  setName(name: string): void;
  setDetails(details: { name: string; description: string; logo: string | null }): void;
  setLibrary(library: WorkspaceLibrary): void;
  /** Replaces the saved chat assistants (`assistants.json`); rejects with the pt-BR reason when the list is invalid or the session is read-only. */
  setAssistants(assistants: Assistant[]): Promise<void>;
  setDoc(slug: string, text: string): void;
  /**
   * The file `path` now holds `disk`, where the screen held `sent`: brings that difference into what is on screen,
   * keeping what was typed since, without reloading (nothing typed is dropped, focus and cursor stay). Resolves to
   * `false` when the screen could not take it now; the next write then merges again.
   */
  adoptDisk(adapter: StorageAdapter, path: string, sent: string, disk: string, prefer?: 'cloud' | 'folder'): Promise<boolean>;
  setCollaborativeItem(kind: 'diagram' | 'doc', slug: string | null): void;
  /** Every mounted shared doc saves through its room, including the inactive split pane. */
  registerCollaborativeDoc(slug: string): () => void;
  /**
   * Shared sessions: another guest saved the manifest (or a save merged theirs into ours). Three-way merges `theirs`
   * into the list this guest holds (`base` is the text this guest last saw), loads the files of the items it brings
   * and drops the ones it removes; the open item leaves cleanly (another diagram loaded, the Overview in view). It writes
   * nothing: those files belong to the host. Returns what disappeared, for the app to say so.
   */
  applyRemoteManifest(update: { base: string | null; theirs: string }): Promise<{ removed: RemovedItem[] }>;
  /**
   * Whether a change the diagram store just announced is an edit of `slug`'s own room: false while the workspace itself
   * is writing the store (a load for a switch, create, remove, restore or another workspace) or when `slug` is no longer
   * the open diagram. The collaboration bridge pushes deltas to a room only when this holds, never the content of another diagram.
   */
  isLocalEdit(slug: string): boolean;
  applyCollaborativeDiagram(slug: string, snapshot: DiagramSnapshot): void;
  applyCollaborativeDoc(slug: string, text: string): void;
  setSketch(slug: string, text: string): void;
  setFlows(slug: string, flows: Flow[]): void;
  /** The diagram's saved perspectives (`diagrams/<slug>.perspectives.json`); a reading view, never the model. */
  setPerspectives(slug: string, perspectives: Perspective[]): void;
  /** C4 levels (`nivel:*` tags of the shared entities) in one step; an unshared element is shared to carry its level. */
  setLevels(slug: string, levels: Readonly<Record<string, Level | null>>): Promise<void>;
  setEvidence(slug: string, id: string, refs: Evidence[]): void;
  linkEntity(slug: string, localId: string, entityId: string | null): void;
  linkRelation(slug: string, edgeId: string, relationId: string | null): void;
  setEntityTags(entityId: string, tags: string[]): void;
  setRelationDetails(relationId: string, set: { tech?: string; description?: string }): void;
  setConcerns(concerns: Concern[]): void;
  updateBoard(update: (board: Board) => Board): void;
  /**
   * Runs before the view changes; `reload` is true when the diagram store is about to load another
   * diagram (flush the code editor always; discard an AI draft only on reload).
   */
  onBeforeSwitch(hook: (reload: boolean) => void | Promise<void>): () => void;
  prepareSwitch(): Promise<void>;
  /**
   * `create` drops the leftover versions of a slug that is not in the manifest (orphans of a deleted diagram).
   * A guard returning true for a slug keeps them (a delete still inside its undo window).
   */
  keepVersionsWhile(guard: (slug: string) => boolean): () => void;
  flush(): Promise<void>;
  retrySave(): Promise<void>;
  /**
   * Writes every file of the current workspace again, even text the saver believes is already on disk:
   * repairs the storage after something else wrote into it (a failed zip import).
   */
  rewriteAll(): Promise<void>;
  hasUnsaved(): boolean;
  /** The page is leaving: hand what is not on disk yet to the storage that can keep it. */
  stash(): void;
  /** Every file of the current workspace, as it goes to disk (zip export, copy to a folder). */
  files(): Record<string, string>;
  /** Storage of the open workspace: versions (M5) are read and written there directly. */
  storage(): StorageAdapter | null;
  /** Queues another file under `.arch/` (the generated `context/`) through the same debounced autosave. */
  schedule(path: string, content: FileContent): void;
  /** Something else wrote into `.arch/`: shows the "changed on disk" notice. */
  setExternal(files: string[]): void;
  dismissExternal(): void;
  /**
   * Re-reads the open workspace from disk, keeping the current view when its item still exists.
   * Pending writes are dropped first: they are stale and would overwrite what is on disk now.
   */
  reload(options?: { keepEdits?: boolean }): Promise<string[]>;
  /** What an agent deleted and can still be brought back. */
  trash(): Promise<TrashEntry[]>;
  /** `false`: someone else brought it back (or threw it away) first. */
  restoreDeleted(id: string): Promise<boolean>;
  emptyTrash(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Glue between the workspace files and the editor: keeps every item in memory, mirrors the diagram
 * store into the current diagram and autosaves each changed file through a debounced `Saver`.
 * Switching diagrams reloads the diagram store, so undo history is per visit (it resets on switch).
 */
export function createWorkspace(diagram: DiagramStore, options: { saveDelay?: number; navigation?: { read(adapter: StorageAdapter): import('./navigation').NavigationState | null; write(adapter: StorageAdapter, state: WorkspaceState): void } } = {}): Workspace {
  /** New items on their way to the host. */
  let creating = 0;
  const store = createWorkspaceStore();
  const hooks = new Set<(reload: boolean) => void | Promise<void>>();
  const versionGuards = new Set<(slug: string) => boolean>();
  let session: Session | null = null;
  let saver: Saver | null = null;
  let stopSaver = () => {};
  let stopMirror = () => {};
  let loading = false;
  let collaborativeDiagram: string | null = null;
  let collaborativeDoc: string | null = null;
  const collaborativeDocs = new Map<string, number>();
  /** Serializes `open()` calls: an interleaved second open must not tear down the first's mirror mid-swap. */
  let openChain: Promise<unknown> = Promise.resolve();
  /** Reloads asked for and not finished yet. */
  let reloading = 0;

  store.subscribe((state, previous) => {
    if (session && state.data === session.data && (state.view !== previous.view || state.diagram !== previous.diagram || state.source !== previous.source)) options.navigation?.write(session.adapter, state);
  });

  const data = () => {
    const current = store.getState().data;
    if (!current) throw new Error(uiText("Nenhum workspace aberto."));
    return current;
  };
  const setData = (next: WorkspaceData) => {
    if (session) session.data = next;
    store.setState({ data: next });
  };

  const snapshotOf = (slug: string) => {
    const current = store.getState().data;
    return current ? own(current.diagrams, slug) : undefined;
  };
  /**
   * Content is printed when the write happens and the saver skips text already on disk (seeded with
   * the canonical print at load), so a `.strukt.json` is only rewritten when the diagram's meaning
   * changed: moving nodes rewrites the sidecar. Each closure reads the session current when it was
   * scheduled (see `Session`).
   */
  const scheduleDiagram = (slug: string, parts: { json: boolean; layout: boolean } = { json: true, layout: true }) => {
    if (slug === collaborativeDiagram) return;
    const s = session;
    if (!s || !saver) return;
    if (parts.json) {
      saver.schedule(diagramPath(slug), () => {
        const snapshot = own(s.data.diagrams, slug);
        return snapshot ? printDiagramJson(snapshot.model) : null;
      });
    }
    if (parts.layout) {
      saver.schedule(layoutPath(slug), () => {
        const snapshot = own(s.data.diagrams, slug);
        return snapshot ? printLayout(snapshot.model, snapshot.layout) : null;
      });
    }
  };
  const scheduleItem = (kind: ItemKind, slug: string) => {
    if (kind === 'diagram') return scheduleDiagram(slug);
    if (kind === 'doc' && (slug === collaborativeDoc || collaborativeDocs.has(slug))) return;
    const s = session;
    if (!s || !saver) return;
    saver.schedule(kind === 'doc' ? docPath(slug) : sketchPath(slug), () => own(kind === 'doc' ? s.data.docs : s.data.sketches, slug) ?? null);
  };
  const scheduleManifest = () => {
    const s = session;
    if (!s || !saver) return;
    saver.schedule(MANIFEST_PATH, () => printManifest(s.data.manifest));
  };
  const scheduleLibrary = () => {
    const s = session;
    if (!s || !saver) return;
    saver.schedule(LIBRARY_PATH, () => s.data.library && (s.data.library.components.length || s.data.library.templates.length) ? printLibrary(s.data.library) : null);
  };
  const scheduleAssistants = () => {
    const s = session;
    if (!s || !saver) return;
    saver.schedule(ASSISTANTS_PATH, () => s.data.assistants?.length ? printAssistants(s.data.assistants) : null);
  };
  const scheduleFlows = (slug: string) => {
    const s = session;
    if (!s || !saver) return;
    saver.schedule(flowsPath(slug), () => {
      const flows = own(s.data.flows ?? {}, slug);
      return flows?.length ? printFlows(flows) : null;
    });
  };
  const schedulePerspectives = (slug: string) => {
    const s = session;
    if (!s || !saver) return;
    saver.schedule(perspectivesPath(slug), () => {
      const perspectives = own(s.data.perspectives ?? {}, slug);
      return perspectives?.length ? printPerspectives(perspectives) : null;
    });
  };
  const scheduleEvidence = () => {
    const s = session;
    if (!s || !saver) return;
    saver.schedule(EVIDENCE_PATH, () => s.data.evidence && Object.keys(s.data.evidence).length ? printEvidence(s.data.evidence) : null);
  };
  const scheduleConcerns = () => {
    const s = session;
    if (!s || !saver) return;
    saver.schedule(CONCERNS_PATH, () => s.data.concerns?.length ? printConcerns(s.data.concerns) : null);
  };
  const scheduleShared = () => {
    const s = session;
    if (!s || !saver) return;
    saver.schedule(SHARED_PATH, () => s.data.shared && Object.keys(s.data.shared.entities).length ? printShared(s.data.shared) : null);
  };
  const scheduleBoard = () => {
    const s = session;
    if (!s || !saver) return;
    saver.schedule(BOARD_PATH, () => printBoard(s.data.board));
  };

  /** The lock that refuses a switch; the collaboration's wait for its room never does (a load replaces it). */
  const switchLock = () => {
    const reason = diagram.getState().readOnly;
    return reason === COLLAB_WAITING_LOCK || reason === VIEW_LOCK ? null : reason;
  };

  /**
   * Throws instead of loading while an AI draft locks the diagram store; never mutates `store`. `room`: in a shared
   * session, the slug whose room now owns the diagram (null for none): it is never saved through the adapter, and it
   * stays locked until the collaboration bridge applies the room's state (an edit made before would miss the room).
   */
  const loadSnapshot = (snapshot: DiagramSnapshot, room?: string | null) => {
    const lock = switchLock();
    if (lock) throw new Error(switchLockedMessage(lock));
    if (diagram.getState().readOnly === COLLAB_WAITING_LOCK) diagram.getState().setReadOnly(null);
    loading = true;
    try {
      diagram.getState().load(snapshot);
    } finally {
      loading = false;
    }
    // Defense in depth: `load` above is the only thing that can refuse, but never claim the switch
    // happened unless the store actually holds the new snapshot.
    if (diagram.getState().model !== snapshot.model) throw new Error(switchLockedMessage(diagram.getState().readOnly));
    if (room === undefined) return;
    collaborativeDiagram = room;
    if (room) diagram.getState().setReadOnly(COLLAB_WAITING_LOCK);
  };

  /** `loadSnapshot` for a workspace slug (or the empty diagram), setting `store.diagram` once it sticks. */
  const load = (slug: string | null) => {
    loadSnapshot((slug && snapshotOf(slug)) || emptyDiagram(), session && isCollaborativeSource(session.adapter.label) ? slug : undefined);
    store.setState({ diagram: slug });
  };

  const beforeSwitch = async (reload: boolean) => {
    for (const hook of [...hooks]) await hook(reload);
  };

  const mirror = () =>
    diagram.subscribe((state, prev) => {
      if (loading) return;
      const modelChanged = state.model !== prev.model;
      // `layout.edges` is the router cache (never persisted): a routes-only pass changes the layout
      // object but not `nodes`, and must not flicker the save indicator or copy stale data around.
      // While a gesture is pending, `moveLive` frames are not mirrored (no per-frame copy of the workspace
      // data); the gesture end persists the positions against the layout the gesture started from.
      if (state.pending && !modelChanged) return;
      // Positions filled in on open are not an edit: nothing is written until the person changes something.
      if (!modelChanged && isSeeding(prev.layout.nodes, state.layout.nodes)) return;
      const layoutBase = prev.pending && !state.pending ? prev.pending.layout : prev.layout;
      const nodesChanged = state.layout.nodes !== layoutBase.nodes;
      if (!modelChanged && !nodesChanged) return;
      const { data: current, diagram: slug } = store.getState();
      if (!current || !slug || !own(current.diagrams, slug)) return;
      let flows = current.flows;
      let perspectives = current.perspectives;
      let evidence = current.evidence;
      let concerns = current.concerns;
      let shared = current.shared;
      const diagrams = { ...current.diagrams, [slug]: { model: state.model, layout: state.layout } };
      // At most one `diffModels` per commit, and none unless an id vanished (only a rename/removal can).
      let renameOps: Extract<ReturnType<typeof diffModels>[number], { op: 'rename' }>[] | undefined;
      const renamesOf = () => {
        if (!renameOps) {
          const idsKept = prev.model.order.every((id) => own(state.model.elements, id));
          renameOps = idsKept ? [] : diffModels(prev.model, state.model).filter((op): op is Extract<typeof op, { op: 'rename' }> => op.op === 'rename');
        }
        return renameOps;
      };
      if (modelChanged && flows && own(flows, slug)?.length) {
        const renames = renamesOf();
        if (renames.length) {
          let updated = own(flows, slug)!;
          for (const rename of renames) updated = renameFlowSteps(updated, rename.id, rename.to);
          flows = { ...flows, [slug]: updated };
          scheduleFlows(slug);
        }
      }
      if (modelChanged && perspectives && own(perspectives, slug)?.length) {
        const renames = renamesOf();
        if (renames.length) {
          let updated = own(perspectives, slug)!;
          for (const rename of renames) updated = renamePerspectiveNodes(updated, rename.id, rename.to);
          perspectives = { ...perspectives, [slug]: updated };
          schedulePerspectives(slug);
        }
      }
      if (modelChanged && evidence && own(evidence, slug)) {
        const renames = renamesOf();
        if (renames.length) {
          const refs = { ...own(evidence, slug) };
          for (const rename of renames) if (Object.hasOwn(refs, rename.id)) { refs[rename.to] = refs[rename.id]!; delete refs[rename.id]; }
          evidence = { ...evidence, [slug]: refs };
          scheduleEvidence();
        }
      }
      if (modelChanged && concerns?.some((item) => item.diagram === slug && item.element)) {
        const renames = renamesOf();
        if (renames.length) {
          concerns = concerns.map((item) => {
            if (item.diagram !== slug || !item.element) return item;
            const rename = renames.find((op) => op.id === item.element);
            return rename ? { ...item, element: rename.to } : item;
          });
          scheduleConcerns();
        }
      }
      if (modelChanged && shared && own(shared.views, slug)) {
        const mapping = { ...own(shared.views, slug) };
        const renames = renamesOf();
        for (const rename of renames) if (Object.hasOwn(mapping, rename.id)) { mapping[rename.to] = mapping[rename.id]!; delete mapping[rename.id]; }
        const entities = { ...shared.entities };
        for (const [local, entityId] of Object.entries(mapping)) {
          const el = own(state.model.elements, local);
          const old = own(prev.model.elements, local) ?? own(prev.model.elements, renames.find((op) => op.to === local)?.id ?? '');
          if (!el || !old || !own(entities, entityId)) continue;
          if (el.label === old.label && el.tech === old.tech && el.description === old.description) continue;
          const entity = { ...entities[entityId]!, label: el.label, tech: el.tech, description: el.description };
          entities[entityId] = entity;
          for (const [viewSlug, view] of Object.entries(shared.views)) for (const [other, ref] of Object.entries(view)) {
            if (ref !== entityId || viewSlug === slug) continue;
            const snapshot = own(diagrams, viewSlug);
            if (!snapshot) continue;
            diagrams[viewSlug] = { ...snapshot, model: applyEntity(snapshot.model, other, entity) };
            scheduleDiagram(viewSlug, { json: true, layout: false });
          }
        }
        shared = { ...shared, entities, views: { ...shared.views, [slug]: mapping } };
        scheduleShared();
      }
      if (modelChanged && shared?.viewRelations?.[slug]) {
        const renames = new Map(renamesOf().map((op) => [op.id, op.to]));
        const mapping = followRelationIds(prev.model, state.model, shared.viewRelations[slug], renames);
        const relations = { ...shared.relations };
        for (const [edgeId, relationId] of Object.entries(mapping)) {
          const edge = state.model.edges.find((item) => item.id === edgeId);
          const previousId = Object.entries(shared.viewRelations[slug]).find(([, id]) => id === relationId)?.[0];
          const old = prev.model.edges.find((item) => item.id === previousId);
          const relation = relations[relationId];
          if (!edge || !old || !relation || edge.label === old.label && edge.connector === old.connector) continue;
          const updated = { ...relation, connector: edge.connector, ...(edge.label ? { label: edge.label } : {}) };
          if (!edge.label) delete updated.label;
          relations[relationId] = updated;
          for (const [viewSlug, view] of Object.entries(shared.viewRelations)) for (const [other, ref] of Object.entries(view)) {
            if (ref !== relationId || viewSlug === slug) continue;
            const snapshot = own(diagrams, viewSlug);
            if (!snapshot) continue;
            diagrams[viewSlug] = { ...snapshot, model: applyRelation(snapshot.model, other, updated) };
            scheduleDiagram(viewSlug, { json: true, layout: false });
          }
        }
        shared = { ...shared, relations, viewRelations: { ...shared.viewRelations, [slug]: mapping } };
        scheduleShared();
      }
      setData({ ...current, flows, perspectives, evidence, concerns, shared, diagrams });
      scheduleDiagram(slug, { json: modelChanged, layout: nodesChanged });
    });

  const openDiagram = async (slug: string) => {
    if (!snapshotOf(slug)) return;
    if (store.getState().diagram !== slug) {
      await beforeSwitch(true);
      load(slug);
    } else if (store.getState().view.kind !== 'diagram') {
      await beforeSwitch(false);
    }
    store.setState({ view: { kind: 'diagram' } });
  };

  const close = async () => {
    stopMirror();
    stopMirror = () => {};
    if (saver) {
      const current = saver;
      const stop = stopSaver;
      saver = null;
      stopSaver = () => {};
      await flushAndDispose(current, stop);
    }
  };

  /** The files that are one item and nothing else. */
  const itemPaths = (kind: ItemKind, slug: string) => kind === 'diagram' ? [diagramPath(slug), layoutPath(slug), perspectivesPath(slug), flowsPath(slug)]
    : [kind === 'doc' ? docPath(slug) : sketchPath(slug)];
  /** Items created while the host could not be reached: until the saver writes one, there is nothing to read back. */
  const offlineItems = new Set<string>();
  const neverStored = (kind: ItemKind, slug: string) => offlineItems.has(itemPaths(kind, slug)[0]!) && !saver?.isStored(itemPaths(kind, slug)[0]!);
  /** Deletions from a shared workspace, to give an item back if the host refuses to remove it. */
  let deletions: ItemSnapshot[] = [];
  const refusedListeners = new Set<(snapshot: ItemSnapshot) => void>();
  const removalRefused = (paths: string[]) => {
    // Every deletion the host refused comes back, the newest of each item.
    const refused = new Map(deletions.filter((item) => itemPaths(item.kind, item.slug).some((path) => paths.includes(path))).map((item) => [`${item.kind}:${item.slug}`, item]));
    // Outside the save that found it: restoring saves too.
    setTimeout(() => void (async () => {
      for (const snapshot of refused.values()) {
        try { await api.restore(snapshot); } catch { continue; }
        for (const listener of refusedListeners) listener(snapshot);
      }
    })(), 0);
  };
  const notesCopied = ({ sent, stored, copies }: { sent: string; stored: string; copies: { id: string; copy: string }[] }) => {
    // What was typed while the save was on its way goes to the copy too.
    const current = parseBoard(printBoard(data().board));
    const mine = parseBoard(sent);
    const newest = new Map<string, string | undefined>();
    for (const { id, copy } of copies) {
      const card = current.cards.find((item) => item.id === id);
      if (!card) continue;
      newest.set(copy, card.text);
      card.text = mine.cards.find((item) => item.id === id)?.text;
    }
    const board = parseBoard(mergeJsonTexts(printBoard(mine), printBoard(current), stored) ?? stored);
    for (const card of board.cards) if (newest.has(card.id)) card.text = newest.get(card.id);
    setData({ ...data(), board });
    scheduleBoard();
    showToast(uiText("Outra pessoa mudou a mesma nota: a sua versão ficou numa cópia ao lado."));
  };
  /**
   * Reads what the host stores for an item and returns how to put it into the workspace data (nothing changes until
   * then, so a failed read loses nothing). `content` false keeps the body this tab has (an open room is ahead of the files).
   */
  const readStored = async (adapter: StorageAdapter, entry: { slug: string; title: string }, kind: ItemKind, content: boolean) => {
    const only = printManifest({ ...data().manifest, diagrams: [], docs: [], sketches: [], [ITEM_LIST[kind]]: [entry] });
    const stored = (await loadWorkspace({ ...adapter, read: async (path: string) => path === MANIFEST_PATH ? only : itemPaths(kind, entry.slug).includes(path) ? adapter.read(path) : null }))!.data;
    const main = kind === 'diagram' ? diagramPath(entry.slug) : kind === 'doc' ? docPath(entry.slug) : sketchPath(entry.slug);
    const there = await adapter.read(main) !== null;
    return (into: WorkspaceData): WorkspaceData => {
      const next = { ...into };
      if (!there) return next;
      if (kind === 'doc') { if (content) next.docs = { ...next.docs, [entry.slug]: stored.docs[entry.slug]! }; }
      else if (kind === 'sketch') next.sketches = { ...next.sketches, [entry.slug]: stored.sketches[entry.slug]! };
      else {
        if (content) next.diagrams = { ...next.diagrams, [entry.slug]: stored.diagrams[entry.slug]! };
        if (stored.flows?.[entry.slug]) next.flows = { ...next.flows, [entry.slug]: stored.flows[entry.slug]! };
        if (stored.perspectives?.[entry.slug]) next.perspectives = { ...next.perspectives, [entry.slug]: stored.perspectives[entry.slug]! };
      }
      return next;
    };
  };

  const show = async (view: View) => {
    if (view.kind === 'diagram') {
      const slug = store.getState().diagram;
      if (slug) await openDiagram(slug);
      return;
    }
    await beforeSwitch(false);
    store.setState({ view });
  };

  /** `create`, `remove` and `restore` begun, and still running. */
  let started = 0, running = 0;
  let restoring: Promise<void> = Promise.resolve();

  const api: Workspace = {
    store,

    async prepareSwitch() {
      await beforeSwitch(true);
      await saver?.flush();
      if (saver?.hasPending()) throw new Error(uiText("Não foi possível salvar o workspace atual. Tente salvar novamente antes de trocar de projeto."));
      if (switchLock()) throw new Error(switchLockedMessage(switchLock()));
    },

    open(adapter, init, openOptions = {}) {
      // Everything that can fail while preparing the NEW adapter (read/init/write) runs first; the
      // OLD workspace's mirror and saver are touched only once the new first diagram has actually
      // loaded. Chained on `openChain` so two interleaved `open()` calls can't race and leak a
      // mirror subscription.
      const attempt = openChain.then(async () => {
        const stored = await adapter.snapshot?.();
        const loaded = await loadWorkspace(adapter, stored);
        const opened = loaded?.data ?? init();
        const schema = printDiagramJsonSchema();
        const diskSchema = loaded && !isCollaborativeSource(adapter.label) ? await adapter.read(SCHEMA_PATH) : schema;
        if (!loaded) await writeFiles(adapter, workspaceFiles(opened));
        await beforeSwitch(true);
        if (openOptions.requireSaved && saver) {
          await saver.flush();
          if (saver.hasPending()) throw new Error(uiText("Não foi possível salvar o workspace atual. Tente salvar novamente antes de trocar de projeto."));
        }
        // Re-checked after the last `await`: a lock already in place, or one a hook just engaged
        // during `beforeSwitch`, must not let the workspace pretend it switched — the old mirror,
        // saver and every store field stay exactly as they were.
        if (switchLock()) throw new Error(switchLockedMessage(switchLock()));

        const remembered = options.navigation?.read(adapter);
        const first = remembered?.diagram && own(opened.diagrams, remembered.diagram) ? remembered.diagram : opened.manifest.diagrams[0]?.slug ?? null;
        const wanted = remembered?.view;
        const restoredView: View = wanted?.kind === 'board' ? wanted
          : wanted?.kind === 'doc' && own(opened.docs, wanted.slug) !== undefined ? wanted
          : wanted?.kind === 'sketch' && own(opened.sketches, wanted.slug) !== undefined ? wanted
          : first ? {kind:'diagram'} : {kind:'board'};
        const shared = isCollaborativeSource(adapter.label);
        const snapshot = (first && own(opened.diagrams, first)) || emptyDiagram();

        // No `await` from stopping the old mirror until the new saver and mirror are live: a
        // synchronous load failure re-subscribes the old mirror and rethrows, so the old workspace
        // keeps working exactly as before; past the load, edits are never left unmirrored or unsaved.
        stopMirror();
        stopMirror = () => {};
        try {
          loadSnapshot(snapshot, shared ? first : undefined);
        } catch (err) {
          stopMirror = mirror();
          throw err;
        }

        const previous = saver ? { saver, stop: stopSaver, adapter: session?.adapter } : null;
        saver = null;
        stopSaver = () => {};
        previous?.stop(); // the old saver's status must not overwrite the new workspace's indicator
        session = { data: opened, adapter };
        collaborativeDiagram = shared ? first : null;
        collaborativeDoc = null;
        collaborativeDocs.clear();
        offlineItems.clear();
        deletions = [];
        const remote = adapter as Partial<RemoteAdapter>;
        remote.onRemovalRefused?.((paths) => { if (session?.adapter === adapter) removalRefused(paths); });
        remote.onNotesCopied?.((update) => { if (session?.adapter === adapter) notesCopied(update); });
        store.setState({
          data: opened,
          diagram: first,
          view: restoredView,
          source: { kind: adapter.kind, label: adapter.label },
          save: 'saved',
          saveError: null,
          external: null,
        });
        const next = createSaver(adapter, { delay: options.saveDelay, onSettled: status => { if (saver === next && adapter.kind !== 'memory') analyticsSave(status); } });
        next.seed({ ...workspaceFiles(opened), [SCHEMA_PATH]: diskSchema ?? schema });
        saver = next;
        analyticsWorkspaceChanged();
        stopSaver = next.subscribe(() => store.setState({ save: next.status, saveError: next.error }));
        if (diskSchema !== null && diskSchema !== schema) next.schedule(SCHEMA_PATH, schema);
        stopMirror = mirror();

        // Only now settle the old saver: its queued writes are bound to the old session, so they
        // land in the old storage with the old workspace's content.
        const warnings = [...(loaded?.warnings ?? [])];
        if (previous) {
          if (previous.adapter === adapter) {
            // Same backend whose files were just replaced on purpose (importZip): never write the old workspace back.
            previous.saver.dispose();
          } else {
            await flushAndDispose(previous.saver, () => {});
            if (previous.saver.hasPending()) warnings.push(PREVIOUS_UNSAVED);
          }
        }
        return warnings;
      });
      openChain = attempt.catch(() => {});
      return attempt;
    },

    openDiagram,
    show,

    async splitDiagram(parts, signal, guard = () => true) {
      if (!readChatEdit({ kind: 'split_diagram', summary: uiText("Divisão"), parts })) throw new Error(uiText("Divisão inválida."));
      const before = data();
      const state = diagram.getState();
      const current = store.getState();
      const slug = current.diagram;
      const owner = session;
      if (!owner || !slug || current.view.kind !== 'diagram' || state.readOnly || state.pending) throw new Error(uiText("Abra um diagrama editável para dividir."));
      const snapshots = splitDiagram(state.model, state.layout, parts);
      const files = await owner.adapter.list();
      const trashed = await listTrash(owner.adapter).catch(() => []);
      const occupied = (id: string) => trashed.some(entry => entry.kind === 'diagram' && entry.slug === id) || files.some(path => path.startsWith(`diagrams/${id}.`) || path.startsWith(`versions/${id}/`) || path === `comments/diagram-${id}.json`);
      const folder = before.manifest.diagrams.find(item => item.slug === slug)?.folder;
      let next = renameItem(before, 'diagram', slug, parts[0]!.title);
      const slugs = [slug];
      for (const part of snapshots.slice(1)) {
        // A stale file on disk or a deletion inside its undo window must never be overwritten.
        let title = part.title;
        let added = addItem(next, 'diagram', title, part);
        while ([...versionGuards].some(g => g(added.slug)) || occupied(added.slug) || await exists(owner.adapter, diagramPath(added.slug))) {
          signal.throwIfAborted();
          title = `${part.title} ${crypto.randomUUID().slice(0, 8)}`;
          added = addItem(next, 'diagram', title, part);
        }
        next = renameItem(added.data, 'diagram', added.slug, part.title);
        if (folder) next = { ...next, manifest: moveItem(next.manifest, 'diagram', added.slug, folder) };
        if (before.evidence?.[slug]) next = { ...next, evidence: { ...next.evidence, [added.slug]: Object.fromEntries(Object.entries(before.evidence[slug]!).filter(([id]) => own(part.model.elements, id))) } };
        if (before.shared) {
          const shared = next.shared!;
          const views = { ...shared.views, [added.slug]: Object.fromEntries(Object.entries(before.shared.views[slug] ?? {}).filter(([id]) => own(part.model.elements, id))) };
          const edgeIds = new Set(part.model.edges.map(edge => edge.id));
          next = { ...next, shared: { ...shared, views, ...(shared.viewRelations ? { viewRelations: { ...shared.viewRelations, [added.slug]: Object.fromEntries(Object.entries(before.shared.viewRelations?.[slug] ?? {}).filter(([id]) => edgeIds.has(id))) } } : {}) } };
        }
        slugs.push(added.slug);
      }
      signal.throwIfAborted();
      if (!guard() || session !== owner || data() !== before || store.getState().diagram !== slug || store.getState().view.kind !== 'diagram' || diagram.getState().model !== state.model || diagram.getState().layout.nodes !== state.layout.nodes || diagram.getState().readOnly || diagram.getState().pending) throw new Error(uiText("O workspace mudou durante a resposta. Peça a divisão novamente."));
      const kept = new Set(snapshots[0]!.model.order);
      const ops: DiagramOp[] = state.model.order.filter(id => !state.model.elements[id]!.parentId && !kept.has(id)).map(id => ({ op: 'remove', id }));
      // Nothing below awaits: preparation and validation finish before the first mutation.
      setData(next);
      if (!diagram.getState().apply(ops)) { setData(before); throw new Error(diagram.getState().lastError ?? uiText("Não foi possível dividir o diagrama.")); }
      const applied = data();
      const appliedState = diagram.getState();
      const schedule = () => {
        for (const id of slugs) scheduleDiagram(id);
        scheduleManifest(); scheduleBoard(); scheduleEvidence(); scheduleShared();
      };
      schedule();
      return { slugs, undo: () => {
        if (session !== owner || data() !== applied || store.getState().diagram !== slug || diagram.getState().model !== appliedState.model || diagram.getState().layout.nodes !== appliedState.layout.nodes || diagram.getState().readOnly || diagram.getState().pending || diagram.getState().past.at(-1)?.model !== state.model) throw new Error(uiText("Há alterações posteriores no workspace. Os diagramas foram preservados."));
        diagram.getState().undo();
        setData(before);
        schedule();
      } };
    },

    async create(kind, title, content, folder) {
      const name = title.trim() || uiText("Sem título");
      // Creating never touches what is there: a name whose file exists (another writer's, not in this tab's manifest yet)
      // gets another file, and in a shared workspace the file is claimed on the host before anything is scheduled.
      const owner = session;
      const { view: viewed, diagram: open } = store.getState();
      const taken = new Set(data().manifest[ITEM_LIST[kind]].map((item) => item.slug));
      // A name in the agent's trash stays reserved, so bringing that item back finds its history. A host that takes
      // the creation in one write refuses it itself: asking first would lose an item whose tab closes right away.
      // With one write, the list already on screen picks a free name at once: a tab closing right away keeps the item.
      const held = !owner ? [] : isCollaborativeSource(owner.adapter.label) && owner.adapter.batch ? owner.trashed ?? [] : await listTrash(owner.adapter).catch(() => []);
      for (const entry of held) if (entry.kind === kind) taken.add(entry.slug);
      let slug = uniqueSlug(name, taken);
      let claimed: Record<string, string> = {};
      let inOneWrite = false;
      // The body names the item as typed, not as its file.
      const body = content ?? (kind === 'doc' ? defaultDoc(name) : undefined);
      const built = (at: string) => {
        const item = addItem(data(), kind, at, body);
        const added = renameItem(item.data, kind, at, name);
        return folder ? { ...added, manifest: moveItem(added.manifest, kind, at, folder) } : added;
      };
      while (owner) {
        const path = (kind === 'diagram' ? diagramPath : kind === 'doc' ? docPath : sketchPath)(slug);
        // A delete still inside its undo window keeps the versions of its slug.
        const inUndoWindow = kind === 'diagram' && [...versionGuards].some((guard) => guard(slug));
        // With one write the host itself refuses a taken name, so nothing is read first.
        if (isCollaborativeSource(owner.adapter.label) && owner.adapter.batch || await owner.adapter.read(path).catch(() => null) === null) {
          if (!isCollaborativeSource(owner.adapter.label)) {
            // `versions/<slug>` on disk is then an orphan of a deleted diagram and must not be inherited. Best effort.
            if (kind === 'diagram' && !inUndoWindow) {
              await removeVersions(owner.adapter, slug).catch(() => 0);
              await removeComments(owner.adapter, 'diagram', slug).catch(() => {});
            }
            break;
          }
          const draft = built(slug);
          const text = kind === 'diagram' ? printDiagramJson(draft.diagrams[slug]!.model) : kind === 'doc' ? draft.docs[slug]! : draft.sketches[slug]!;
          try {
            if (owner.adapter.batch) {
              // The whole creation in one request, sent before anything is awaited: closing the tab right after Enter keeps it.
              const files = { [path]: text, ...(kind === 'diagram' ? { [layoutPath(slug)]: printLayout(draft.diagrams[slug]!.model, draft.diagrams[slug]!.layout) } : {}), [MANIFEST_PATH]: printManifest(draft.manifest) };
              creating++;
              store.setState({ save: 'saving' });
              await owner.adapter.batch(Object.entries(files).map(([file, content]) => ({ path: file, text: content, expected: null })), { claim: path })
                .finally(() => { creating--; store.setState({ save: saver?.status ?? 'saved' }); });
              claimed = files;
              inOneWrite = true;
            } else {
              await owner.adapter.write(path, text);
              claimed = { [path]: text };
            }
            if (kind === 'diagram' && !inUndoWindow) {
              await removeVersions(owner.adapter, slug).catch(() => 0);
              await removeComments(owner.adapter, 'diagram', slug).catch(() => {});
            }
            break;
          } catch (error) {
            if (!(error instanceof StorageConflict)) {
              // The host cannot be reached: the item stays on screen, unsaved, under a file name nobody else has.
              slug = `${slug}-${crypto.randomUUID().slice(0, 4)}`;
              offlineItems.add((kind === 'diagram' ? diagramPath : kind === 'doc' ? docPath : sketchPath)(slug));
              break;
            }
          }
        }
        taken.add(slug);
        slug = uniqueSlug(name, taken);
      }
      if (session !== owner) throw new Error(uiText("O workspace mudou durante a preparação. Nenhum item foi criado."));
      saver?.seed(claimed);
      // The host's list may already have come back with this item in it.
      const listed = inOneWrite && data().manifest[ITEM_LIST[kind]].some((item) => item.slug === slug);
      if (!listed) setData(built(slug));
      scheduleItem(kind, slug);
      if (kind === 'diagram') scheduleFlows(slug);
      if (kind === 'diagram') schedulePerspectives(slug);
      if (kind === 'diagram') scheduleEvidence();
      if (kind === 'diagram') scheduleConcerns();
      if (kind === 'diagram') scheduleShared();
      scheduleManifest();
      scheduleBoard();
      if (session && isCollaborativeSource(session.adapter.label)) {
        await saver?.flush();
        if (saver?.hasPending()) throw new Error(uiText("Salve o novo item antes de iniciar a colaboração."));
      }
      // Saving can take long on a slow network: whatever the person opened meanwhile stays open.
      if (store.getState().view === viewed && store.getState().diagram === open) {
        if (kind === 'diagram') await openDiagram(slug);
        else await show({ kind, slug });
      }
      // Creating an empty item alone is not activation.
      return slug;
    },

    async createItems(items, expected, signal, guard = () => true) {
      const before = data(), owner = session;
      const valid = () => !!owner && session === owner && data() === before && before.manifest === expected && !diagram.getState().readOnly && !diagram.getState().pending && !signal.aborted && guard();
      if (!valid()) throw new Error(uiText("O workspace mudou ou está em modo somente leitura. Peça a criação novamente."));
      if (!items.length || items.length > 8 || items.some(item => !item.title.trim() || item.title.length > 120 || item.folder && !normalizeFolder(item.folder))) throw new Error(uiText("Criação inválida: use até oito itens com título e pasta válidos."));
      const files = await owner!.adapter.list();
      const trashed = await listTrash(owner!.adapter).catch(() => []);
      let next = before;
      const created: RemovedItem[] = [];
      for (const item of items) {
        signal.throwIfAborted();
        const key = ITEM_LIST[item.kind];
        const taken = new Set(next.manifest[key].map(entry => entry.slug));
        for (const entry of trashed) if (entry.kind === item.kind) taken.add(entry.slug);
        for (const path of files) {
          const match = new RegExp(`^${key}/([^/.]+)[.]`).exec(path);
          if (match) taken.add(match[1]!);
          if (item.kind === 'diagram') {
            const extra = /^(?:versions\/([^/]+)\/|comments\/diagram-([^/]+)[.]json$)/.exec(path);
            if (extra) taken.add((extra[1] ?? extra[2])!);
          }
        }
        let slug = uniqueSlug(item.title, taken);
        const pathOf = item.kind === 'diagram' ? diagramPath : item.kind === 'doc' ? docPath : sketchPath;
        while ((item.kind === 'diagram' && [...versionGuards].some(g => g(slug))) || await exists(owner!.adapter, pathOf(slug))) {
          signal.throwIfAborted(); taken.add(slug); slug = uniqueSlug(item.title, taken);
        }
        const added = addItem(next, item.kind, slug, item.content);
        next = renameItem(added.data, item.kind, added.slug, item.title.trim());
        if (item.folder) next = { ...next, manifest: moveItem(next.manifest, item.kind, added.slug, item.folder) };
        created.push({ kind: item.kind, slug: added.slug, title: item.title.trim() });
      }
      if (!valid()) throw new Error(uiText("O workspace mudou durante a preparação. Nenhum item foi criado."));
      const applied = { ...next, board: reconcileBoard(next.board, next.manifest) };
      const fingerprint = (current: WorkspaceData, item: RemovedItem) => {
        if (item.kind === 'doc') return own(current.docs, item.slug);
        if (item.kind === 'sketch') return own(current.sketches, item.slug);
        const snapshot = own(current.diagrams, item.slug);
        return snapshot ? printDiagramJson(snapshot.model) + printLayout(snapshot.model, snapshot.layout) : undefined;
      };
      const original = created.map(item => fingerprint(applied, item));
      const schedule = () => { for (const item of created) scheduleItem(item.kind, item.slug); scheduleManifest(); scheduleBoard(); };
      // Every item and slug is prepared before this single synchronous commit.
      setData(applied); schedule();
      return { created, undo: () => {
        const current = data();
        if (session !== owner || current.manifest !== applied.manifest || current.board !== applied.board || diagram.getState().readOnly || diagram.getState().pending || created.some((item, i) => fingerprint(current, item) !== original[i])) throw new Error(uiText("Há alterações posteriores nos itens criados. O workspace foi preservado."));
        if (created.some(item => item.kind === 'diagram' && item.slug === collaborativeDiagram || item.kind === 'doc' && (item.slug === collaborativeDoc || collaborativeDocs.has(item.slug)))) throw new Error(uiText("Feche o item compartilhado antes de desfazer sua criação."));
        const state = store.getState();
        let restored = current;
        for (const item of created) restored = removeItem(restored, item.kind, item.slug);
        const openCreatedDiagram = created.some(item => item.kind === 'diagram' && item.slug === state.diagram);
        if (openCreatedDiagram) load(before.manifest.diagrams[0]?.slug ?? null);
        const viewingCreated = state.view.kind === 'diagram' ? openCreatedDiagram : state.view.kind !== 'board' && created.some(item => item.kind === state.view.kind && 'slug' in state.view && item.slug === state.view.slug);
        if (viewingCreated) store.setState({ view: { kind: 'board' } });
        setData({ ...restored, manifest: before.manifest, board: before.board }); schedule();
      } };
    },

    organize(ops, expected) {
      const before = data(), owner = session;
      if (!owner || before.manifest !== expected || diagram.getState().readOnly) throw new Error(uiText("O workspace mudou ou está em modo somente leitura. Peça a organização novamente."));
      const manifest = organizeWorkspace(before.manifest, ops);
      const board = reconcileBoard(before.board, manifest);
      setData({ ...before, manifest, board }); scheduleManifest(); scheduleBoard();
      return () => {
        const current = data();
        if (session !== owner || current.manifest !== manifest || current.board !== board || diagram.getState().readOnly) throw new Error(uiText("Há alterações posteriores na organização. O workspace foi preservado."));
        setData({ ...current, manifest: before.manifest, board: before.board }); scheduleManifest(); scheduleBoard();
      };
    },

    rename(kind, slug, title) {
      const name = title.trim();
      if (!name) return;
      setData(renameItem(data(), kind, slug, name));
      scheduleManifest();
    },

    moveItem(kind, slug, folder) {
      setData({ ...data(), manifest: moveItem(data().manifest, kind, slug, folder) });
      scheduleManifest();
    },

    createFolder(kind, path) {
      setData({ ...data(), manifest: createFolder(data().manifest, kind, path) });
      scheduleManifest();
    },

    renameFolder(kind, from, to) {
      setData({ ...data(), manifest: renameFolder(data().manifest, kind, from, to) });
      scheduleManifest();
    },

    deleteFolder(kind, path) {
      setData({ ...data(), manifest: deleteFolder(data().manifest, kind, path) });
      scheduleManifest();
    },

    async remove(kind, slug) {
      const { view, diagram: current } = store.getState();
      const switching = kind === 'diagram' && current === slug;
      if (switching) {
        await beforeSwitch(true);
        // Checked before anything is mutated: refusing after removing the item would delete its
        // files and slug while the diagram store still holds the old (locked) diagram.
        if (switchLock()) throw new Error(switchLockedMessage(switchLock()));
      }
      const s = session;
      const shared = !!s && isCollaborativeSource(s.adapter.label);
      let snapshot = snapshotItem(data(), kind, slug);
      const gone: Record<string, string> = {};
      if (s && shared) {
        // What this tab still has to save goes first: after it, the host's copy is the newest there is.
        await saver?.flush();
        // An open room writes these files, not this saver, and may be ahead of them; anything else is read back.
        const live = kind === 'diagram' ? collaborativeDiagram === slug && view.kind === 'diagram'
          : kind === 'doc' && (collaborativeDocs.has(slug) || collaborativeDoc === slug && view.kind === 'doc' && view.slug === slug);
        const entry = data().manifest[ITEM_LIST[kind]].find((item) => item.slug === slug);
        // Every read comes before the first change: one that fails leaves the item where it was. What is removed is
        // read before what Undo gives back, so a write in between keeps the item instead of being lost.
        const unsaved = neverStored(kind, slug);
        if (!unsaved) for (const path of itemPaths(kind, slug)) {
          const text = await s.adapter.read(path);
          if (text !== null) gone[path] = text;
        }
        const stored = entry && !unsaved ? await readStored(s.adapter, entry, kind, !live) : null;
        (s.adapter as Partial<RemoteAdapter>).pinRemovals?.(gone);
        if (stored) setData(stored(data()));
        snapshot = snapshotItem(data(), kind, slug);
        if (kind === 'diagram' && collaborativeDiagram === slug) collaborativeDiagram = null;
        if (kind === 'doc') { if (collaborativeDoc === slug) collaborativeDoc = null; collaborativeDocs.delete(slug); }
      }
      const next = removeItem(data(), kind, slug);
      if (shared && snapshot) deletions = [...deletions.slice(-19), snapshot];
      setData(next);
      scheduleItem(kind, slug);
      // The files leave in the same batch as the list: never a listed item whose file is already gone.
      for (const path of Object.keys(gone)) saver?.schedule(path, null);
      if (kind === 'diagram') scheduleFlows(slug);
      if (kind === 'diagram') schedulePerspectives(slug);
      if (kind === 'diagram') scheduleEvidence();
      if (kind === 'diagram') scheduleConcerns();
      if (kind === 'diagram') scheduleShared();
      scheduleManifest();
      scheduleBoard();
      if (shared) await saver?.flush();
      if (switching) {
        const fallback = next.manifest.diagrams[0]?.slug ?? null;
        load(fallback);
        if (view.kind === 'diagram') store.setState({ view: fallback ? { kind: 'diagram' } : { kind: 'board' } });
      }
      if (view.kind === kind && 'slug' in view && view.slug === slug) store.setState({ view: { kind: 'board' } });
      return snapshot;
    },

    onDeletionRefused(listener) {
      refusedListeners.add(listener);
      return () => void refusedListeners.delete(listener);
    },

    async restore(snapshot) {
      const taken = () => new Error(uiText("Já existe um item com esse nome; não foi possível desfazer."));
      const preview = restoreItem(data(), snapshot);
      if (!preview) throw taken();
      const owner = session;
      const shared = !!owner && isCollaborativeSource(owner.adapter.label);
      // A deletion still waiting to be confirmed goes first, so the reads below see the host after it.
      if (shared) await saver?.flush();
      // Read first: a failed read leaves everything as it was, and the person can undo again.
      // A file that is there is newer than this snapshot: it is kept, never written over.
      const entry = preview.manifest[ITEM_LIST[snapshot.kind]].find((item) => item.slug === snapshot.slug)!;
      const stored = shared && !neverStored(snapshot.kind, snapshot.slug) ? await readStored(owner.adapter, entry, snapshot.kind, true) : null;
      if (session !== owner) throw new Error(uiText("O workspace mudou; não dá para desfazer a exclusão."));
      const restored = restoreItem(data(), snapshot);
      if (!restored) throw taken();
      setData(stored ? stored(restored) : restored);
      // A removal the host applied may never have been confirmed: write the files again either way.
      // The list and the board too: unconfirmed, the saver still holds the old ones and would skip writing them.
      if (shared) for (const path of [...itemPaths(snapshot.kind, snapshot.slug), MANIFEST_PATH, BOARD_PATH]) saver?.forget(path);
      scheduleItem(snapshot.kind, snapshot.slug);
      if (snapshot.kind === 'diagram') {
        scheduleFlows(snapshot.slug);
        schedulePerspectives(snapshot.slug);
        scheduleEvidence();
        scheduleConcerns();
        scheduleShared();
      }
      scheduleManifest();
      scheduleBoard();
      if (shared) {
        await saver?.flush();
        // Not stored yet ("Não salvo"): a room opened now would start from files the host does not have.
        if (saver?.hasPending()) return;
      }
      if (snapshot.kind === 'diagram') await openDiagram(snapshot.slug);
      else await show({ kind: snapshot.kind, slug: snapshot.slug });
    },

    setName(name) {
      const trimmed = name.trim();
      if (!trimmed) return;
      setData({ ...data(), manifest: { ...data().manifest, name: trimmed } });
      scheduleManifest();
    },

    setDetails(details) {
      const lock = diagram.getState().readOnly;
      if (lock) throw new Error(lock);
      const name = details.name.trim();
      if (!name || name.length > 100) throw new Error(uiText("Use um nome entre 1 e 100 caracteres."));
      if (details.description.length > 1000) throw new Error(uiText("A descrição deve ter até 1000 caracteres."));
      if (details.logo !== null && !isWorkspaceLogo(details.logo)) throw new Error(uiText("Escolha uma imagem PNG, JPG ou WebP válida."));
      const manifest = { ...data().manifest, name };
      if (details.description.trim()) manifest.description = details.description.trim();
      else delete manifest.description;
      if (details.logo) manifest.logo = details.logo;
      else delete manifest.logo;
      setData({ ...data(), manifest });
      scheduleManifest();
    },

    setDoc(slug, text) {
      const current = data();
      const existing = own(current.docs, slug);
      if (existing === undefined || existing === text) return;
      setData({ ...current, docs: { ...current.docs, [slug]: text } });
      scheduleItem('doc', slug);
      analyticsEdit('doc', text.trim().length >= 20);
    },
    setLibrary(library) {
      const lock = diagram.getState().readOnly;
      if (lock) throw new Error(lock);
      const validated = parseLibrary(printLibrary(library));
      setData({ ...data(), library: validated });
      scheduleLibrary();
    },
    async setAssistants(assistants) {
      const lock = diagram.getState().readOnly;
      if (lock) throw new Error(lock);
      const invalid = await checkAssistants(assistants);
      if (invalid) throw new Error(invalid);
      setData({ ...data(), assistants });
      scheduleAssistants();
    },

    async adoptDisk(adapter, path, sent, disk, prefer = 'cloud') {
      const s = session;
      if (!s || !saver || s.adapter !== adapter) return false;
      if (path === MANIFEST_PATH) {
        await api.applyRemoteManifest({ base: sent, theirs: disk });
        if (session !== s) return false;
        saver.seed({ [path]: disk });
        scheduleManifest();
        return true;
      }
      const { join } = await import('./join');
      const [, kind, slug] = /^(docs|sketches|diagrams)\/(.+?)(?:\.md|\.excalidraw|\.strukt\.json|\.layout\.json)$/.exec(path) ?? [];
      for (let attempt = 0; attempt < 5; attempt++) {
        if (session !== s) return false;
        const current = workspaceFiles(s.data)[path];
        if (current === undefined) return false;
        const next = current === sent ? disk : join(path, sent, current, disk, prefer).text ?? current;
        if ((kind === 'docs' || kind === 'sketches') && slug) {
          saver.seed({ [path]: disk });
          setData({ ...s.data, [kind]: { ...s.data[kind], [slug]: next } });
          scheduleItem(kind === 'docs' ? 'doc' : 'sketch', slug);
          return true;
        }
        const files = { ...workspaceFiles(s.data), [path]: next };
        const loaded = (await loadWorkspace({ ...s.adapter, read: async (file: string) => files[file] ?? null }))?.data;
        if (!loaded || session !== s) return false;
        // Something was edited while the files were read: merge again over what is on screen now.
        if (workspaceFiles(s.data)[path] !== current) continue;
        saver.seed({ [path]: disk });
        if (kind === 'diagrams' && slug) {
          const snapshot = own(loaded.diagrams, slug);
          if (!snapshot) return false;
          if (slug === store.getState().diagram) {
            const state = diagram.getState();
            if (state.readOnly || state.pending) return false;
            const ops = diffModels(state.model, snapshot.model);
            const positions = Object.fromEntries(Object.entries(snapshot.layout.nodes).filter(([id]) => own(snapshot.model.elements, id)));
            if (!state.apply(ops, positions)) return false;
          } else setData({ ...s.data, diagrams: { ...s.data.diagrams, [slug]: snapshot } });
          scheduleDiagram(slug);
          return true;
        }
        const flows = /^diagrams\/(.+)\.(flows|perspectives)\.json$/.exec(path);
        const field = flows ? flows[2] as 'flows' | 'perspectives'
          : ({ [BOARD_PATH]: 'board', [EVIDENCE_PATH]: 'evidence', [CONCERNS_PATH]: 'concerns', [SHARED_PATH]: 'shared', [LIBRARY_PATH]: 'library', [ASSISTANTS_PATH]: 'assistants' } as const)[path];
        if (!field) return false;
        setData({ ...s.data, [field]: loaded[field] });
        saver.schedule(path, () => workspaceFiles(s.data)[path] ?? null);
        return true;
      }
      return false;
    },

    async applyRemoteManifest({ base, theirs }) {
      const s = session;
      const unchanged = { removed: [] };
      if (!s) return unchanged;
      const read = (text: string) => { try { return parseManifest(text).manifest; } catch { return null; } };
      const other = read(theirs);
      if (!other) return unchanged;
      const ancestor = base === null ? null : read(base);
      const merged = () => mergeManifests(ancestor, s.data.manifest, other);
      const known = (kind: ItemKind, slug: string) => s.data.manifest[ITEM_LIST[kind]].some((item) => item.slug === slug);
      const fresh = merged();
      const added = ITEM_KINDS.map((kind) => fresh[ITEM_LIST[kind]].filter((item) => !known(kind, item.slug)));
      let loaded: WorkspaceData | null = null;
      if (added.some((list) => list.length)) {
        // Only the new items' files are read: every other file keeps the baseline this guest saves against.
        const only = printManifest({ version: fresh.version, name: fresh.name, diagrams: added[0]!, docs: added[1]!, sketches: added[2]! });
        const items = { ...s.adapter, read: async (path: string) => path === MANIFEST_PATH ? only : /^(diagrams|docs|sketches)\//.test(path) ? s.adapter.read(path) : null };
        loaded = (await loadWorkspace(items))?.data ?? null;
        if (session !== s) return unchanged;
      }
      // The list may have moved while the files loaded: merge again over what is current.
      const final = merged();
      const removed: RemovedItem[] = [];
      let next = s.data;
      for (const kind of ITEM_KINDS) for (const item of next.manifest[ITEM_LIST[kind]]) {
        if (final[ITEM_LIST[kind]].some((entry) => entry.slug === item.slug)) continue;
        removed.push({ kind, slug: item.slug, title: item.title });
        next = removeItem(next, kind, item.slug);
      }
      const bring = <T>(from: Record<string, T> | undefined, into: Record<string, T> | undefined, kind: ItemKind): Record<string, T> | undefined => {
        if (!from) return into;
        const out = { ...into };
        for (const [slug, value] of Object.entries(from)) if (final[ITEM_LIST[kind]].some((entry) => entry.slug === slug) && !Object.hasOwn(out, slug)) out[slug] = value;
        return out;
      };
      const flows = bring(loaded?.flows, next.flows, 'diagram');
      const perspectives = bring(loaded?.perspectives, next.perspectives, 'diagram');
      next = {
        ...next, manifest: final,
        diagrams: bring(loaded?.diagrams, next.diagrams, 'diagram')!,
        docs: bring(loaded?.docs, next.docs, 'doc')!,
        sketches: bring(loaded?.sketches, next.sketches, 'sketch')!,
        ...(flows ? { flows } : {}), ...(perspectives ? { perspectives } : {}),
        board: reconcileBoard(next.board, final),
      };
      if (!removed.length && printManifest(final) === printManifest(s.data.manifest) && !loaded) return unchanged;
      // Someone else wrote these: the next save must not be skipped for reading like the last one from here.
      saver?.forget(MANIFEST_PATH);
      added.forEach((list, index) => { for (const item of list) for (const path of itemPaths(ITEM_KINDS[index]!, item.slug)) saver?.forget(path); });
      setData(next);
      // A list write scheduled before this still names what was removed; write the merged one instead.
      if (removed.length) scheduleManifest();
      const { view, diagram: open } = store.getState();
      const lostDiagram = removed.some((item) => item.kind === 'diagram' && item.slug === open);
      const lostView = view.kind !== 'board' && view.kind !== 'diagram' && removed.some((item) => item.kind === view.kind && item.slug === view.slug);
      if (lostDiagram) {
        try { await beforeSwitch(true); } catch { /* the diagram is gone: nothing typed for it matters */ }
        try { load(final.diagrams[0]?.slug ?? null); } catch { /* a lock refuses the load: the Overview below still replaces the view */ }
      }
      if ((lostDiagram && view.kind === 'diagram') || lostView) store.setState({ view: { kind: 'board' } });
      return { removed };
    },

    isLocalEdit(slug) {
      return !loading && store.getState().diagram === slug;
    },

    setCollaborativeItem(kind, slug) {
      if (kind === 'diagram') collaborativeDiagram = slug;
      else collaborativeDoc = slug;
    },

    registerCollaborativeDoc(slug) {
      collaborativeDocs.set(slug, (collaborativeDocs.get(slug) ?? 0) + 1);
      let registered = true;
      return () => {
        if (!registered) return;
        registered = false;
        const count = collaborativeDocs.get(slug) ?? 0;
        if (count <= 1) collaborativeDocs.delete(slug);
        else collaborativeDocs.set(slug, count - 1);
      };
    },

    applyCollaborativeDiagram(slug, remote) {
      const current = data();
      if (!own(current.diagrams, slug)) return;
      const open = store.getState().diagram === slug;
      const state = diagram.getState();
      // Share identity with what is already shown, so untouched elements/boxes/routes do not re-render.
      const snapshot = shareWithPrevious(open ? { model: state.model, layout: state.layout } : current.diagrams[slug]!, remote);
      const same = snapshot.model === state.model && snapshot.layout === state.layout;
      if (open && same) return;
      setData({ ...current, diagrams: { ...current.diagrams, [slug]: snapshot } });
      if (!open) return;
      // Undo/redo restore whole snapshots, so any surviving one would revert (or delete) remote work for every
      // peer: a remote update always clears the local history, even though element identity is shared above.
      loading = true;
      try {
        diagram.setState({
          model: snapshot.model,
          layout: snapshot.layout,
          selection: {
            nodes: state.selection.nodes.filter((id) => own(snapshot.model.elements, id)),
            edges: state.selection.edges.filter((id) => snapshot.model.edges.some((edge) => edge.id === id)),
          },
          past: [], future: [],
          // A drag in progress stays a gesture (rebased on the remote state), so the outbox keeps throttling it.
          pending: state.pending ? { model: snapshot.model, layout: snapshot.layout } : null,
        });
      } finally { loading = false; }
    },

    applyCollaborativeDoc(slug, text) {
      const current = data();
      if (own(current.docs, slug) === undefined || current.docs[slug] === text) return;
      setData({ ...current, docs: { ...current.docs, [slug]: text } });
    },

    setSketch(slug, text) {
      const current = data();
      const existing = own(current.sketches, slug);
      if (existing === undefined || existing === text) return;
      setData({ ...current, sketches: { ...current.sketches, [slug]: text } });
      scheduleItem('sketch', slug);
      analyticsEdit('sketch', analyticsEnabled() && sketchHasContent(text));
    },

    setFlows(slug, flows) {
      const current = data();
      if (!own(current.diagrams, slug)) return;
      setData({ ...current, flows: { ...current.flows, [slug]: flows } });
      scheduleFlows(slug);
    },

    setPerspectives(slug, perspectives) {
      const current = data();
      if (!own(current.diagrams, slug)) return;
      setData({ ...current, perspectives: { ...current.perspectives, [slug]: perspectives } });
      schedulePerspectives(slug);
    },

    async setLevels(slug, levels) {
      const { applyLevels } = await import('../perspectives/applyLevels');
      const current = data();
      const snapshot = own(current.diagrams, slug);
      if (!snapshot) return;
      const shared = current.shared ?? emptyShared();
      const next = applyLevels(shared, slug, snapshot.model, levels, () => crypto.randomUUID().replace(/-/g, '').slice(0, 16));
      if (next === shared) return;
      setData({ ...current, shared: next });
      scheduleShared();
    },

    setEvidence(slug, id, refs) {
      const current = data();
      if (!own(current.diagrams, slug)) return;
      const entries = { ...evidenceFor(current, slug) };
      if (refs.length) entries[id] = refs;
      else delete entries[id];
      const evidence = { ...current.evidence, [slug]: entries };
      if (!Object.keys(entries).length) delete evidence[slug];
      setData({ ...current, evidence });
      scheduleEvidence();
    },

    linkEntity(slug, localId, entityId) {
      const current = data();
      const el = own(current.diagrams, slug)?.model.elements[localId];
      if (!el) return;
      const shared = current.shared ?? emptyShared();
      const mapping = { ...own(shared.views, slug) };
      if (entityId === null) delete mapping[localId];
      else mapping[localId] = entityId;
      const entities = { ...shared.entities };
      if (entityId && !own(entities, entityId)) entities[entityId] = { id: entityId, label: el.label ?? el.id, ...(el.tech ? { tech: el.tech } : {}), ...(el.description ? { description: el.description } : {}) };
      setData({ ...current, shared: { ...shared, entities, views: { ...shared.views, [slug]: mapping } } });
      scheduleShared();
      if (entityId && own(shared.entities, entityId) && diagram.getState().model === current.diagrams[slug]?.model) {
        const entity = shared.entities[entityId]!;
        diagram.getState().apply([{ op: 'update', id: localId, set: { label: entity.label ?? null, tech: entity.tech ?? null, description: entity.description ?? null } }]);
      }
    },

    linkRelation(slug, edgeId, relationId) {
      const current = data();
      const edge = own(current.diagrams, slug)?.model.edges.find((item) => item.id === edgeId);
      if (!edge) return;
      const shared = current.shared ?? emptyShared();
      const view = own(shared.views, slug) ?? {};
      const from = own(view, edge.from);
      const to = own(view, edge.to);
      if (relationId && (!from || !to)) return;
      const mapping = { ...shared.viewRelations?.[slug] };
      if (relationId === null) delete mapping[edgeId];
      else mapping[edgeId] = relationId;
      const relations = { ...shared.relations };
      if (relationId && !own(relations, relationId)) relations[relationId] = { id: relationId, from: from!, to: to!, connector: edge.connector, ...(edge.label ? { label: edge.label } : {}) };
      const existing = relationId ? own(shared.relations ?? {}, relationId) : undefined;
      if (existing && (existing.from !== from || existing.to !== to)) return;
      setData({ ...current, shared: { ...shared, relations, viewRelations: { ...shared.viewRelations, [slug]: mapping } } });
      scheduleShared();
      if (existing && diagram.getState().model === current.diagrams[slug]?.model) {
        diagram.getState().apply([{ op: 'update_edge', edgeId, set: { connector: existing.connector, label: existing.label ?? null } }]);
      }
    },

    setEntityTags(entityId, tags) {
      const current = data();
      const shared = current.shared;
      const entity = own(shared?.entities ?? {}, entityId);
      if (!shared || !entity) return;
      setData({ ...current, shared: { ...shared, entities: { ...shared.entities, [entityId]: { ...entity, tags: [...new Set(tags)] } } } });
      scheduleShared();
    },

    setRelationDetails(relationId, set) {
      const current = data();
      const shared = current.shared;
      const relation = own(shared?.relations ?? {}, relationId);
      if (!shared || !relation) return;
      const updated = { ...relation, ...set };
      if (!updated.tech) delete updated.tech;
      if (!updated.description) delete updated.description;
      setData({ ...current, shared: { ...shared, relations: { ...shared.relations, [relationId]: updated } } });
      scheduleShared();
    },

    setConcerns(concerns) {
      setData({ ...data(), concerns });
      scheduleConcerns();
    },

    updateBoard(update) {
      const current = data();
      const board = update(current.board);
      if (board === current.board) return;
      setData({ ...current, board });
      scheduleBoard();
    },

    onBeforeSwitch(hook) {
      hooks.add(hook);
      return () => hooks.delete(hook);
    },

    keepVersionsWhile(guard) {
      versionGuards.add(guard);
      return () => versionGuards.delete(guard);
    },

    flush: () => saver?.flush() ?? Promise.resolve(),
    retrySave: () => saver?.retry() ?? Promise.resolve(),
    rewriteAll() {
      const s = session;
      if (!s || !saver) return Promise.resolve();
      saver.forget();
      scheduleManifest();
      scheduleBoard();
      for (const kind of ITEM_KINDS) for (const { slug } of s.data.manifest[ITEM_LIST[kind]]) scheduleItem(kind, slug);
      for (const { slug } of s.data.manifest.diagrams) {
        scheduleFlows(slug);
        schedulePerspectives(slug);
      }
      scheduleEvidence();
      scheduleConcerns();
      scheduleShared();
      scheduleLibrary();
      scheduleAssistants();
      return saver.flush();
    },
    hasUnsaved: () => creating > 0 || (saver?.hasPending() ?? false),
    stash() { if (saver) session?.adapter.stash?.(saver.unwritten()); },
    files: () => workspaceFiles(data()),
    // `session` (not a separate variable) is the single source of truth for "the open workspace's
    // adapter": it is swapped atomically with `saver` and the store's `data` inside `open()`, so a
    // read here always matches whichever session is current, never a torn mix of the two.
    storage: () => session?.adapter ?? null,
    // Forwards to whichever `saver` is live right now (the current session's), exactly like the
    // scheduleX helpers above. The content closure itself must bind to a captured session/data
    // snapshot, not to this mutable module state, or a write still queued when `open()` swaps
    // sessions would read the new workspace's data once the old saver finally flushes it.
    schedule: (path, content) => saver?.schedule(path, content),

    setExternal(files) {
      if (files.length) store.setState({ external: { files: [...files].sort() } });
    },

    dismissExternal() {
      store.setState({ external: null });
    },

    async trash() {
      if (!session) return [];
      // A folder opened in the browser has nothing else running to expire its trash. Elsewhere the host does, by its
      // own clock: this device's may be wrong.
      if (session.adapter.expiresTrash) await emptyTrash(session.adapter, 'expired').catch(() => {});
      return session.trashed = await listTrash(session.adapter);
    },

    async emptyTrash() {
      if (!session) return;
      await emptyTrash(session.adapter);
      session.trashed = [];
    },

    restoreDeleted(id) {
      // One at a time: each rewrites the list, and two at once would drop the first item from it.
      const run = restoring.then(async () => {
        if (!session) return true;
        await saver?.flush();
        const back = await restoreTrash(session.adapter, id);
        await api.reload();
        return back !== null;
      });
      restoring = run.then(() => {}, () => {});
      return run;
    },

    reload({ keepEdits = false } = {}) {
      const startedBefore = started;
      const behind = reloading++ > 0;
      const run = openChain.then(async () => {
        // What the read just before this one merged is not written yet, and this one would take the disk's list over it.
        if (behind) await saver?.flush();
        const s = session, held = saver;
        if (!s || !held) return [];
        if (switchLock()) throw new Error(switchLockedMessage(switchLock()));
        // `keepEdits` (the server rewrote the workspace by itself) drops nothing: it gives up while something
        // is unsaved, or being created or removed, and the caller tries again later.
        const overtaken = () => keepEdits && (running > 0 || started !== startedBefore);
        // Never shown: the only caller that asks for `keepEdits` tries again.
        const changed = () => new Error('The workspace changed while it was being read.');
        if (keepEdits && (held.hasPending() || diagram.getState().pending || overtaken())) throw changed();
        const before = workspaceFiles(s.data);
        const storedBefore = held.known();
        // Nothing is written by itself until what is typed while the disk is read has met what is there.
        held.hold();
        try {
          for (;;) {
            // A write already on its way is read after it.
            await held.idle();
            const again = await s.adapter.reread?.();
            const answer = again ? again.read : await s.adapter.snapshot?.();
            // Before anything is taken from the answer: what the person started while it was on the way wins.
            if (overtaken()) throw changed();
            const loaded = await loadWorkspace(s.adapter, answer);
            if (!loaded) throw new Error(uiText("O workspace não existe mais no disco."));
            await beforeSwitch(true);
            const { join } = await import('./join');
            const disk = workspaceFiles(loaded.data);
            // A browser folder keeps the screen and sets the disk's version aside; shared storage keeps what is
            // stored and sets aside what was typed.
            const prefer = s.adapter.keepAside ? 'cloud' as const : 'folder' as const;
            const shared = isCollaborativeSource(s.adapter.label);
            // The open room owns these: the tab is ahead of the files.
            const roomPaths = shared ? [...[...collaborativeDocs.keys(), ...(collaborativeDoc ? [collaborativeDoc] : [])].map((slug) => docPath(slug)),
              ...(collaborativeDiagram ? [diagramPath(collaborativeDiagram), layoutPath(collaborativeDiagram)] : [])] : [];
            let screen: WorkspaceData, now: Record<string, string>, next: WorkspaceData, aside: [string, string][];
            /** Per file, what the screen and the disk both come from. */
            let base: Record<string, string | undefined>;
            let paths: Set<string>;
            do {
              screen = s.data;
              now = workspaceFiles(screen);
              const files = { ...disk };
              aside = [];
              let kept = false;
              const known = held.known();
              paths = new Set([...Object.keys(before), ...Object.keys(now), ...roomPaths]);
              // The screen as the read began, except where this tab saved since: that text is not a change from outside.
              base = {};
              for (const path of paths) {
                const stored = known.get(path);
                base[path] = stored !== undefined && stored !== storedBefore.get(path) ? stored : before[path];
              }
              for (const path of paths) {
                const mine = now[path], theirs = disk[path], room = roomPaths.includes(path);
                if (mine === base[path] && !room) continue;
                kept = true;
                if (mine === undefined) delete files[path];
                else if (room || (theirs === undefined && base[path] === undefined)) files[path] = mine;
                // Deleted there while edited here: it stays deleted, and the text is set aside.
                else if (theirs === undefined) aside.push([path, mine]);
                else {
                  const merged = join(path, base[path] ?? null, mine, theirs, prefer);
                  files[path] = merged.text ?? theirs;
                  if (merged.conflict) aside.push([path, prefer === 'cloud' ? theirs : mine]);
                }
              }
              const read = async (path: string) => files[path] ?? null;
              next = kept ? (await loadWorkspace({ ...s.adapter, read, write: async () => {} }, read))!.data : loaded.data;
              // Something was edited while the files were read: meet again over what is on screen now.
            } while (s.data !== screen);
            if (session !== s) return [];
            if (switchLock()) throw new Error(switchLockedMessage(switchLock()));
            const keep = (s.adapter.keepAside ?? s.adapter.keepRefused)?.bind(s.adapter);
            // Nowhere to put the version that would lose: show neither, and try again later.
            if (overtaken()) throw changed();
            if (aside.length && !keep) throw new Error(uiText("O disco e a tela mudaram o mesmo trecho, então nada foi trocado."));

            // A write finished or is on its way since the read began: read again, or the screen would take the text from before it.
            if (held.busy || again?.stale()) continue;

            const { view, diagram: slug } = store.getState();
            const keeps = slug !== null && own(next.diagrams, slug) !== undefined;
            const after = workspaceFiles(next);
            // An open diagram the disk did not change keeps its history and whatever is being edited on it.
            const same = keeps && after[diagramPath(slug)] === now[diagramPath(slug)] && after[layoutPath(slug)] === now[layoutPath(slug)];
            if (same) next = { ...next, diagrams: { ...next.diagrams, [slug]: screen.diagrams[slug]! } };
            // From here the screen holds what was read: that is what the next save is checked against.
            again?.accept();
            held.cancel();
            held.forget();
            held.seed(disk);
            setData(next);
            const wanted = workspaceFiles(next);
            for (const path of paths) {
              if (now[path] !== base[path] && wanted[path] !== disk[path] && !roomPaths.includes(path)) held.schedule(path, () => workspaceFiles(s.data)[path] ?? null);
            }
            const shown = keeps ? slug : next.manifest.diagrams[0]?.slug ?? null;
            if (!same) load(shown);
            const stays = view.kind === 'board' || (view.kind === 'diagram' ? shown !== null
              : own(view.kind === 'doc' ? next.docs : next.sketches, view.slug) !== undefined);
            store.setState({ view: stays ? view : shown ? { kind: 'diagram' } : { kind: 'board' }, external: null });
            for (const [path, text] of aside) await keep!(path, text);
            return loaded.warnings;
          }
        } finally {
          held.release();
        }
      });
      openChain = run.catch(() => {}).then(() => { reloading--; });
      return run;
    },

    close,
  };
  // In a shared workspace these ask the host before anything shows: a background reload must not swap under them.
  const tracked = <A extends unknown[], R>(change: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    started++;
    running++;
    try { return await change(...args); } finally { running--; }
  };
  api.create = tracked(api.create);
  api.remove = tracked(api.remove);
  api.restore = tracked(api.restore);
  return api;
}

function sketchHasContent(text: string): boolean { try { return JSON.parse(text).elements?.some((e: { isDeleted?: boolean }) => !e.isDeleted) === true; } catch { return false; } }
