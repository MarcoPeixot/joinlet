/**
 * Three-way merge of one `.arch/` file that changed both in the Joinlet and in the folder since the last
 * synchronization. Changes to different places are both kept; a change to the same place is a conflict,
 * settled by `prefer` (the Joinlet's `cloud` or the computer's `folder`).
 */
import { parseDiagramJson, printDiagramJson } from '@strukt/json';

export type MergeSide = 'cloud' | 'folder';
/** `whole`: the two versions cannot be joined at all, so a choice keeps one of them entirely. */
export interface MergedFile { text: string | null; conflict: boolean; whole?: boolean }

type Json = unknown;
/** Line-table cells left for a whole upload; a file that no longer fits is a conflict, as one too large by itself. */
export interface MergeBudget { cells: number }

/**
 * One number per distinct value, whatever the order of its keys. Each object is read once, so comparing is free
 * however deep or wide the file is.
 */
function identity() {
  const byShape = new Map<string, number>(), byObject = new WeakMap<object, number>();
  const of = (v: Json): number | undefined => {
    if (v === undefined) return undefined;
    const object = v !== null && typeof v === 'object' ? v : null;
    const known = object && byObject.get(object);
    if (known !== null && known !== undefined) return known;
    const shape = Array.isArray(v) ? `[${v.map(of).join()}]`
      : isObject(v) ? `{${Object.keys(v).sort().map((key) => `${JSON.stringify(key)}:${of(v[key])}`).join()}}` : JSON.stringify(v);
    let id = byShape.get(shape);
    if (id === undefined) byShape.set(shape, id = byShape.size);
    if (object) byObject.set(object, id);
    return id;
  };
  return of;
}
const isObject = (v: Json): v is Record<string, Json> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Identity of each entry of a list of records (nodes, edges, manifest items), or `null` when it has none. */
function keyed(list: Json): Map<string, Json> | null {
  if (list === undefined) return new Map();
  if (!Array.isArray(list)) return null;
  const map = new Map<string, Json>(), next = new Map<string, number>();
  for (const item of list) {
    if (!isObject(item)) return null;
    const base = item.id ?? item.slug ?? (typeof item.from === 'string' && typeof item.to === 'string' ? `${item.from}>${item.to}>${item.label ?? ''}` : undefined);
    if (typeof base !== 'string') return null;
    let key = base;
    if (map.has(key)) {
      // Where the last repeat of this id stopped: every number below it is taken.
      let n = next.get(base) ?? 2;
      while (map.has(`${base}#${n}`)) n++;
      key = `${base}#${n}`;
      next.set(base, n + 1);
    }
    map.set(key, item);
  }
  return map;
}

function mergeValue(base: Json, cloud: Json, folder: Json, prefer: MergeSide, state: { conflict: boolean; names?: boolean; of: ReturnType<typeof identity> }): Json {
  const same = (a: Json, b: Json) => a === b || state.of(a) === state.of(b);
  if (same(cloud, folder)) return cloud;
  if (same(cloud, base)) return folder;
  if (same(folder, base)) return cloud;
  if (isObject(cloud) && isObject(folder)) {
    const before = isObject(base) ? base : {};
    const out: [string, Json][] = [];
    for (const key of new Set([...Object.keys(cloud), ...Object.keys(folder)])) {
      const own = (o: Record<string, Json>) => Object.hasOwn(o, key) ? o[key] : undefined;
      const value = mergeValue(own(before), own(cloud), own(folder), prefer, state);
      if (value !== undefined) out.push([key, value]);
    }
    return Object.fromEntries(out);
  }
  if (Array.isArray(cloud) && Array.isArray(folder)) {
    const [b, c, f] = [keyed(base), keyed(cloud), keyed(folder)];
    if (b && c && f) return [...new Set([...c.keys(), ...f.keys()])]
      .map((key) => mergeValue(b.get(key), c.get(key), f.get(key), prefer, state))
      .filter((value) => value !== undefined);
    // Entries without an identity (evidence references, the manifest's folder names): when both only added, keep both
    // additions. Any other list of plain values is one value: `[10,20]` and `[10,30]` are two answers, not three items.
    const joinable = [...cloud, ...folder].every((v) => isObject(v) || (state.names && typeof v === 'string'));
    const [was, ours, theirs] = [Array.isArray(base) ? base : [], cloud, folder].map((list) => list.map(state.of));
    const [inOurs, inTheirs] = [new Set(ours), new Set(theirs)];
    if (joinable && was!.every((item) => inOurs.has(item) && inTheirs.has(item))) return [...cloud, ...folder.filter((_, n) => !inOurs.has(theirs![n]))];
  }
  state.conflict = true;
  return prefer === 'cloud' ? cloud : folder;
}

