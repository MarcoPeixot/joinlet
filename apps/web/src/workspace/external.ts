import type { StorageAdapter } from '@strukt/workspace';
import { navigationIdentity } from './navigation';

export interface ExternalWatcher {
  start(): void;
  stop(): void;
  /** Resets the baseline to what is on disk now (another workspace was opened). */
  resync(): Promise<void>;
  /** After a save or a reload: what someone else wrote meanwhile is reported, the app's own writes are not. */
  check(): Promise<void>;
}

export interface ExternalWatcherOptions {
  /** The adapter of the open workspace; `null` when none is open. */
  adapter: () => StorageAdapter | null;
  /** Called with the paths that changed on disk since the last baseline. */
  onChanges(files: string[]): void;
  /** Base poll interval; doubles while nothing changes. Default: see `pace`. */
  intervalMs?: number;
  /** Back-off ceiling. */
  maxIntervalMs?: number;
  /** `document.visibilityState` source; tests inject one. */
  isVisible?: () => boolean;
  /** Subscribes `wake` to "the user is back" (tab visible, window focused); returns the unsubscribe. Tests inject one. */
  onWake?: (wake: () => void) => () => void;
  timers?: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };
}

/** `versions/`, `context/` and `comments/` are written by the app itself (or by guests, and read by their own poll), so they are not watched. */
export function isWatchedPath(path: string): boolean {
  return !path.startsWith('versions/') && !path.startsWith('context/') && !path.startsWith('comments/');
}

const watched = (stamps: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.entries(stamps).filter(([path]) => isWatchedPath(path)));

const browserWake = (wake: () => void): (() => void) => {
  const onVisible = () => { if (globalThis.document?.visibilityState !== 'hidden') wake(); };
  globalThis.document?.addEventListener('visibilitychange', onVisible);
  globalThis.addEventListener?.('focus', wake);
  return () => {
    globalThis.document?.removeEventListener('visibilitychange', onVisible);
    globalThis.removeEventListener?.('focus', wake);
  };
};

/** Paths whose stamp appeared, vanished or changed between two snapshots. */
export function changedFiles(before: Readonly<Record<string, number>>, after: Readonly<Record<string, number>>): string[] {
  const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...paths]
    .filter((path) => !Object.hasOwn(before, path) || !Object.hasOwn(after, path) || before[path] !== after[path])
    .sort();
}

/**
 * The local engine answers cheaply, and someone using an agent keeps the focus on the terminal, so it is asked
 * steadily. Reading every date of a browser folder costs more: it slows down, but never past 8 s.
 */
const pace = (adapter: StorageAdapter | null): [base: number, max: number] =>
  adapter && navigationIdentity(adapter)?.startsWith('repository:') ? [1500, 1500] : [4000, 8000];

/**
 * Notices when something else (an agent, the git checkout, another editor) writes into the open
 * folder workspace: it compares the file stamps of `.arch/` with the ones it last saw. Kept in this
 * browser, what writes is another tab. Adapters without `stamps()` (memory) simply have no watcher.
 * `outside()` compares text, so the app's own writes never look external and someone else's are not
 * lost by crossing them.
 */
export function createExternalWatcher(options: ExternalWatcherOptions): ExternalWatcher {
  const limits = (): [number, number] => {
    const [base, max] = pace(options.adapter());
    return [options.intervalMs ?? base, options.maxIntervalMs ?? max];
  };
  // Bound to `globalThis`: a bare `setTimeout` destructured into an object throws "Illegal invocation".
  const timers = options.timers ?? {
    setTimeout: (handler: () => void, timeout: number) => globalThis.setTimeout(handler, timeout),
    clearTimeout: (id: ReturnType<typeof globalThis.setTimeout>) => globalThis.clearTimeout(id),
  };
  const isVisible = options.isVisible ?? (() => globalThis.document?.visibilityState !== 'hidden');
  const onWake = options.onWake ?? browserWake;
  let baseline: Record<string, number> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  let running = false;
  let currentMs = 0;
  let polling = false;

  /** Resolves true when the poll completed and found something new. */
  const poll = async (): Promise<boolean | null> => {
    const adapter = options.adapter();
    const stamps = adapter?.stamps;
    if (!adapter || !stamps || polling || !isVisible()) return null;
    polling = true;
    try {
      const next = watched(await stamps.call(adapter));
      if (baseline === null) {
        baseline = next;
        return false;
      }
      let changed = changedFiles(baseline, next);
      if (changed.length && adapter.outside) changed = await adapter.outside(changed);
      baseline = next;
      if (changed.length) options.onChanges(changed);
      return changed.length > 0;
    } catch {
      // A transient read failure (permission flap, folder moved) must not spam the UI; the next poll retries.
      return null;
    } finally {
      polling = false;
    }
  };

  const schedule = () => {
    if (!running) return;
    if (timer) timers.clearTimeout(timer);
    const [base, max] = limits();
    currentMs = Math.max(base, Math.min(currentMs, max));
    timer = timers.setTimeout(() => void tick(), currentMs);
  };

  const tick = async () => {
    const changed = await poll();
    // Only a completed poll that found nothing backs off; a hidden tab or a failure keeps the rhythm.
    if (changed === true) currentMs = 0;
    else if (changed === false) currentMs *= 2;
    schedule();
  };

  const wake = () => {
    if (!running) return;
    currentMs = 0;
    if (timer) timers.clearTimeout(timer);
    void poll().then(schedule); // the check on return does not count towards the back-off: the next one is at the base pace
  };

  const resync = async () => {
    const adapter = options.adapter();
    if (!adapter?.stamps) return;
    try {
      baseline = watched(await adapter.stamps.call(adapter));
    } catch {
      baseline = null; // the next poll starts a fresh baseline
    }
    // Another workspace may have another pace.
    currentMs = 0;
    schedule();
  };

  return {
    start() {
      if (running) return;
      running = true;
      baseline = null;
      currentMs = 0;
      unsubscribe = onWake(wake);
      schedule();
      void poll();
    },
    stop() {
      running = false;
      if (timer) timers.clearTimeout(timer);
      timer = undefined;
      unsubscribe?.();
      unsubscribe = undefined;
    },
    resync,
    async check() {
      if (options.adapter()?.outside) await poll();
      else await resync();
    },
  };
}
