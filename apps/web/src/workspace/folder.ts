import { uiText } from '../i18n';
import { Reference } from './reference';
import { identifyNavigation } from './navigation';
import { isWatchedPath } from './external';
import type { StorageAdapter } from '@strukt/workspace';

/**
 * The slice of the File System Access API (Chrome/Edge) the folder workspace uses. Declared here
 * because TypeScript's DOM lib lacks the permission methods and the directory picker.
 */
export interface FileHandleLike {
  kind: 'file';
  name: string;
  getFile(): Promise<{ text(): Promise<string>; lastModified: number; size?: number }>;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }>;
}

export interface DirHandleLike {
  kind: 'directory';
  name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  removeEntry(name: string): Promise<void>;
  values(): AsyncIterable<DirHandleLike | FileHandleLike>;
  queryPermission?(descriptor: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(descriptor: { mode: 'readwrite' }): Promise<PermissionState>;
  isSameEntry?(other: DirHandleLike): Promise<boolean>;
}

export const ARCH_DIR = '.arch';

const isNotFound = (err: unknown) => (err as { name?: string } | null)?.name === 'NotFoundError';

async function parentOf(root: DirHandleLike, path: string, create: boolean): Promise<{ dir: DirHandleLike; name: string } | null> {
  const parts = [ARCH_DIR, ...path.split('/')];
  const name = parts.pop()!;
  let dir = root;
  for (const part of parts) {
    try {
      dir = await dir.getDirectoryHandle(part, { create });
    } catch (err) {
      if (!create && isNotFound(err)) return null;
      throw err;
    }
  }
  return { dir, name };
}

async function walk(dir: DirHandleLike, prefix: string, visit: (path: string, handle: FileHandleLike) => void, skipDir?: (path: string) => boolean): Promise<void> {
  for await (const entry of dir.values()) {
    if (entry.name.startsWith('.joinlet-')) continue;
    if (entry.kind === 'directory') {
      if (!skipDir?.(`${prefix}${entry.name}`)) await walk(entry, `${prefix}${entry.name}/`, visit, skipDir);
    }
    else visit(`${prefix}${entry.name}`, entry);
  }
}

/** A save that met a change made on disk, in a folder opened here or through the local engine. */
export interface DiskMerge {
  adapter: StorageAdapter;
  path: string;
  /** What the app asked to write: what the screen held. */
  sent: string;
  /** What the file holds now: both changes, or the screen's where they touched. */
  disk: string;
  /** The disk's version, kept aside when both changed the same place. */
  copy: string | null;
  /** Whether the manifest on disk still has the item `path` belongs to. */
  listed(): Promise<boolean>;
  /** Call once the screen shows `disk`: from then on that is what a write is compared against. */
  adopted(): void; dismiss(): void;
}
export const folderNotices: { merged?: (merge: DiskMerge) => void; stashFailed?: () => void } = {};
/**
 * Where the disk's versions go. The leading `.joinlet-` keeps it out of what the local engine lists and uploads,
 * and its own `.gitignore` out of commits and pull requests.
 */
const COPIES = '.joinlet-disco';
const KEPT_PER_FILE = 3;
/** The copies the person has not dismissed, so the notice comes back after a reload. */
const KEPT = 'joinlet:kept:';
type Kept = { path: string; copy: string };
const readKept = (key: string): Kept[] => {
  try { return JSON.parse(localStorage.getItem(key) ?? '[]') as Kept[]; } catch { return []; }
};
const writeKept = (key: string, list: Kept[]) => {
  try { if (list.length) localStorage.setItem(key, JSON.stringify(list)); else localStorage.removeItem(key); } catch { /* the copy is still on disk */ }
};
export const STASH = 'joinlet:pending:';
type Stash = Record<string, { base: string | null; text: string | null }>;
export const readStash = (key: string): Stash => {
  try { return JSON.parse(localStorage.getItem(key) ?? '{}') as Stash; } catch { return {}; }
};
export const writeStash = (key: string, entries: Stash) => {
  try {
    if (Object.keys(entries).length) localStorage.setItem(key, JSON.stringify(entries));
    else localStorage.removeItem(key);
  } catch {
    // Storage full or blocked: the person has to know the text exists only on screen.
    if (Object.keys(entries).length) folderNotices.stashFailed?.();
  }
};
/** Whether a project still has text waiting for its folder. */
export const hasStash = (navigationId: string): boolean => Object.keys(readStash(STASH + navigationId)).length > 0;
export const dropStash = (navigationId: string): void => {
  writeStash(STASH + navigationId, {});
  writeKept(KEPT + navigationId, []);
};

/** What keeping copies needs from whoever holds the files: the browser's folder or the local engine. */
export interface CopyFiles {
  stored(path: string): Promise<string | null>;
  put(path: string, text: string): Promise<unknown>;
  drop(path: string): Promise<void>;
  /** The file names inside `dir`. */
  names(dir: string): Promise<string[]>;
}
/** Shows again what an adapter kept aside and nobody has dismissed: after a reload, or when another tab changed the list. */
export const retellKept = new WeakMap<StorageAdapter, () => Promise<void>>();

/** The disk's versions that lost their place to the screen's. `seen` is what the adapter compares its writes against. */
export function keptVersions({ stored, put, drop, names }: CopyFiles, navigationId: string | undefined, seen: Map<string, string | null>, adapter: () => StorageAdapter) {
  const keptKey = navigationId ? KEPT + navigationId : null;
  const dismiss = (copy: string) => { if (keptKey) writeKept(keptKey, readKept(keptKey).filter((k) => k.copy !== copy)); };
  /** Keeps a version of `path` aside, dropping the oldest beyond the last few. */
  const keepCopy = async (path: string, text: string) => {
    const last = keptKey ? readKept(keptKey).find((k) => k.path === path) : undefined;
    if (last && await stored(last.copy) === text) return last.copy;
    const copy = `${COPIES}/${path}.${Date.now()}.bak`;
    await put(`${COPIES}/.gitignore`, '*\n');
    await put(copy, text);
    const dir = copy.slice(0, copy.lastIndexOf('/')), file = path.slice(path.lastIndexOf('/') + 1) + '.';
    const same = (await names(dir)).filter((name) => name.startsWith(file) && /^\d+\.bak$/.test(name.slice(file.length)));
    for (const old of same.sort().slice(0, -KEPT_PER_FILE)) if (`${dir}/${old}` !== copy) await drop(`${dir}/${old}`);
    if (keptKey) writeKept(keptKey, [...readKept(keptKey).filter((k) => k.path !== path), { path, copy }]);
    return copy;
  };
  const listed = async (path: string) => {
    const [, kind, slug] = /^(diagrams|docs|sketches)\/(.+?)\.(?:strukt\.json|layout\.json|md|excalidraw)$/.exec(path) ?? [];
    if (!kind) return true;
    try {
      const manifest = JSON.parse(await stored('strukt.json') ?? '{}') as Record<string, { slug: string }[] | undefined>;
      return !!manifest[kind]?.some((entry) => entry.slug === slug);
    } catch {
      return false;
    }
  };
  /** After the write has resolved, so that whoever asked for it has recorded it first. */
  const tell = (path: string, sent: string, disk: string, copy: string | null) =>
    void setTimeout(() => folderNotices.merged?.({ adapter: adapter(), path, sent, disk, copy, listed: () => listed(path), dismiss: () => { if (copy) dismiss(copy); }, adopted: () => { if (seen.get(path) === sent) seen.set(path, disk); } }));
  /**
   * A write over a file that is no longer `base`: what to write instead (`null`: nothing) and where the version
   * that lost was kept.
   */
  const settle = async (path: string, text: string, base: string | null, disk: string | null): Promise<{ next: string | null; copy: string | null }> => {
    if (disk === null) {
      // Removed from disk and from the list while being edited: recreating it would leave a file no list shows.
      if (/^(docs|sketches)\//.test(path) && base !== null && !await listed(path)) return { next: null, copy: await keepCopy(path, text) };
      return { next: text, copy: null };
    }
    if (disk === text) return { next: text, copy: null };
    const { join } = await import('./join');
    const merged = join(path, base, text, disk, 'cloud');
    return { next: merged.text ?? text, copy: merged.conflict ? await keepCopy(path, disk) : null };
  };
  const retell = async () => {
    for (const { path, copy } of keptKey ? readKept(keptKey) : []) {
      if (await stored(copy) === null) dismiss(copy);
      else tell(path, '', '', copy);
    }
  };
  return { keepCopy, settle, tell, retell };
}

/**
 * Workspace in `<folder>/.arch/`. `createWritable()` writes to a swap file that replaces the
 * original only on `close()`, so each file write is atomic (spec §9).
 */
export function createFolderAdapter(root: DirHandleLike, navigationId?: string): StorageAdapter {
  /** Walks `.arch/`, calling `visit` with each file's path and its (already resolved) handle. */
  async function walkArch(visit: (path: string, handle?: { lastModified: number }) => void, skipDir?: (path: string) => boolean): Promise<void> {
    let arch: DirHandleLike;
    try {
      arch = await root.getDirectoryHandle(ARCH_DIR);
    } catch (err) {
      if (isNotFound(err)) return;
      throw err;
    }
    const pending: { path: string; handle: FileHandleLike }[] = [];
    await walk(arch, '', (path, handle) => pending.push({ path, handle }), skipDir);
    for (const { path, handle } of pending) {
      let file: { lastModified: number } | undefined;
      try {
        file = await handle.getFile();
      } catch {
        // Removed between the walk and the read: the stamp is 0, so a later poll sees it as changed.
      }
      visit(path, file);
    }
  }

  /** The text of each file as the app last read or wrote it: what a write is compared against. */
  const seen = new Reference();
  /** What this app last put on disk, which a merge makes differ from what it holds. */
  const wrote = new Map<string, string | null>();
  const key = navigationId ? STASH + navigationId : null;
  const stored = async (path: string): Promise<string | null> => {
      const at = await parentOf(root, path, false);
      if (!at) return null;
      try {
        return await (await (await at.dir.getFileHandle(at.name)).getFile()).text();
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    };
  /** `false`: nothing was written, because `still` said no with the new text ready to replace the file. */
  const put = async (path: string, text: string, still?: () => Promise<boolean>, create = true) => {
    wrote.set(path, text);
    const at = (await parentOf(root, path, true))!;
    // Without `create`, a file removed since it was read is not left behind as an empty one.
    const file = await at.dir.getFileHandle(at.name, { create }).catch((err) => { if (!create && isNotFound(err)) return null; throw err; });
    if (!file) return false;
    const writable = await file.createWritable();
    try {
      await writable.write(text);
      if (still && !await still()) {
        await writable.abort?.();
        return false;
      }
    } catch (err) {
      // The swap file stays locked until the writable is closed or aborted; abort releases it so
      // the saver's retry can open a fresh one instead of hanging on the same handle.
      await writable.abort?.();
      throw err;
    }
    await writable.close();
    return true;
  };
  /** The disk's text, when something else changed it since the app last saw it. */
  const changedOutside = async (path: string) => {
    if (!isWatchedPath(path) || !seen.has(path)) return null;
    const disk = await stored(path);
    return disk === seen.get(path) ? null : disk;
  };
  const forget = (path: string) => {
    if (!key) return;
    const entries = readStash(key);
    if (Object.hasOwn(entries, path)) { delete entries[path]; writeStash(key, entries); }
  };

  const { keepCopy, settle, tell, retell } = keptVersions({
    stored,
    put,
    async drop(path) { const at = (await parentOf(root, path, true))!; await at.dir.removeEntry(at.name); },
    async names(dir) {
      const out: string[] = [];
      for await (const entry of (await parentOf(root, `${dir}/x`, true))!.dir.values()) out.push(entry.name);
      return out;
    },
  }, navigationId, seen, () => adapter);

  const adapter: StorageAdapter = {
    kind: 'folder',
    label: `${root.name}/${ARCH_DIR}`,
    expiresTrash: true,
    async read(path) {
      const text = await stored(path);
      seen.set(path, text);
      wrote.delete(path);
      return text;
    },
    async write(path, text) {
      const base = seen.get(path) ?? null, compared = isWatchedPath(path) && seen.has(path);
      for (let attempt = 1; ; attempt++) {
        const disk = compared ? await stored(path) : base;
        const { next, copy } = disk === base ? { next: text, copy: null } : await settle(path, text, base, disk);
        if (next === null) {
          tell(path, '', '', copy);
          forget(path);
          return;
        }
        // Compared again just before the file is replaced. An empty file is what opening a missing one leaves.
        if (!await put(path, next, compared ? async () => (await stored(path) ?? '') === (disk ?? '') : undefined, !compared || disk === null)) {
          if (attempt < 3) continue;
          // Not a conflict: the saver tries again by itself.
          throw new Error(uiText('o arquivo mudou enquanto era gravado.'));
        }
        seen.set(path, text);
        forget(path);
        if (next !== text || copy) tell(path, text, next, copy);
        return;
      }
    },
    async remove(path) {
      const disk = await changedOutside(path);
      const copy = disk === null ? null : await keepCopy(path, disk);
      const at = await parentOf(root, path, false);
      if (at) {
        try {
          wrote.set(path, null);
          await at.dir.removeEntry(at.name);
        } catch (err) {
          if (!isNotFound(err)) throw err;
        }
      }
      seen.set(path, null);
      forget(path);
      if (copy) tell(path, '', '', copy);
    },
    async keepAside(path, text) {
      tell(path, '', text, await keepCopy(path, text));
    },
    stash(files) {
      if (!key || !files.length) return;
      writeStash(key, { ...readStash(key), ...Object.fromEntries(files.map(([path, text]) => [path, { base: seen.get(path) ?? null, text }])) });
    },
    async snapshot() {
      // What the last page could not finish writing goes in first, merged like any other write.
      for (const [path, { base, text }] of Object.entries(key ? readStash(key) : {})) {
        seen.set(path, base);
        if (text === null) await adapter.remove(path);
        else await adapter.write(path, text);
      }
      await retell();
      return adapter.read;
    },
    async reread() {
      await adapter.snapshot!();
      return seen.draft(async () => stored, (path, text) => { seen.set(path, text); wrote.delete(path); });
    },
    async list() {
      const out: string[] = [];
      await walkArch((path) => out.push(path));
      return out.sort();
    },
    async trashFiles() {
      const out: string[] = [];
      try {
        const arch = await root.getDirectoryHandle(ARCH_DIR);
        await walk(await arch.getDirectoryHandle('.joinlet-trash'), '.joinlet-trash/', (path) => out.push(path));
      } catch (err) {
        if (!isNotFound(err)) throw err;
      }
      return out.sort();
    },
    /**
     * `lastModified` of every file under `.arch/`: the external-change watcher compares these stamps
     * with the ones it last saw (after a save or a reload) to notice an agent writing to the folder.
     * `versions/` and `context/` are not walked: the app writes them itself and can have thousands of files.
     */
    async stamps() {
      const out: Record<string, number> = {};
      await walkArch((path, handle) => {
        out[path] = handle ? handle.lastModified : 0;
      }, (dir) => dir === 'versions' || dir === 'context');
      return out;
    },
    async outside(paths) {
      const texts = await Promise.all(paths.map(stored));
      return paths.filter((path, i) => texts[i] !== seen.get(path) && texts[i] !== wrote.get(path));
    },
  };
  retellKept.set(adapter, retell);
  return identifyNavigation(adapter, navigationId ? `folder:${navigationId}` : `folder-session:${crypto.randomUUID()}`);
}

export async function hasPermission(handle: DirHandleLike): Promise<boolean> {
  return ((await handle.queryPermission?.({ mode: 'readwrite' })) ?? 'granted') === 'granted';
}

/** Needs a user gesture (the "Reabrir pasta" button). */
export async function requestPermission(handle: DirHandleLike): Promise<boolean> {
  return ((await handle.requestPermission?.({ mode: 'readwrite' })) ?? 'granted') === 'granted';
}

type Picker = (options: { mode: 'read' | 'readwrite'; id?: string }) => Promise<DirHandleLike>;

export function canPickFolder(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

/** Folder picker; `null` when the user cancels. */
export async function pickFolder(mode: 'read' | 'readwrite' = 'readwrite'): Promise<DirHandleLike | null> {
  try {
    return await (window as unknown as { showDirectoryPicker: Picker }).showDirectoryPicker({ mode, id: 'strukt' });
  } catch (err) {
    if ((err as { name?: string } | null)?.name === 'AbortError') return null;
    throw err;
  }
}
