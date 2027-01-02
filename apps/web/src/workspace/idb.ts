import { identifyNavigation } from './navigation';
import { uiText } from '../i18n';
import { MANIFEST_PATH } from '@strukt/workspace';
import type { StorageAdapter } from '@strukt/workspace';
import type { DirHandleLike } from './folder';
import type { join as joinFiles } from './join';
import type { mergeManifestTexts } from './manifestMerge';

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

/** What joins the files of two tabs. Set by `appWorkspace`, which has both already: a second way in would weigh on every visit. */
export const joining: { list?: typeof mergeManifestTexts; load?: () => Promise<typeof joinFiles | null> } = {};

type Change = Parameters<NonNullable<StorageAdapter['batch']>>[0][number];

export function createIdbAdapter(namespace: string | null = null): StorageAdapter {
  const key = (path: string): IDBValidKey => namespace === null ? path : [namespace, path];
  const read = async (path: string) => ((await run('files', 'readonly', (s) => s.get(key(path)))) as string | undefined) ?? null;
  // When the work in this browser was last changed: shown before it is copied to an account, and how its tabs notice each other.
  const touched = `joinlet:touched:${namespace ?? ''}`;
  const last = () => { try { return localStorage.getItem(touched); } catch { return null; } };
  /** The last change this tab has on screen: its own, or another tab's. */
  let held = last();
  /** Written by each tab from what it shows: no news for the others. */
  const generated = (path: string) => path.startsWith('context/');
  /**
   * `alone`: this tab has on screen all that is stored, so everything queued goes in one transaction, committed at once:
   * a save still running as the page closes (no "leave site?" prompt waits for it) is whole, never cut after its first
   * file. Otherwise each file is joined with the stored one inside the transaction; where both changed the same words,
   * the last save stays.
   */
  const save = async (changes: Change[], alone: boolean): Promise<void> => {
    const join = alone ? null : await joining.load!();
    const db = await openDb();
    const replaced: Change[] = [];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('files', 'readwrite');
      const files = tx.objectStore('files');
      for (const { path, text, expected } of changes) {
        const put = (text: string | null) => {
          if (text === null) files.delete(key(path));
          else files.put(text, key(path));
        };
        // Two tabs saving in the same instant do not know of each other yet: what was just replaced was the other's.
        // shortcut: told for the list and the documents, known here exactly as stored; of a diagram both changed in that
        // instant the last save stays. Keep each file as it was read, to tell them all, if it ever shows.
        const stored = alone && path !== MANIFEST_PATH && !path.startsWith('docs/') ? null : files.get(key(path));
        if (stored) stored.onsuccess = () => {
          const theirs = (stored.result as string | undefined) ?? null;
          if (alone) { if (theirs !== null && expected !== null && theirs !== expected) replaced.push({ path, text: theirs, expected }); }
          else if (text === null || theirs === null || theirs === expected || generated(path)) put(text === expected ? theirs : text);
          else put(path === MANIFEST_PATH ? joining.list!(expected, text, theirs) : join ? join(path, expected, text, theirs, 'cloud').text : text);
        };
        if (alone) put(text);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error(uiText("Transação do IndexedDB abortada.")));
      // Commit now rather than when the event loop idles: the page may be on its way out.
      if (alone) tx.commit?.();
      if (changes.every(({ path }) => generated(path))) return;
      // Said now for the same reason: what the other tabs read from here on waits for this transaction.
      try {
        const now = String(Date.now() + Math.random());
        localStorage.setItem(touched, now);
        if (alone) held = now;
      } catch { /* They are not told, and no date is shown. */ }
    });
    if (replaced.length) await save(replaced, false);
  };
  return identifyNavigation({
    kind: 'indexeddb',
    label: uiText("Navegador"),
    read,
    write: async (path, text) => { await run('files', 'readwrite', (s) => s.put(text, key(path))); },
    remove: async (path) => { await run('files', 'readwrite', (s) => s.delete(key(path))); },
    batch: (changes, options) => save(changes, options?.exact || last() === held),
    // To the watcher of outside changes, there is something new for as long as this tab is behind another.
    stamps: async () => ({ [touched]: last() === held ? 0 : Math.random() }),
    outside: async (paths) => paths,
    reread: async () => {
      const seen = last();
      return { read, stale: () => last() !== seen, accept: () => { held = seen; } };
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
