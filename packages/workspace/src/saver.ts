import { MANIFEST_PATH } from './manifest';
import { StorageConflict } from './storage';
import type { StorageAdapter } from './storage';

export type SaveStatus = 'saved' | 'pending' | 'saving' | 'error';
/** Text to write, `null` to remove the file; a function is evaluated when its batch is written, not when scheduled. */
export type FileContent = string | null | (() => string | null);

export interface Saver {
  /** Queues `path`; everything queued is written `delay` ms after the last call. */
  schedule(path: string, content: FileContent): void;
  /** Writes everything queued now (switching items, closing the tab). */
  flush(): Promise<void>;
  /** Contents known to be on disk: writing the same text again is skipped. */
  seed(files: Readonly<Record<string, string>>): void;
  /** Keeps what is scheduled from being written by itself until `release`. An explicit `flush` still writes it. */
  hold(): void;
  release(): void;
  /** Whether a write is on its way, and when what was started by now is done. */
  readonly busy: boolean;
  idle(): Promise<void>;
  /** The text last known to be on disk at each path. */
  known(): Map<string, string>;
  /** Whether something is known to be on disk at `path`. */
  isStored(path: string): boolean;
  /** Forgets what is known to be on disk (all of it, or one path changed behind the saver's back): it is written again. */
  forget(path?: string): void;
  /** After "não salvo": try again from the first attempt. */
  retry(): Promise<void>;
  /**
   * Drops everything queued without writing it (status back to 'saved'). Used when the app reloads
   * from disk: those writes are stale and would overwrite what someone else wrote there.
   */
  cancel(): void;
  readonly status: SaveStatus;
  /** pt-BR reason of the last failure (status 'error'). */
  readonly error: string | null;
  hasPending(): boolean;
  /** Everything scheduled and not yet confirmed on disk, resolved to its text. */
  unwritten(): [path: string, text: string | null][];
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

export interface SaverOptions {
  /** Passed on with each batch (see `StorageAdapter.batch`). */
  putBack?: NonNullable<Parameters<NonNullable<StorageAdapter['batch']>>[1]>['putBack'];
  /** Completion of actual writes; cancellation and unchanged files do not trigger this. */
  onSettled?(status: 'saved' | 'error'): void;
  delay?: number;
  /** Automatic retries before giving up with status 'error'. */
  retries?: number;
  retryDelay?: number;
}

/** Order inside one flush, by the resolved text: item files, then the manifest, then removals. */
function rank(path: string, text: string | null): number {
  if (text === null) return 2;
  return path === MANIFEST_PATH ? 1 : 0;
}

const failure = (path: string, err: unknown) => `Não foi possível salvar ${path}: ${err instanceof Error ? err.message : String(err)}`;

/** Debounced autosave (spec §9/§11): one file per write, retries, and a status for the "não salvo" indicator. */
export function createSaver(adapter: StorageAdapter, options: SaverOptions = {}): Saver {
  const delay = options.delay ?? 400;
  const retries = options.retries ?? 2;
  const retryDelay = options.retryDelay ?? 1000;
  const queue = new Map<string, FileContent>();
  const known = new Map<string, string>();
  let writing: [string, FileContent][] = [];
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<void> = Promise.resolve();
  let failures = 0;
  let status: SaveStatus = 'saved';
  let error: string | null = null;
  let disposed = false;
  let held = false;
  /** Forgotten while a write was on its way: what that write sent is not what the storage holds any more. */
  const forgotten = new Set<string>();

  const settled = (value: 'saved' | 'error') => {
    try { options.onSettled?.(value); } catch { /* Observers cannot break persistence or future flushes. */ }
  };

  const setStatus = (next: SaveStatus, reason: string | null = null) => {
    if (next === status && reason === error) return;
    status = next;
    error = reason;
    for (const listener of listeners) listener();
  };

  const arm = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (!held) void flush(); }, ms);
  };

  const run = async () => {
    if (!queue.size || disposed) return;
    setStatus('saving');
    const taken = [...queue];
    writing = taken;
    queue.clear();
    forgotten.clear();
    let failed: string | null = null;
    let conflict = false;
    let written = false;
    /** Lowest rank that failed: nothing ranked after it is attempted (the manifest never lists a file that isn't written). */
    let blocked = Infinity;
    const requeue = (path: string, content: FileContent) => {
      if (!queue.has(path)) queue.set(path, content);
    };
    // Lazy content is resolved once, up front, so it is ranked by what it actually is (a removal or a write).
    const batch: { path: string; content: FileContent; text: string | null; rank: number }[] = [];
    for (const [path, content] of taken) {
      try {
        const text = typeof content === 'function' ? content() : content;
        batch.push({ path, content, text, rank: rank(path, text) });
      } catch (err) {
        requeue(path, content);
        failed ??= failure(path, err);
        blocked = Math.min(blocked, rank(path, '')); // unresolved: ranked as a write of that path
      }
    }
    batch.sort((a, b) => a.rank - b.rank);
    if (adapter.batch || adapter.writeBatch) {
      if (failed) for (const { path, content } of batch) requeue(path, content);
      const writeBatch = adapter.batch
        ? (items: typeof batch) => adapter.batch!(items.map(({ path, text }) => ({ path, text, expected: known.get(path) ?? null })), { putBack: options.putBack })
        : (items: typeof batch) => adapter.writeBatch!(items.map(({ path, text }) => ({ path, text })));
      const pending = batch.filter(({ path, text }) => text === null || known.get(path) !== text);
      if (!failed && pending.length) {
        try {
          await writeBatch(pending);
          written = true;
          for (const { path, text } of pending) {
            if (text === null || forgotten.has(path)) known.delete(path);
            else known.set(path, text);
          }
        } catch (err) {
          for (const { path, content } of pending) requeue(path, content);
          if (err instanceof StorageConflict) conflict = true;
          failed ??= failure(pending[0]!.path, err);
        }
      }
    } else {
      for (const { path, content, text, rank: order } of batch) {
        if (order > blocked) {
          requeue(path, content);
          continue;
        }
        try {
          if (text === null) {
            await adapter.remove(path);
            written = true;
            known.delete(path);
          } else if (known.get(path) !== text) {
            await adapter.write(path, text);
            written = true;
            if (!forgotten.has(path)) known.set(path, text);
          }
        } catch (err) {
          requeue(path, content);
          if (err instanceof StorageConflict) conflict = true;
          failed ??= failure(path, err);
          blocked = Math.min(blocked, order);
        }
      }
    }
    writing = [];
    if (disposed) return;
    if (failed) {
      // A conflict waits for the person, but what they do next must still be saved.
      failures = conflict ? 0 : failures + 1;
      if (!conflict && failures <= retries) {
        setStatus('pending');
        arm(retryDelay * failures);
      } else {
        clearTimeout(timer);
        setStatus('error', failed);
        settled('error');
      }
      return;
    }
    failures = 0;
    setStatus(queue.size ? 'pending' : 'saved');
    if (written && !queue.size) settled('saved');
  };

  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    chain = chain.then(run);
    return chain;
  };

  return {
    schedule(path, content) {
      if (disposed) return;
      queue.set(path, content);
      if (status !== 'error') setStatus('pending');
      if (status !== 'error' || failures === 0) arm(delay);
    },
    flush,
    hold() {
      held = true;
    },
    get busy() {
      return writing.length > 0;
    },
    idle: () => chain,
    release() {
      held = false;
      if (queue.size) arm(delay);
    },
    seed(files) {
      for (const [path, text] of Object.entries(files)) known.set(path, text);
    },
    known: () => new Map(known),
    isStored: (path) => known.has(path),
    forget(path) {
      if (path === undefined) known.clear();
      else { known.delete(path); forgotten.add(path); }
    },
    retry() {
      failures = 0;
      error = null;
      return flush();
    },
    cancel() {
      queue.clear();
      clearTimeout(timer);
      timer = undefined;
      failures = 0;
      setStatus('saved');
    },
    get status() {
      return status;
    },
    get error() {
      return error;
    },
    hasPending: () => queue.size > 0 || status === 'saving',
    unwritten: () => [...new Map([...writing, ...queue])].map(([path, content]) => [path, typeof content === 'function' ? content() : content]),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      listeners.clear();
    },
  };
}