/** For each line of `base` kept in `other`, its index there (longest common subsequence); `null` when too large. */
function matches(base: string[], other: string[], budget?: MergeBudget): Map<number, number> | null {
  const out = new Map<number, number>();
  let start = 0, endBase = base.length, endOther = other.length;
  while (start < endBase && start < endOther && base[start] === other[start]) { out.set(start, start); start++; }
  while (endBase > start && endOther > start && base[endBase - 1] === other[endOther - 1]) out.set(--endBase, --endOther);
  const rows = endBase - start, columns = endOther - start;
  if (rows * columns > Math.min(4_000_000, budget?.cells ?? Infinity)) return null;
  if (budget) budget.cells -= rows * columns;
  const table = Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1));
  for (let i = rows - 1; i >= 0; i--) for (let j = columns - 1; j >= 0; j--) {
    table[i]![j] = base[start + i] === other[start + j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  }
  for (let i = 0, j = 0; i < rows && j < columns;) {
    if (base[start + i] === other[start + j]) out.set(start + i++, start + j++);
    else if (table[i + 1]![j]! >= table[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

function mergeLines(base: string, cloud: string, folder: string, prefer: MergeSide, budget?: MergeBudget): MergedFile {
  const [b, c, f] = [base.split('\n'), cloud.split('\n'), folder.split('\n')];
  const inCloud = matches(b, c, budget), inFolder = matches(b, f, budget);
  if (!inCloud || !inFolder) return { text: prefer === 'cloud' ? cloud : folder, conflict: true };
  const out: string[] = [];
  let conflict = false, i = 0, j = 0, k = 0;
  // Lines of `base` present on both sides anchor the files; each stretch between two anchors is decided alone.
  for (let anchor = 0; anchor <= b.length; anchor++) {
    const atCloud = anchor === b.length ? c.length : inCloud.get(anchor), atFolder = anchor === b.length ? f.length : inFolder.get(anchor);
    if (atCloud === undefined || atFolder === undefined) continue;
    const before = b.slice(i, anchor), ours = c.slice(j, atCloud), theirs = f.slice(k, atFolder);
    const equal = (x: string[], y: string[]) => x.length === y.length && x.every((line, n) => line === y[n]);
    if (equal(ours, before)) out.push(...theirs);
    else if (equal(theirs, before) || equal(ours, theirs)) out.push(...ours);
    else { conflict = true; out.push(...(prefer === 'cloud' ? ours : theirs)); }
    if (anchor < b.length) out.push(b[anchor]!);
    [i, j, k] = [anchor + 1, atCloud + 1, atFolder + 1];
  }
  return { text: out.join('\n'), conflict };
}

/** How many nodes, at any depth, and connections a diagram file holds. */
function entries(diagram: Json): number {
  if (!isObject(diagram)) return 0;
  const nested = (list: Json): number => !Array.isArray(list) ? 0 : list.reduce<number>((n, item) => n + 1 + (isObject(item) ? nested(item.nodes) : 0), 0);
  return nested(diagram.nodes) + nested(diagram.connections);
}

/** `base` is `null` when the file did not exist at the last synchronization; a `null` side removed it. */
export function mergeFile(path: string, base: string | null, cloud: string | null, folder: string | null, prefer: MergeSide, budget?: MergeBudget): MergedFile {
  const chosen = prefer === 'cloud' ? cloud : folder;
  if (cloud === folder) return { text: cloud, conflict: false };
  if (cloud === null || folder === null) return { text: chosen, conflict: true };
  // A sketch is one JSON document without ids to merge by: merging its lines could break it.
  if (path.endsWith('.excalidraw')) return cloud === base ? { text: folder, conflict: false } : folder === base ? { text: cloud, conflict: false } : { text: chosen, conflict: true, whole: true };
  // Positions are not worth asking about: the Joinlet's win.
  const layout = path.endsWith('.layout.json');
  if (path.endsWith('.json')) {
    try {
      const state = { conflict: false, names: path === 'strukt.json', of: identity() };
      const value = mergeValue(base === null ? undefined : JSON.parse(base), JSON.parse(cloud), JSON.parse(folder), layout ? 'cloud' : prefer, state);
      let text = JSON.stringify(value, null, 2) + '\n';
      if (path.endsWith('.strukt.json')) {
        const parsed = parseDiagramJson(text);
        // Both sides are fine alone but not together (an edge to a node the other side removed).
        if (parsed.diagnostics.some((d) => d.severity === 'error')) return { text: chosen, conflict: true, whole: true };
        text = printDiagramJson(parsed.model);
        // A connection the parser had to drop (its node was removed by the other side) is a loss, not a merge.
        if (entries(value) > entries(JSON.parse(text))) return { text: chosen, conflict: true, whole: true };
      }
      return { text, conflict: state.conflict && !layout };
    } catch {
      return { text: chosen, conflict: true };
    }
  }
  return mergeLines(base ?? '', cloud, folder, prefer, budget);
}
