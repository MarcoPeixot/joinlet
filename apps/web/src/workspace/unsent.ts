import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

/**
 * Edits of a shared doc or diagram the server has not confirmed yet: what the screen may claim about them, and their
 * copy in this browser, so that F5, closing the tab or a server restart do not lose them. No Yjs here: the save
 * indicator is in the initial bundle.
 */
/** `unwritten`: the server has the text but could not write it to the file (a full workspace). */
export type SyncState = 'saved' | 'saving' | 'offline' | 'unwritten';

export const unsentStore = createStore<{ sync: SyncState; /** localStorage refused a copy: leaving now would lose it. */ volatile: boolean; /** `unwritten` because the workspace is full. */ full: boolean; /** `unwritten` because a document passed the 1 MB a Cloud file holds. */ tooBig: boolean }>()(() => ({ sync: 'saved', volatile: false, full: false, tooBig: false }));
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

/** Whose text a session types: a GitHub repository session names its account apart from `member`, which also owns comments. */
export const authorOf = (session: { member?: string; account?: string } | null | undefined): string | undefined => session?.member ?? session?.account;

/** A copy typed under one account is never sent or shown under another. */
export const otherAccount = (written: string | undefined, now: string | undefined) => written !== undefined && now !== undefined && written !== now;

/** Copies that could not move to the recovery box (storage full): left in place, and not resent until a reload. */
export const quarantined = new Set<string>();

let lookup: (item: string) => string | undefined = () => undefined;
/** The workspace's titles, so that what is offered back is named as the person knows it. */
export const setTitleLookup = (next: typeof lookup): void => { lookup = next; };
export const titleOf = (item: string): string | undefined => lookup(item);

export function writeUnsent(key: string, update: Uint8Array, text: string, member?: string, title?: string): boolean {
  try {
    let binary = '';
    for (let at = 0; at < update.length; at += 0x8000) binary += String.fromCharCode(...update.subarray(at, at + 0x8000));
    localStorage.setItem(key, JSON.stringify({ u: btoa(binary), t: text, m: member, n: title }));
    return true;
  } catch { return false; }
}

export function removeUnsent(key: string): void {
  try { localStorage.removeItem(key); } catch { /* storage blocked: nothing was written either */ }
}

/** What `author` typed here and never reached a workspace. A copy of unknown author is nobody's to read. */
export function textsOf(author: string): { key: string; item: string; text: string; title?: string }[] {
  return everyText().filter((entry) => entry.member === author);
}

/** Whether anyone's text waits in this browser, without saying whose or what. */
export const hasSavedText = (): boolean => everyText().length > 0;

function everyText(): { key: string; item: string; text: string; title?: string; member?: string }[] {
  const waiting: { key: string; item: string; text: string; title?: string; member?: string }[] = [];
  try {
    for (const key of Object.keys(localStorage).filter((key) => key.startsWith(UNSENT_PREFIX))) {
      try {
        const [, item] = JSON.parse(key.slice(UNSENT_PREFIX.length, key.lastIndexOf(':'))) as [string, string];
        const { t, m, n } = JSON.parse(localStorage.getItem(key)!) as { t: string; m?: string; n?: string };
        waiting.push({ key, item, text: String(t), title: n, member: m });
      } catch { /* an unreadable copy is not offered */ }
    }
  } catch { /* storage blocked */ }
  return [...waiting, ...keptStore.getState().kept].filter((entry) => entry.text);
}

/** Every copy of `repo` waiting in this browser, whichever tab left it. */
export function unsentEntries(repo: string, member?: string): { key: string; item: string; text: string; title?: string }[] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(UNSENT_PREFIX)).flatMap((key) => {
      try {
        const [of, item] = JSON.parse(key.slice(UNSENT_PREFIX.length, key.lastIndexOf(':'))) as [string, string];
        if (of !== repo) return [];
        const { t, m, n } = JSON.parse(localStorage.getItem(key)!) as { t: string; m?: string; n?: string };
        return otherAccount(m, member) ? [] : [{ key, item, text: String(t), title: n }];
      } catch { return []; }
    });
  } catch { return []; }
}

const KEPT_PREFIX = 'joinlet:refused:';
/** Text the server will never accept: shown until the person dismisses it, so it can be copied. */
export interface KeptText { key: string; repo: string; item: string; text: string; title?: string; member?: string; /** This browser refused to store it: it only exists on this page. */ unstored?: boolean }

function readKept(): KeptText[] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(KEPT_PREFIX)).flatMap((key) => {
      try { return [{ ...JSON.parse(localStorage.getItem(key)!) as Omit<KeptText, 'key'>, key }]; } catch { return []; }
    });
  } catch { return []; }
}

export const keptStore = createStore<{ kept: KeptText[] }>()(() => ({ kept: readKept() }));

/** False when it is only on screen: the caller keeps its own copy, and leaving the page asks first. */
export function keepText(entry: Omit<KeptText, 'key' | 'unstored'>): boolean {
  const key = `${KEPT_PREFIX}${Date.now().toString(36)}-${keptStore.getState().kept.length}`;
  let stored = true;
  try { localStorage.setItem(key, JSON.stringify(entry)); } catch { stored = false; }
  keptStore.setState(({ kept }) => ({ kept: [...kept, { ...entry, key, ...(stored ? {} : { unstored: true }) }] }));
  return stored;
}

export function dropKept(key: string): void {
  removeUnsent(key);
  keptStore.setState(({ kept }) => ({ kept: kept.filter((entry) => entry.key !== key) }));
}
