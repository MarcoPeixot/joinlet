import { mergeTexts } from '@strukt/workspace/collaboration-merge';
import { mergeFile } from '@strukt/workspace/repository-merge';
import type { MergedFile, MergeSide } from '@strukt/workspace/repository-merge';

interface Node { id: string; nodes?: Node[] }
interface Diagram { nodes?: Node[]; connections?: { from: string; to: string }[] }

const byId = (nodes: Node[] = [], out = new Map<string, Node>()): Map<string, Node> => {
  for (const node of nodes) { out.set(node.id, node); byId(node.nodes, out); }
  return out;
};

/** `mine` without what cannot live next to `stored`: a node it still connects comes back, a connection to a node it removed goes. */
function fitted(base: string, mine: string, stored: string): string {
  const [was, own, theirs] = [base, mine, stored].map((text) => JSON.parse(text) as Diagram) as [Diagram, Diagram, Diagram];
  const before = byId(was.nodes), ownNodes = byId(own.nodes), theirNodes = byId(theirs.nodes);
  for (const id of new Set((theirs.connections ?? []).flatMap((c) => [c.from, c.to]))) {
    const node = before.get(id);
    if (node && !ownNodes.has(id)) (own.nodes ??= []).push(node);
  }
  const gone = (id: string) => before.has(id) && !theirNodes.has(id);
  if (own.connections) own.connections = own.connections.filter((c) => !gone(c.from) && !gone(c.to));
  return JSON.stringify(own);
}

/**
 * `mergeFile` for what is on screen (`mine`) and what is stored.
 * When storage wins, a diagram loses only what really clashes, not every change made on screen.
 * A paragraph is one line in Markdown, so two changes to a line are only a clash when they touch the same words.
 */
export function join(path: string, base: string | null, mine: string, stored: string, prefer: MergeSide): MergedFile {
  const merged = mergeFile(path, base, mine, stored, prefer);
  if (merged.conflict && base !== null && path.endsWith('.md')) {
    let clashed = false;
    const text = mergeTexts(base, mine, stored, false, () => { clashed = true; });
    return clashed ? merged : { text, conflict: false };
  }
  if (!merged.whole || !path.endsWith('.strukt.json') || prefer !== 'folder' || base === null) return merged;
  const again = mergeFile(path, base, fitted(base, mine, stored), stored, prefer);
  return again.whole ? merged : { text: again.text, conflict: true };
}
