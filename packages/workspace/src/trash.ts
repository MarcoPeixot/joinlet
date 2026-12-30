import { itemCardId, reconcileBoard } from './board';
import type { Board } from './board';
import { flowsPath } from './flows';
import { ITEM_LIST, MANIFEST_PATH, itemPaths } from './manifest';
import type { ItemKind } from './manifest';
import { perspectivesPath } from './perspectives';
import { uniqueSlug } from './slug';
import { writeBatch } from './repository/transaction';
import { StorageConflict } from './storage';
import type { StorageAdapter } from './storage';
import { loadWorkspace, workspaceFiles } from './workspace';
import type { WorkspaceData } from './workspace';

/**
 * What an agent deleted: `.joinlet-trash/<id>/item.json` plus the item's own files under `.joinlet-trash/<id>/`, so the
 * person can bring it back from the screen. The `.joinlet-` name keeps it out of what is listed, uploaded, synced and,
 * with its own `.gitignore`, committed. Versions and comments stay where they are.
 */
export const TRASH_DIR = '.joinlet-trash';
export const TRASH_DAYS = 30;
const expired = (entry: { deletedAt: string }) => Date.parse(entry.deletedAt) < Date.now() - TRASH_DAYS * 86_400_000;
/** What an agent deleted is the owner's: a guest neither lists nor reads it, by any path. */
export const isTrashPath = (path: string) => /^\.joinlet-trash(\/|$)/i.test(path);
const filesOf = (kind: ItemKind, slug: string) => [...itemPaths(kind, slug), ...(kind === 'diagram' ? [flowsPath(slug), perspectivesPath(slug)] : [])];
const META = /^\.joinlet-trash\/([a-z0-9-]+)\/item\.json$/;
type Reader = Pick<StorageAdapter, 'read' | 'list' | 'trashFiles'>;
const trashFiles = async (adapter: Reader) => adapter.trashFiles ? adapter.trashFiles() : (await adapter.list()).filter(isTrashPath);

export interface TrashEntry {
  id: string; kind: ItemKind; slug: string; title: string; folder?: string; deletedAt: string;
  /** The item's entries in the workspace-wide files, which deleting a diagram drops. */
  extra?: { evidence?: unknown; concerns?: unknown[]; views?: unknown; viewRelations?: unknown };
  /** The item's card on the Overview and its connections there, which deleting it drops too. */
  overview?: { card?: Board['cards'][number]; connections: Board['connections'] };
}

async function entriesOf(adapter: Reader): Promise<TrashEntry[]> {
  const entries: TrashEntry[] = [];
  for (const path of await trashFiles(adapter)) {
    const id = META.exec(path)?.[1];
    if (!id) continue;
    try {
      const value = JSON.parse((await adapter.read(path)) ?? '') as TrashEntry;
      if (Object.hasOwn(ITEM_LIST, value.kind) && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value.slug) && typeof value.title === 'string') entries.push({ ...value, id });
    } catch { /* not an entry */ }
  }
  return entries.sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
}

export async function listTrash(adapter: Reader): Promise<TrashEntry[]> {
  return (await entriesOf(adapter)).filter((entry) => !expired(entry));
}

/** A missing item file under a name the trash holds: the name is not free, though a guest is not told why. */
export async function trashedName(adapter: Reader, path: string): Promise<boolean> {
  const [, list, slug] = /^(docs|diagrams|sketches)\/([^/.]+)\./.exec(path) ?? [];
  return !!slug && await adapter.read(path) === null && (await listTrash(adapter)).some((entry) => ITEM_LIST[entry.kind] === list && entry.slug === slug);
}

/** Removes what is past `TRASH_DAYS`, or everything. */
export async function emptyTrash(adapter: StorageAdapter, which: 'expired' | 'all' = 'all'): Promise<void> {
  for (const entry of await entriesOf(adapter)) if (which === 'all' || expired(entry)) await removeEntry(adapter, entry.id);
}

async function removeEntry(adapter: StorageAdapter, id: string): Promise<void> {
  for (const path of (await trashFiles(adapter)).filter((file) => file.startsWith(`${TRASH_DIR}/${id}/`))) {
    await adapter.read(path); // a shared host only removes what was read
    await adapter.remove(path);
  }
}

/**
 * Copies an item into the trash (before it is removed). `live` holds what an open editor has and the files could not
 * take (a full workspace).
 */
export async function putInTrash(adapter: StorageAdapter, data: WorkspaceData, entry: Omit<TrashEntry, 'extra' | 'title' | 'folder'>, live?: Record<string, string>): Promise<void> {
  const item = data.manifest[ITEM_LIST[entry.kind]].find((found) => found.slug === entry.slug);
  if (!item) throw new Error(`Item inexistente: ${entry.slug}`);
  await adapter.write(`${TRASH_DIR}/.gitignore`, '*\n');
  for (const path of filesOf(entry.kind, entry.slug)) {
    const text = live?.[path] ?? await adapter.read(path);
    if (text !== null) await adapter.write(`${TRASH_DIR}/${entry.id}/${path}`, text);
  }
  const extra = entry.kind !== 'diagram' ? undefined : {
    evidence: data.evidence?.[entry.slug], concerns: data.concerns?.filter((concern) => concern.diagram === entry.slug),
    views: data.shared?.views[entry.slug], viewRelations: data.shared?.viewRelations?.[entry.slug],
  };
  const cardId = itemCardId(entry.kind, entry.slug);
  const overview = { card: data.board.cards.find((card) => card.id === cardId), connections: data.board.connections.filter((line) => line.from === cardId || line.to === cardId) };
  const meta: TrashEntry = { ...entry, title: item.title, ...(item.folder ? { folder: item.folder } : {}), ...(extra ? { extra } : {}), overview };
  await adapter.write(`${TRASH_DIR}/${entry.id}/item.json`, `${JSON.stringify(meta, null, 2)}\n`);
  await emptyTrash(adapter, 'expired');
}

