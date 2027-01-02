import {
  BOARD_PATH, CONCERNS_PATH, EVIDENCE_PATH, ITEM_KINDS, ITEM_LIST, MANIFEST_PATH, SHARED_PATH, flowsPath, itemPaths, parseBoard, parseConcerns, parseEvidence, parseManifest, parseShared, perspectivesPath, workspaceFiles,
} from '@strukt/workspace';
import type { StorageAdapter, WorkspaceData } from '@strukt/workspace';
import { mergeTexts } from '@strukt/workspace/collaboration-merge';
import { mergeFile } from '@strukt/workspace/repository-merge';
import type { MergedFile, MergeSide } from '@strukt/workspace/repository-merge';
import { mergeManifestTexts, mergeSketchTexts } from './manifestMerge';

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

/** What a reload compares. Texts by path: as the read began, on screen now, in the disk, and known to be stored. */
interface Meeting {
  before: Record<string, string | undefined>;
  now: Record<string, string>;
  disk: Record<string, string>;
  storedBefore: ReadonlyMap<string, string>;
  stored: ReadonlyMap<string, string>;
  /** Files an open room owns: the screen is ahead of them. */
  rooms: readonly string[];
  /** The host checks each deletion against what was on screen. */
  shared: boolean;
  prefer: MergeSide;
}

/**
 * What a reload puts on screen: the disk with what the screen changed since (`changed`, `null` when nothing did).
 * `aside`: what lost its place, to be kept elsewhere.
 */
export function meet({ before, now, disk, storedBefore, stored, rooms, shared, prefer }: Meeting): { files: Record<string, string>; aside: [string, string][]; changed: string[]; kept: boolean } {
  const files = { ...disk }, aside: [string, string][] = [], changed: string[] = [];
  let kept = false;
  for (const path of new Set([...Object.keys(before), ...Object.keys(now), ...rooms])) {
    const known = stored.get(path), room = rooms.includes(path), mine = now[path], theirs = disk[path];
    // The screen as the read began, except where this tab saved since: that text is not a change from outside.
    const base = known !== undefined && known !== storedBefore.get(path) ? known : before[path];
    if (mine !== base && !room) changed.push(path);
    if ((mine === base || mine === theirs) && !room) continue;
    kept = true;
    if (mine === undefined) {
      // Deleted here while it was being written there: nobody has seen what goes.
      if (!shared && theirs !== undefined && theirs !== base) aside.push([path, theirs]);
      delete files[path];
    }
    else if (room || (theirs === undefined && base === undefined)) files[path] = mine;
    // Deleted there while edited here: it stays deleted, and the text is set aside.
    else if (theirs === undefined) aside.push([path, mine]);
    else {
      const merged = join(path, base ?? null, mine, theirs, prefer);
      files[path] = merged.text ?? theirs;
      if (merged.conflict) aside.push([path, prefer === 'cloud' ? theirs : mine]);
    }
  }
  return { files, aside, changed, kept };
}

type Batch = Parameters<NonNullable<StorageAdapter['batch']>>;
type Texts = ReadonlyMap<string, string | null>;

/** The files that hold a part of every item: its name, its card and arrows, its evidence and what it shares. */
export const AROUND = [MANIFEST_PATH, BOARD_PATH, EVIDENCE_PATH, SHARED_PATH, CONCERNS_PATH];

/**
 * What a tab of this browser writes when another tab saved something it has not taken in yet. Each file is joined with
 * the `stored` one; where both changed the same words, the last save stays. What one tab deletes without having seen
 * what the other wrote there stays, and an item comes back whole and to the list: a deletion never takes along what
 * someone is writing. `seen`: each file as this tab last had it.
 */
export function together(changes: Batch[0], stored: Texts, seen: Texts, putBack?: NonNullable<Batch[1]>['putBack']): Map<string, string | null> {
  const write = ({ path, text, expected }: Batch[0][number]): string | null => {
    const theirs = stored.get(path) ?? null;
    // Changed by this tab alone, or written by each tab from what it shows.
    if (theirs === null || theirs === (seen.get(path) ?? expected) || path.startsWith('context/')) return text;
    if (text === null) return theirs;
    // Nothing known to be stored, and yet seen: "Desfazer" puts back what this tab deleted.
    const base = expected ?? seen.get(path) ?? null;
    if (path === MANIFEST_PATH) return mergeManifestTexts(base, text, theirs);
    if (path.endsWith('.excalidraw')) return mergeSketchTexts(base, text, theirs) ?? text;
    // The last save wins. Of a diagram only what clashes with it is lost, not all that the other tab did.
    return (path.endsWith('.strukt.json') ? join(path, base, theirs, text, 'folder') : join(path, base, text, theirs, 'cloud')).text;
  };
  const next = new Map(changes.map((change) => [change.path, write(change)]));
  const around = (path: string) => (next.has(path) ? next.get(path) : stored.get(path)) ?? null;
  const kept: string[] = [];
  let data: WorkspaceData;
  try {
    data = {
      manifest: parseManifest(around(MANIFEST_PATH) ?? '').manifest, board: parseBoard(around(BOARD_PATH)), evidence: parseEvidence(around(EVIDENCE_PATH)),
      shared: parseShared(around(SHARED_PATH)), concerns: parseConcerns(around(CONCERNS_PATH)), diagrams: {}, docs: {}, sketches: {},
    };
  } catch { return next; } // No list to put anything back in.
  for (const { path } of changes) {
    const [, key, slug] = /^(diagrams|docs|sketches)\/([^/.]+)\./.exec(path) ?? [];
    const kind = ITEM_KINDS.find((kind) => ITEM_LIST[kind] === key);
    if (!kind || next.get(path) === null || data.manifest[ITEM_LIST[kind]].some((entry) => entry.slug === slug)) continue;
    const whole = putBack?.(data, kind, slug!);
    if (!whole) continue;
    data = whole;
    kept.push(...itemPaths(kind, slug!), ...(kind === 'diagram' ? [flowsPath(slug!), perspectivesPath(slug!)] : []));
  }
  if (!kept.length) return next;
  const files = workspaceFiles(data);
  for (const path of AROUND) if (Object.hasOwn(files, path)) next.set(path, files[path]!);
  for (const path of kept) {
    const change = changes.find((change) => change.path === path);
    // Deleted here: as this tab last showed it, with what the other wrote.
    if (!change || change.text === null) next.set(path, write({ path, text: files[path] ?? null, expected: change?.expected ?? null }));
  }
  return next;
}
