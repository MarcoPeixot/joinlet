import { identifyNavigation } from './navigation';
import { uiText } from '../i18n';
import type { StorageAdapter } from '@strukt/workspace';
import type { DirHandleLike } from './folder';

/**
 * Plain IndexedDB (no wrapper library): database `strukt` with two key-value stores —
 * `files` (workspace path → text) and `meta` (which backend is active, the folder handle).
 */
const DB_NAME = 'strukt';
const DB_VERSION = 1;
type StoreName = 'files' | 'meta';

let opening: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      for (const name of ['files', 'meta']) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab holding an older-version connection open blocks *its own* future upgrade, not
      // ours — closing here on its versionchange, and resetting the memo, lets that tab's openDb()
      // proceed instead of onblocked-ing forever; this tab reopens fresh on its next call.
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    // Without this, a version change blocked by another tab never settles the promise: every
    // adapter call (including the boot-time availability probe) would hang forever.
    request.onblocked = () => reject(new Error(uiText("IndexedDB bloqueado por outra aba. Feche as outras abas do Joinlet e recarregue.")));
  }).catch((err: unknown) => {
    opening = null;
    throw err;
  });
  return opening;
}

/** Resolves when the transaction commits, so a resolved write is durable. */
async function run<T>(store: StoreName, mode: IDBTransactionMode, action: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error ?? request.error);
    tx.onabort = () => reject(tx.error ?? new Error(uiText("Transação do IndexedDB abortada.")));
  });
}

/**
 * What joins the files of two tabs. Set by `appWorkspace`: it comes with the app, so that a save never waits for the
 * network, but not with the other pages that read this storage.
 */
export const joining = {} as Pick<typeof import('./join'), 'AROUND' | 'together'>;

/** How many times each mark was changed by another tab: of two set in the same instant, this tab may only see its own. */
const told = new Map<string | null, number>();
globalThis.addEventListener?.('storage', ({ key }) => told.set(key, (told.get(key) ?? 0) + 1));

type Batch = Parameters<NonNullable<StorageAdapter['batch']>>;

export function createIdbAdapter(namespace: string | null = null): StorageAdapter {
  const key = (path: string): IDBValidKey => namespace === null ? path : [namespace, path];
  const get = async (path: string) => ((await run('files', 'readonly', (s) => s.get(key(path)))) as string | undefined) ?? null;
  /** Each file as this tab last read or wrote it, and one it deleted as it was: any other text in there is another tab's. */
  const seen = new Map<string, string | null>();
  // When the work in this browser was last changed: shown before it is copied to an account, and how its tabs notice each other.
  const touched = `joinlet:touched:${namespace ?? ''}`;
  const last = () => { try { return `${localStorage.getItem(touched)} ${told.get(touched)}`; } catch { return null; } };
  /** The last change this tab has on screen: its own, or another tab's. */
  let held = last();
  /**
   * `alone`: this tab has on screen all that is stored, so everything queued goes in one transaction, committed at once:
   * a save still running as the page closes (no "leave site?" prompt waits for it) is whole, never cut after its first
   * file. Otherwise it is joined with what is stored inside the transaction (`together`).
   */
  const save = async (changes: Batch[0], alone: boolean, { exact, putBack }: NonNullable<Batch[1]> = {}): Promise<void> => {
    const paths = [...new Set([...(alone ? [] : joining.AROUND), ...changes.map(({ path }) => path)])];
    /** What was there as the transaction began. */
    const stored = new Map<string, string | null>();
    // `context/` is written by each tab from what it shows: no news for the others.
    const news = changes.filter(({ path }) => !path.startsWith('context/'));
    await run('files', 'readwrite', (files) => {
      const put = (text: string | null, path: string) => { if (text === null) files.delete(key(path)); else files.put(text, key(path)); };
      const asked = paths.map((path) => {
        const request = files.get(key(path));
        request.onsuccess = () => {
          stored.set(path, (request.result as string | undefined) ?? null);
          if (!alone && stored.size === paths.length) joining.together(changes, stored, seen, putBack).forEach(put);
        };
        return request;
      });
      if (alone) {
        for (const { path, text } of changes) put(text, path);
        // Commit now rather than when the event loop idles: the page may be on its way out.
        files.transaction.commit?.();
      }
      // Said now for the same reason: what the other tabs read from here on waits for this transaction.
      if (news.length) try {
        localStorage.setItem(touched, String(Date.now() + Math.random()));
        if (alone) held = last();
      } catch { /* They are not told, and no date is shown. */ }
      return asked[0]!;
    });
    if (!alone || exact) return;
    // Two tabs saving in the same instant do not know of each other yet, and each writes alone: what this one just
    // replaced, or wrote where the other had just deleted, is saved again knowing of it.
    const again = news.flatMap((change) => {
      const { path, text, expected } = change, theirs = stored.get(path)!, was = seen.get(path) ?? null;
      // Of an item, a file never seen is what an older one of the same name left behind.
      if (theirs === was || theirs === text || (path.includes('/') && !seen.has(path))) return [];
      return theirs !== null ? [{ path, text: theirs, expected: was }] : expected !== null ? [change] : [];
    });
    if (again.length) await save(again, false, { putBack });
  };
  return identifyNavigation({
    kind: 'indexeddb',
    label: uiText("Navegador"),
    read: async (path) => { const text = await get(path); seen.set(path, text); return text; },
    write: async (path, text) => { await run('files', 'readwrite', (s) => s.put(text, key(path))); seen.set(path, text); },
    remove: async (path) => { await run('files', 'readwrite', (s) => s.delete(key(path))); seen.set(path, null); },
    async batch(changes, options) {
      if (!changes.length) return;
      await save(changes, options?.exact || last() === held, options);
      for (const { path, text } of changes) if (text !== null) seen.set(path, text);
    },
    // To the watcher of outside changes, there is something new for as long as this tab is behind another.
    stamps: async () => ({ [touched]: last() === held ? 0 : Math.random() }),
    outside: async (paths) => last() === held ? [] : paths,
    reread: async () => {
      const at = last(), found = new Map<string, string | null>();
      return {
        read: async (path) => { const text = await get(path); found.set(path, text); return text; },
        stale: () => last() !== at,
        accept: () => { held = at; found.forEach((text, path) => seen.set(path, text)); },
      };
    },
    list: async () => (await run('files', 'readonly', (s) => s.getAllKeys())).flatMap((entry) => {
      if (namespace === null) return typeof entry === 'string' ? [entry] : [];
      return Array.isArray(entry) && entry[0] === namespace && typeof entry[1] === 'string' ? [entry[1]] : [];
    }).sort(),
  }, `browser:${namespace ?? "legacy"}`);
}

/** Which storage the app opens on boot. Folder handles are structured-cloneable, so they fit in IndexedDB. */
export type BackendChoice = { kind: 'indexeddb' } | { kind: 'folder'; handle: DirHandleLike };

export async function loadBackendChoice(): Promise<BackendChoice> {
  try {
    return ((await run('meta', 'readonly', (s) => s.get('backend'))) as BackendChoice | undefined) ?? { kind: 'indexeddb' };
  } catch {
    return { kind: 'indexeddb' };
  }
}

export async function saveBackendChoice(choice: BackendChoice): Promise<void> {
  await run('meta', 'readwrite', (s) => s.put(choice, 'backend'));
}
