import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

/**
 * Edits of a shared doc or diagram the server has not confirmed yet: what the screen may claim about them, and their
 * copy in this browser, so that F5, closing the tab or a server restart do not lose them. No Yjs here: the save
 * indicator is in the initial bundle.
 */
/** `unwritten`: the server has the text but could not write it to the file (a full workspace). */
export type SyncState = 'saved' | 'saving' | 'offline' | 'unwritten';

export const unsentStore = createStore<{ sync: SyncState; /** localStorage refused a copy: leaving now would lose it. */ volatile: boolean }>()(() => ({ sync: 'saved', volatile: false }));
export const useSyncState = () => useStore(unsentStore, (s) => s.sync);

export const UNSENT_PREFIX = 'joinlet:unsent:';

/** One entry per client instance: two tabs never overwrite each other's copy. */
export const unsentRoom = (repo: string, item: string) => `${UNSENT_PREFIX}${JSON.stringify([repo, item])}:`;

/** Every copy left for a room (by this tab before a reload, or by tabs since closed), with its readable text. */
export function readUnsent(room: string, member?: string): { key: string; update: Uint8Array; text: string }[] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(room)).flatMap((key) => {
      try {
        const { u, t, m } = JSON.parse(localStorage.getItem(key)!) as { u: string; t: string; m?: string };
        if (otherAccount(m, member)) return [];
        return [{ key, update: Uint8Array.from(atob(u), (char) => char.charCodeAt(0)), text: String(t) }];
      } catch { return []; }
    });
  } catch { return []; }
}

/** A copy typed under one account is never sent or shown under another. */
const otherAccount = (written: string | undefined, now: string | undefined) => written !== undefined && now !== undefined && written !== now;

export function writeUnsent(key: string, update: Uint8Array, text: string, member?: string): boolean {
  try {
    let binary = '';
    for (let at = 0; at < update.length; at += 0x8000) binary += String.fromCharCode(...update.subarray(at, at + 0x8000));
    localStorage.setItem(key, JSON.stringify({ u: btoa(binary), t: text, m: member }));
    return true;
  } catch { return false; }
}

export function removeUnsent(key: string): void {
  try { localStorage.removeItem(key); } catch { /* storage blocked: nothing was written either */ }
}

/** Every copy of `repo` waiting in this browser, whichever tab left it. */
export function unsentEntries(repo: string, member?: string): { key: string; item: string; text: string }[] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(UNSENT_PREFIX)).flatMap((key) => {
      try {
        const [of, item] = JSON.parse(key.slice(UNSENT_PREFIX.length, key.lastIndexOf(':'))) as [string, string];
        if (of !== repo) return [];
        const { t, m } = JSON.parse(localStorage.getItem(key)!) as { t: string; m?: string };
        return otherAccount(m, member) ? [] : [{ key, item, text: String(t) }];
      } catch { return []; }
    });
  } catch { return []; }
}

const KEPT_PREFIX = 'joinlet:refused:';
/** Text the server will never accept: shown until the person dismisses it, so it can be copied. */
export interface KeptText { key: string; repo: string; item: string; text: string }

function readKept(): KeptText[] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(KEPT_PREFIX)).flatMap((key) => {
      try { return [{ ...JSON.parse(localStorage.getItem(key)!) as Omit<KeptText, 'key'>, key }]; } catch { return []; }
    });
  } catch { return []; }
}

export const keptStore = createStore<{ kept: KeptText[] }>()(() => ({ kept: readKept() }));

export function keepText(repo: string, item: string, text: string): void {
  const key = `${KEPT_PREFIX}${Date.now().toString(36)}-${keptStore.getState().kept.length}`;
  try { localStorage.setItem(key, JSON.stringify({ repo, item, text })); } catch { /* shown for this page only */ }
  keptStore.setState(({ kept }) => ({ kept: [...kept, { key, repo, item, text }] }));
}

export function dropKept(key: string): void {
  removeUnsent(key);
  keptStore.setState(({ kept }) => ({ kept: kept.filter((entry) => entry.key !== key) }));
}
