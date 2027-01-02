import { MANIFEST_PATH } from './manifest';
import type { ItemKind } from './manifest';
import type { WorkspaceData } from './workspace';

/**
 * Where a workspace lives: paths are relative to `.arch/` (`strukt.json`, `diagrams/x.strukt`, …).
 * Each `write` replaces one whole file (atomic per file where the backend allows it).
 */
export interface StorageAdapter {
  readonly kind: 'memory' | 'indexeddb' | 'folder';
  /** Shown in the UI: "Navegador" or the folder name. */
  readonly label: string;
  /** Set when this reader may never write: loading then skips the conversions it would persist. */
  readonly readOnly?: boolean;
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
  /** Removing a missing file is not an error. */
  remove(path: string): Promise<void>;
  /** Optional grouped write/remove (`null` removes) for backends that commit per request, like remote GitHub. */
  writeBatch?(entries: readonly { path: string; text: string | null }[]): Promise<void>;
  list(): Promise<string[]>;
  /**
   * A read that does not move what writes are checked against until `accept` (the screen holds it). `stale`: a write
   * to a file it read finished meanwhile, so read again.
   */
  reread?(): Promise<{ read(path: string): Promise<string | null>; stale(): boolean; accept(): void }>;
  /** The files under `.joinlet-trash/`, which `list` leaves out on a disk or on the cloud host. */
  trashFiles?(): Promise<string[]>;
  /** `false`: deletions keep no copy here (a GitHub branch, whose history already does). */
  readonly trash?: false;
  /** This client keeps the files and wrote their dates, so it may delete what is past `TRASH_DAYS`. Never a remote one. */
  readonly expiresTrash?: true;
  /** Called while the page is leaving: keeps, synchronously, what has not reached storage yet. */
  stash?(files: readonly (readonly [path: string, text: string | null])[]): void;
  /** Keeps a version that lost its place where the person can find it (never read back as content). */
  keepAside?(path: string, text: string): Promise<void>;
  /** Shared storage: what is stored stays, and this text goes where the person can copy it back. */
  keepRefused?(path: string, text: string): void;
  /** A remote backend answers a whole load in one request. The returned reader is for that load only, never a cache. */
  snapshot?(): Promise<(path: string) => Promise<string | null>>;
  /**
   * Cheap per-file change stamps (modification time in ms), when the backend can tell files apart
   * on disk; IndexedDB has a single one, for what its other tabs saved. Adapters without it (memory)
   * disable the external-change watcher.
   */
  stamps?(): Promise<Record<string, number>>;
  /** Of these paths, those holding text this app neither read nor wrote: someone else's. */
  outside?(paths: string[]): Promise<string[]>;
  /**
   * All or nothing. `exact` refuses instead of merging when someone else changed a file meanwhile. `putBack` returns
   * `data` with an item as this screen shows it, or showed it until it was deleted here.
   */
  batch?(changes: { path: string; text: string | null; expected: string | null }[], options?: { claim?: string; exact?: boolean; putBack?: (data: WorkspaceData, kind: ItemKind, slug: string) => WorkspaceData | null }): Promise<void>;
}

/** A write refused because the file changed since it was read (an adapter that checks, like the host's REST surface). */
export class StorageConflict extends Error {}
/** A write the host will never accept as it is (not allowed, not valid): trying again is pointless. */
export class StorageRefused extends Error {}

export interface MemoryAdapter extends StorageAdapter {
  readonly files: Map<string, string>;
}

export function createMemoryAdapter(initial: Record<string, string> = {}, label = 'Memória'): MemoryAdapter {
  const files = new Map(Object.entries(initial));
  return {
    kind: 'memory',
    label,
    files,
    read: async (path) => files.get(path) ?? null,
    write: async (path, text) => void files.set(path, text),
    remove: async (path) => void files.delete(path),
    list: async () => [...files.keys()].sort(),
  };
}

/** Writes every file (manifest last, so it never lists a file that is not there yet). */
export async function writeFiles(adapter: StorageAdapter, files: Readonly<Record<string, string>>): Promise<void> {
  const paths = Object.keys(files).sort((a, b) => Number(a === MANIFEST_PATH) - Number(b === MANIFEST_PATH));
  for (const path of paths) await adapter.write(path, files[path]!);
}

/** Makes the adapter hold exactly `files`: writes them, then removes whatever else was there. */
export async function replaceFiles(adapter: StorageAdapter, files: Readonly<Record<string, string>>): Promise<void> {
  const before = await adapter.list();
  await writeFiles(adapter, files);
  for (const path of before) if (!Object.hasOwn(files, path)) await adapter.remove(path);
}

/** The files whose path passes `keep` (zip export and folder copies carry `versions/` and `context/` this way). */
export async function readFiles(adapter: StorageAdapter, keep: (path: string) => boolean): Promise<Record<string, string>> {
  const entries: [string, string][] = [];
  for (const path of (await adapter.list()).filter(keep)) {
    const text = await adapter.read(path);
    if (text !== null) entries.push([path, text]);
  }
  // Object.fromEntries defines own properties: a path like "__proto__" stays a plain key.
  return Object.fromEntries(entries);
}
