import { readRichDoc } from '@strukt/core';
import type { RichDoc } from '@strukt/core';

/**
 * The AI's layouts, kept in this browser only (never in the repository: the Markdown is the document). The key is
 * a hash of the title and text, so a layout is shown only for exactly the text it was made from.
 */
const STORE = 'joinlet:richdoc:v1';
const KEEP = 8;

/** cyrb53: a 53-bit string hash, plenty to tell eight documents apart. */
export function richKey(title: string, markdown: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  const text = `${title}\0${markdown}`;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}.${text.length}`;
}

function read(): [string, unknown][] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORE) ?? '[]');
    return Array.isArray(raw) ? raw.filter((e): e is [string, unknown] => Array.isArray(e) && e.length === 2 && typeof e[0] === 'string') : [];
  } catch {
    return [];
  }
}

export function loadRichDoc(key: string): RichDoc | null {
  const found = read().find(([k]) => k === key);
  return found ? readRichDoc(found[1]) : null;
}

export function saveRichDoc(key: string, doc: RichDoc): void {
  try {
    const entries = [...read().filter(([k]) => k !== key), [key, doc]].slice(-KEEP);
    localStorage.setItem(STORE, JSON.stringify(entries));
  } catch {
    // Storage full or blocked: the layout still shows this time, it is just generated again next time.
  }
}
