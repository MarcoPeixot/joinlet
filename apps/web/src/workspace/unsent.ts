import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

/**
 * Edits of a shared doc or diagram the server has not confirmed yet: what the screen may claim about them, and their
 * copy in this browser, so that F5, closing the tab or a server restart do not lose them. No Yjs here: the save
 * indicator is in the initial bundle.
 */
export type SyncState = 'saved' | 'saving' | 'offline';

export const unsentStore = createStore<{ sync: SyncState; /** localStorage refused a copy: leaving now would lose it. */ volatile: boolean }>()(() => ({ sync: 'saved', volatile: false }));
export const useSyncState = () => useStore(unsentStore, (s) => s.sync);

export const UNSENT_PREFIX = 'joinlet:unsent:';

/** One entry per client instance: two tabs never overwrite each other's copy. */
export const unsentRoom = (repo: string, item: string) => `${UNSENT_PREFIX}${JSON.stringify([repo, item])}:`;

/** Every copy left for a room (by this tab before a reload, or by tabs since closed). */
export function readUnsent(room: string): { key: string; update: Uint8Array }[] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(room)).flatMap((key) => {
      try { return [{ key, update: Uint8Array.from(atob(localStorage.getItem(key)!), (char) => char.charCodeAt(0)) }]; }
      catch { return []; }
    });
  } catch { return []; }
}

export function writeUnsent(key: string, update: Uint8Array): boolean {
  try {
    let binary = '';
    for (let at = 0; at < update.length; at += 0x8000) binary += String.fromCharCode(...update.subarray(at, at + 0x8000));
    localStorage.setItem(key, btoa(binary));
    return true;
  } catch { return false; }
}

export function removeUnsent(key: string): void {
  try { localStorage.removeItem(key); } catch { /* storage blocked: nothing was written either */ }
}

/** The items of `repo` that still have something to send. */
export function unsentItems(repo: string): string[] {
  try {
    const items = Object.keys(localStorage).filter((key) => key.startsWith(UNSENT_PREFIX)).flatMap((key) => {
      try {
        const [of, item] = JSON.parse(key.slice(UNSENT_PREFIX.length, key.lastIndexOf(':'))) as [string, string];
        return of === repo ? [item] : [];
      } catch { return []; }
    });
    return [...new Set(items)];
  } catch { return []; }
}
