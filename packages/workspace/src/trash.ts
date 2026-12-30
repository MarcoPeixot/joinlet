import { reconcileBoard } from './board';
import { flowsPath } from './flows';
import { ITEM_LIST, MANIFEST_PATH, itemPaths } from './manifest';
import type { ItemKind } from './manifest';
import { perspectivesPath } from './perspectives';
import { uniqueSlug } from './slug';
import { writeBatch } from './repository/transaction';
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
  const meta: TrashEntry = { ...entry, title: item.title, ...(item.folder ? { folder: item.folder } : {}), ...(extra ? { extra } : {}) };
  await adapter.write(`${TRASH_DIR}/${entry.id}/item.json`, `${JSON.stringify(meta, null, 2)}\n`);
  await emptyTrash(adapter, 'expired');
}

/** Brings an item back; a name taken in the meantime gets another one. Returns the slug, or `null` when it is gone. */
export async function restoreTrash(adapter: StorageAdapter, id: string): Promise<{ kind: ItemKind; slug: string } | null> {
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
  const next: WorkspaceData = { ...data, manifest, board: reconcileBoard(data.board, manifest) };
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
  await writeBatch(adapter, changes);
  await removeEntry(adapter, id);
  return { kind: entry.kind, slug };
}
