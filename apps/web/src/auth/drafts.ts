// No import of storage helpers or of the example here: a lazy chunk that shares them splits the initial load into more files.
import { MANIFEST_PATH } from '@strukt/workspace';
import { readCatalog } from '../workspace/catalogStorage';
import { createIdbAdapter } from '../workspace/idb';

/** A workspace kept in this browser, made without an account. */
export interface BrowserDraft { namespace: string | null; name: string; files: Record<string, string>; touched: number | null }

export async function browserDrafts(): Promise<BrowserDraft[]> {
  const catalog = await readCatalog().catch(() => null);
  const namespaces = new Map<string | null, number | null>([[null, null]]);
  for (const entry of catalog?.entries ?? []) if (entry.location.kind === 'browser') namespaces.set(entry.location.namespace, entry.lastOpenedAt);
  const found: BrowserDraft[] = [];
  for (const [namespace, opened] of namespaces) {
    const storage = createIdbAdapter(namespace), files: Record<string, string> = {};
    for (const path of await storage.list()) {
      const content = path.endsWith('.bak') ? null : await storage.read(path);
      if (content !== null) files[path] = content;
    }
    const text = files[MANIFEST_PATH];
    if (text === undefined) continue;
    let name = 'workspace';
    try { const manifest = JSON.parse(text); if (typeof manifest.name === 'string') name = manifest.name; } catch { /* A damaged manifest still deserves a backup. */ }
    let touched = opened;
    try { touched = Number(localStorage.getItem(`joinlet:touched:${namespace ?? ''}`)) || opened; } catch { /* The catalog's date. */ }
    found.push({ namespace, name, files, touched });
  }
  return found;
}

/** Contents not to offer: copied by some account on this browser, or an example only opened. Offered once changed again. */
const COPIED_KEY = 'joinlet:drafts-copied';
export function copied(): string[] {
  try { const list = JSON.parse(localStorage.getItem(COPIED_KEY) ?? '[]'); return Array.isArray(list) ? list : []; }
  catch { return []; }
}
export function markCopied(id: string): void {
  try { localStorage.setItem(COPIED_KEY, JSON.stringify([...copied(), id].slice(-50))); } catch { /* Asked again next time; the server still makes one copy. */ }
}

/**
 * Runs `open`, which puts an example in the browser, and keeps what it wrote from being offered as the person's work.
 * A workspace that already held work before stays offered.
 */
export async function openingExample(open: () => Promise<void>, pristine: Record<string, string>[]): Promise<void> {
  const before = await browserDrafts();
  await open();
  for (const draft of await browserDrafts()) {
    const old = before.find((other) => other.namespace === draft.namespace);
    if (old && (JSON.stringify(old.files) === JSON.stringify(draft.files) || (pristine.every((example) => hasOwnWork(old.files, example)) && !copied().includes(await draftId(old.files))))) continue;
    markCopied(await draftId(draft.files));
  }
}

/** Any difference from what a first visit writes by itself: an edit, a move, a rename, a logo, a new file. */
export function hasOwnWork(files: Record<string, string>, pristine: Record<string, string>): boolean {
  // Generated files (schema, agent context) change with the app, not with the person.
  return Object.keys(files).some((path) => path !== 'strukt.schema.json' && !path.startsWith('context/') && files[path] !== pristine[path]);
}

type Item = { slug: string; title: string };
const LISTS = ['diagrams', 'docs', 'sketches'] as const;
type Manifest = Partial<Record<(typeof LISTS)[number], Item[]>>;
function manifestOf(files: Record<string, string>): Manifest {
  try { return JSON.parse(files[MANIFEST_PATH]!) as Manifest; } catch { return {}; }
}

export function itemTitles(files: Record<string, string>): string[] {
  const manifest = manifestOf(files);
  return LISTS.flatMap((list) => (Array.isArray(manifest[list]) ? manifest[list]! : []).map((item) => String(item.title)));
}

/** The Cloud's limits (`hostedStore`): one file, then the whole workspace. */
export const FILE_LIMIT = 1_000_000;
export const TOTAL_LIMIT = 25 * 1024 * 1024;

const ownerOf = { diagrams: /^(?:diagrams\/(.+?)\.(?:strukt|layout|flows|perspectives)\.json|versions\/([^/]+)\/.*|comments\/diagram-(.+)\.json)$/, docs: /^(?:docs\/(.+)\.md|comments\/doc-(.+)\.json)$/, sketches: /^sketches\/(.+)\.excalidraw$/ };

/**
 * What can be copied: a file above the limit leaves its item behind (never half of one), an old version or a
 * comment file leaves alone; then old versions, oldest first, and the largest items until the rest fits.
 * Versions left behind are only counted: there can be hundreds.
 */
export function fitDraft(files: Record<string, string>): { files: Record<string, string>; large: string[]; full: string[]; versions: number } {
  const kept = { ...files }, large: string[] = [], full: string[] = [];
  let versions = 0;
  const manifest = manifestOf(files);
  const encoder = new TextEncoder(), sizes = new Map(Object.keys(files).map((path) => [path, encoder.encode(files[path]).length]));
  const size = (path: string) => sizes.get(path)!;
  let total = [...sizes.values()].reduce((sum, bytes) => sum + bytes, 0);
  const remove = (path: string) => { delete kept[path]; total -= size(path); };
  const drop = (path: string, into: string[]) => {
    const list = LISTS.find((kind) => !/^(versions|comments)\//.test(path) && ownerOf[kind].test(path));
    const slug = list && ownerOf[list].exec(path)!.slice(1).find(Boolean);
    const item = list && manifest[list]?.find((entry) => entry.slug === slug);
    if (!list || !item) {
      remove(path);
      if (path.startsWith('versions/')) versions++; else into.push(path);
      return;
    }
    for (const other of Object.keys(kept)) if (ownerOf[list].exec(other)?.slice(1).find(Boolean) === slug) remove(other);
    manifest[list] = manifest[list]!.filter((entry) => entry !== item);
    const text = JSON.stringify(manifest, null, 2) + '\n', bytes = encoder.encode(text).length;
    total += bytes - size(MANIFEST_PATH);
    sizes.set(MANIFEST_PATH, bytes);
    kept[MANIFEST_PATH] = text;
    into.push(item.title);
  };
  for (const path of Object.keys(files)) if (path !== MANIFEST_PATH && kept[path] !== undefined && size(path) > FILE_LIMIT) drop(path, large);
  // The file name starts with the time it was saved, whichever diagram it is of.
  const name = (path: string) => path.slice(path.lastIndexOf('/') + 1);
  const oldVersions = Object.keys(kept).filter((path) => path.startsWith('versions/') && !path.endsWith('/index.json')).sort((a, b) => name(a).localeCompare(name(b)));
  const bySize = Object.keys(kept).filter((path) => /^(diagrams|docs|sketches)\//.test(path)).sort((a, b) => size(b) - size(a));
  for (const path of [...oldVersions, ...bySize]) {
    if (total <= TOTAL_LIMIT) break;
    if (kept[path] !== undefined) drop(path, full);
  }
  return { files: kept, large, full, versions };
}

/** Same content, same id: the server creates one copy however many times it is sent. */
export async function draftId(files: Record<string, string>): Promise<string> {
  const text = JSON.stringify(Object.keys(files).sort().map((path) => [path, files[path]]));
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
