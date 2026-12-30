import { createHash } from 'node:crypto';
import { own } from '@strukt/core';
import type { DiagramModel, DiagramOp } from '@strukt/core';
import type { McpWorkspace } from './workspace';

/**
 * What this agent was actually sent of each item, so a later write can tell its own change from a person's. Only a
 * `revision` it names finds it again: what another conversation read frees nothing. In memory (the hosted server
 * builds one MCP server per request); after a restart the agent is asked to read again.
 */
interface Seen { texts: Map<string, string>; titles: Set<string> }
const seen = new Map<string, Seen>();
/** For the whole server, all accounts together (a JS string takes up to two bytes per character). */
export const MAX_READ_BYTES = 64 * 1024 * 1024;
const MAX_ITEMS = 5000, MAX_REVISIONS = 5;
let bytes = 0;

export const revisionOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);
const keyOf = (ws: McpWorkspace, item: string) => JSON.stringify([ws.scope ?? '', ws.root, ws.archDir, ws.agent ?? '', item]);
const weight = (entry: Seen) => [...entry.texts.values()].reduce((sum, text) => sum + text.length * 2, 0);
export const readBytes = () => bytes;

export function remember(ws: McpWorkspace, item: string, text: string, title: string): string {
  const key = keyOf(ws, item), entry = seen.get(key) ?? { texts: new Map<string, string>(), titles: new Set<string>() };
  const revision = revisionOf(text);
  if (seen.delete(key)) bytes -= weight(entry);
  entry.texts.delete(revision);
  entry.texts.set(revision, text);
  while (entry.texts.size > MAX_REVISIONS) entry.texts.delete(entry.texts.keys().next().value!);
  entry.titles.add(title);
  seen.set(key, entry);
  bytes += weight(entry);
  while (seen.size > MAX_ITEMS || bytes > MAX_READ_BYTES) {
    const [oldest, dropped] = seen.entries().next().value!;
    seen.delete(oldest);
    bytes -= weight(dropped);
  }
  return revision;
}

/** The text the agent was sent under `revision`. */
export function baseOf(ws: McpWorkspace, item: string, revision: string | undefined): string | undefined {
  return revision === undefined ? undefined : seen.get(keyOf(ws, item))?.texts.get(revision);
}

export const sawTitle = (ws: McpWorkspace, item: string, title: string) => !!seen.get(keyOf(ws, item))?.titles.has(title);

type Fields = Record<string, unknown>;
const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

/** The first thing `ops` would overwrite or remove that changed since `base` was read, as a short description. */
export function diagramClash(base: DiagramModel, current: DiagramModel, ops: DiagramOp[]): string | null {
  const element = (model: DiagramModel, id: string) => own(model.elements, id) as unknown as Fields | undefined;
  const edge = (model: DiagramModel, id: string) => model.edges.find((item) => item.id === id) as unknown as Fields | undefined;
  for (const raw of ops) {
    const op = raw as unknown as Fields & { op: string; id?: string; edgeId?: string };
    const onEdge = op.op === 'update_edge' || op.op === 'remove_edge';
    const id = onEdge ? op.edgeId : op.id;
    if (typeof id !== 'string') continue;
    const find = onEdge ? edge : element;
    const before = find(base, id), now = find(current, id);
    if (!before) continue;
    if (!now) return `"${id}" (removido ou renomeado)`;
    const { span: _a, ...was } = before, { span: _b, ...is } = now;
    if ((op.op === 'remove' || op.op === 'remove_edge') && differs(was, is)) return `"${id}"`;
    if (op.op === 'update' || op.op === 'update_edge') {
      const patch = (op.set ?? {}) as Fields;
      for (const key of Object.keys(patch)) if (differs(was[key], is[key]) && differs(patch[key], is[key])) return `"${id}" (${key})`;
    }
  }
  return null;
}
