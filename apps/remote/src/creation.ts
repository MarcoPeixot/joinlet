import { ITEM_LIST, listTrash, MANIFEST_PATH, parseManifest, printManifest, StorageConflict, type StorageAdapter } from '@strukt/workspace';
import { coordinateWrite, writeBatch } from '@strukt/workspace/repository-transaction';

type Changes = Parameters<typeof writeBatch>[1];

// shortcut: kept in memory. A restart between a lost answer and its retry can list the item twice; persist if that shows up.
const applied = new Set<string>();

/**
 * A new item sent in one request, so that arriving once is enough and sending it again changes nothing: its entry is
 * added to the list as it is now (the tab's list may be old), and a request already applied is not applied again.
 */
export function createItem(storage: StorageAdapter, changes: Changes, path: string, id: string): Promise<void> {
  const key = JSON.stringify([storage.label, id]);
  return coordinateWrite(`create:${storage.label}`, async () => {
    if (applied.has(key)) return;
    // A name in the trash is taken too: the old item's versions and comments stay under it until it is restored.
    const [, list, slug] = /^(docs|diagrams|sketches)\/([^/.]+)\./.exec(path) ?? [];
    if ((await listTrash(storage)).some((entry) => ITEM_LIST[entry.kind] === list && entry.slug === slug)) throw new StorageConflict(`${path} is taken.`);
    await writeBatch(storage, await onCurrentList(storage, changes, path));
    applied.add(key);
    if (applied.size > 2000) applied.delete(applied.values().next().value!);
  });
}

/** The same changes with only the new entry added to the stored list. A list that already has the name refuses. */
async function onCurrentList(storage: StorageAdapter, changes: Changes, path: string): Promise<Changes> {
  const [, list, slug] = /^(docs|diagrams|sketches)\/([^/.]+)\./.exec(path) ?? [];
  const sent = changes.find((change) => change.path === MANIFEST_PATH);
  const current = await storage.read(MANIFEST_PATH);
  if (!list || !sent?.text || current === null || current === sent.expected) return changes;
  const key = list as 'docs' | 'diagrams' | 'sketches';
  const entry = parseManifest(sent.text).manifest[key].find((item) => item.slug === slug);
  const stored = parseManifest(current).manifest;
  if (!entry || stored[key].some((item) => item.slug === slug)) throw new StorageConflict(`${path} is taken.`);
  const text = printManifest({ ...stored, [key]: [...stored[key], entry] });
  return changes.map((change) => change === sent ? { path: MANIFEST_PATH, text, expected: current } : change);
}
