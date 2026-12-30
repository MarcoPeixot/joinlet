import { diffModels } from '@strukt/core';
// No import of storage helpers or of the example here: a lazy chunk that shares them splits the initial load into more files.
import { loadWorkspace, MANIFEST_PATH } from '@strukt/workspace';
import type { Snapshot } from '../state/diagramStore';
import { readCatalog } from '../workspace/catalogStorage';
import { createIdbAdapter } from '../workspace/idb';

/** A workspace kept in this browser, made without an account. */
export interface BrowserDraft { namespace: string | null; name: string; files: Record<string, string> }

export async function browserDrafts(): Promise<BrowserDraft[]> {
  const catalog = await readCatalog().catch(() => null);
  const namespaces = new Set<string | null>([null]);
  for (const entry of catalog?.entries ?? []) if (entry.location.kind === 'browser') namespaces.add(entry.location.namespace);
  const found: BrowserDraft[] = [];
  for (const namespace of namespaces) {
    const storage = createIdbAdapter(namespace), files: Record<string, string> = {};
    for (const path of await storage.list()) {
      const content = path.endsWith('.bak') ? null : await storage.read(path);
      if (content !== null) files[path] = content;
    }
    const text = files[MANIFEST_PATH];
    if (text === undefined) continue;
    let name = 'workspace';
    try { const manifest = JSON.parse(text); if (typeof manifest.name === 'string') name = manifest.name; } catch { /* A damaged manifest still deserves a backup. */ }
    found.push({ namespace, name, files });
  }
  return found;
}

/** False for what the editor creates by itself (the example or an empty workspace): nothing worth offering. */
export async function hasOwnWork(files: Record<string, string>, exampleSnapshot: () => Snapshot): Promise<boolean> {
  if (Object.keys(files).some((path) => path.startsWith('versions/') || path.startsWith('comments/'))) return true;
  // Loading may convert old files: the writes are dropped, the draft is only read.
  const loaded = await loadWorkspace({ kind: 'memory', label: 'draft', read: async (path) => files[path] ?? null, list: async () => Object.keys(files), write: async () => {}, remove: async () => {} });
  if (!loaded) return false;
  const { docs, sketches, diagrams, board } = loaded.data;
  if (Object.keys(docs).length || Object.keys(sketches).length || Object.keys(diagrams).length > 1) return true;
  if (board.sections.length || board.connections.length || board.cards.some((card) => card.kind === 'note')) return true;
  const example = exampleSnapshot().model;
  return Object.values(diagrams).some(({ model }) => Object.keys(model.elements).length > 0 && diffModels(example, model).length > 0);
}

/** Same content, same id: the server creates one copy however many times it is sent. */
export async function draftId(files: Record<string, string>): Promise<string> {
  const text = JSON.stringify(Object.keys(files).sort().map((path) => [path, files[path]]));
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
