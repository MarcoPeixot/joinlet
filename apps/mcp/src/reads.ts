import { createHash } from 'node:crypto';
import { own } from '@strukt/core';
import type { DiagramModel, DiagramOp } from '@strukt/core';
import type { McpWorkspace } from './workspace';

/**
 * What this agent was last shown of each item, so a later write can tell its own change from a person's. In memory:
 * the hosted server builds one MCP server per request, and after a restart the agent is asked to read again.
 */
interface Seen { texts: Map<string, string>; last: string; titles: Set<string> }
const seen = new Map<string, Seen>();
const MAX_ITEMS = 500, MAX_REVISIONS = 5;

export const revisionOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);
const keyOf = (ws: McpWorkspace, item: string) => JSON.stringify([ws.root, ws.archDir, ws.agent ?? '', item]);

export function remember(ws: McpWorkspace, item: string, text: string, title: string): string {
  const key = keyOf(ws, item), entry = seen.get(key) ?? { texts: new Map<string, string>(), last: '', titles: new Set<string>() };
  const revision = revisionOf(text);
  entry.texts.delete(revision);
  entry.texts.set(revision, text);
  while (entry.texts.size > MAX_REVISIONS) entry.texts.delete(entry.texts.keys().next().value!);
  entry.last = revision;
  entry.titles.add(title);
  seen.delete(key);
  seen.set(key, entry);
  while (seen.size > MAX_ITEMS) seen.delete(seen.keys().next().value!);
  return revision;
}

/** The text the agent read (the revision it names, else the last one shown to it). */
export function baseOf(ws: McpWorkspace, item: string, revision?: string): string | undefined {
  const entry = seen.get(keyOf(ws, item));
  return entry?.texts.get(revision ?? entry.last);
}

export const sawTitle = (ws: McpWorkspace, item: string, title: string) => !!seen.get(keyOf(ws, item))?.titles.has(title);

type Fields = Record<string, unknown>;
const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

/** The first thing `ops` would overwrite or remove that changed since `base` was read, as a short description. */
export function diagramClash(base: DiagramModel, current: DiagramModel, ops: DiagramOp[]): string | null {
  const element = (model: DiagramModel, id: string) => own(model.elements, id) as unknown as Fields | undefined;
  const edge = (model: DiagramModel, id: string) => model.edges.find((item) => item.id === id) as unknown as Fields | undefined;
  for (const raw of ops) {
    const op = raw as unknown as Fields & { op: string; id?: string };
    if (typeof op.id !== 'string') continue;
    const find = op.op === 'update_edge' || op.op === 'remove_edge' ? edge : element;
    const before = find(base, op.id), now = find(current, op.id);
    if (!before) continue;
    if (!now) return `"${op.id}" (removido ou renomeado)`;
    const { span: _a, ...was } = before, { span: _b, ...is } = now;
    if ((op.op === 'remove' || op.op === 'remove_edge') && differs(was, is)) return `"${op.id}"`;
    if (op.op === 'update' || op.op === 'update_edge') {
      const patch = (op.set ?? {}) as Fields;
      for (const key of Object.keys(patch)) if (differs(was[key], is[key]) && differs(patch[key], is[key])) return `"${op.id}" (${key})`;
    }
  }
  return null;
}