/** Puts the card where it was, with its lines to whatever is still on the Overview. */
function restoreCard(board: Board, entry: TrashEntry, slug: string): { board: Board; waiting: Board['connections'] } {
  if (!entry.overview) return { board, waiting: [] };
  const before = itemCardId(entry.kind, entry.slug), id = itemCardId(entry.kind, slug);
  const { card, connections } = entry.overview;
  const cards = board.cards.map((each) => each.id === id && card ? { ...card, id, slug } : each);
  const ids = new Set(cards.map((each) => each.id));
  const lines = connections.map((line) => ({ ...line, from: line.from === before ? id : line.from, to: line.to === before ? id : line.to }))
    .filter((line) => !board.connections.some((each) => each.id === line.id));
  const whole = (line: Board['connections'][number]) => ids.has(line.from) && ids.has(line.to);
  return { board: { ...board, cards, connections: [...board.connections, ...lines.filter(whole)] }, waiting: lines.filter((line) => !whole(line)) };
}

/** A line to an item that is still in the trash goes into its entry, and comes back with it. */
async function passOn(adapter: StorageAdapter, lines: Board['connections']): Promise<void> {
  for (const { id, ...meta } of lines.length ? await listTrash(adapter) : []) {
    const card = itemCardId(meta.kind, meta.slug);
    const theirs = lines.filter((line) => line.from === card || line.to === card);
    if (!theirs.length) continue;
    const path = `${TRASH_DIR}/${id}/item.json`;
    await adapter.read(path); // a shared host only writes over what was read
    await adapter.write(path, `${JSON.stringify({ ...meta, overview: { ...meta.overview, connections: [...(meta.overview?.connections ?? []), ...theirs] } }, null, 2)}\n`);
  }
}

/** Brings an item back; a name taken in the meantime gets another one. Returns the slug, or `null` when it is gone. */
export async function restoreTrash(adapter: StorageAdapter, id: string): Promise<{ kind: ItemKind; slug: string } | null> {
  const meta = `${TRASH_DIR}/${id}/item.json`;
  // Read before the list: whoever restores first changes it, and everyone else's write below is refused.
  const listed = await adapter.read(meta);
  const entry = (await listTrash(adapter)).find((found) => found.id === id);
  const loaded = entry && await loadWorkspace(adapter);
  if (!entry || !loaded) return null;
  const { data } = loaded;
  const key = ITEM_LIST[entry.kind];
  const files = await adapter.list();
  const taken = new Set(data.manifest[key].map((item) => item.slug));
  let slug = entry.slug;
  while (taken.has(slug) || filesOf(entry.kind, slug).some((path) => files.includes(path))) {
    taken.add(slug);
    slug = uniqueSlug(entry.title, taken);
  }
  const manifest = { ...data.manifest, [key]: [...data.manifest[key], { slug, title: entry.title, ...(entry.folder ? { folder: entry.folder } : {}) }] };
  const extra = entry.extra ?? {};
  const { board, waiting } = restoreCard(reconcileBoard(data.board, manifest), entry, slug);
  const next: WorkspaceData = { ...data, manifest, board };
  if (extra.evidence) next.evidence = { ...data.evidence, [slug]: extra.evidence as NonNullable<WorkspaceData['evidence']>[string] };
  if (extra.concerns?.length) next.concerns = [...(data.concerns ?? []), ...(extra.concerns as NonNullable<WorkspaceData['concerns']>).map((concern) => ({ ...concern, diagram: slug }))];
  if (data.shared && (extra.views || extra.viewRelations)) next.shared = {
    ...data.shared,
    views: { ...data.shared.views, ...(extra.views ? { [slug]: extra.views as Record<string, string> } : {}) },
    ...(extra.viewRelations ? { viewRelations: { ...data.shared.viewRelations, [slug]: extra.viewRelations as Record<string, string> } } : {}),
  };
  const changes: { path: string; text: string | null; expected: string | null }[] = [];
  const paths = filesOf(entry.kind, entry.slug), renamed = filesOf(entry.kind, slug);
  for (const [index, path] of paths.entries()) {
    const text = await adapter.read(`${TRASH_DIR}/${id}/${path}`);
    if (text !== null) changes.push({ path: renamed[index]!, text, expected: null });
  }
  // The workspace-wide files that change with the item: the list, the board and the sidecars.
  const before = workspaceFiles(data), after = workspaceFiles(next);
  for (const path of Object.keys(after)) {
    if (path !== MANIFEST_PATH && /^(diagrams|docs|sketches)\//.test(path)) continue;
    if (before[path] !== after[path]) changes.push({ path, text: after[path]!, expected: await adapter.read(path) });
  }
  // Last, so a write that fails on the way keeps the entry. Emptied, not removed: removing what is gone counts as done.
  changes.push({ path: meta, text: '', expected: listed });
  try {
    await writeBatch(adapter, changes);
  } catch (error) {
    if (error instanceof StorageConflict && !(await listTrash(adapter)).some((found) => found.id === id)) return null;
    throw error;
  }
  await removeEntry(adapter, id);
  await passOn(adapter, waiting);
  return { kind: entry.kind, slug };
}
