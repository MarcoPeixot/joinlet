/** Past this many differences the changed region is not aligned: it counts as one change. */
const MAX_EDITS = 3_000;
const WARNING = '> Aviso do Joinlet: este trecho mudou no arquivo e aqui ao mesmo tempo. Ficaram as duas versões.';

/** The range `[start, end)` of the base replaced by `add`. */
interface Change { start: number; end: number; add: string[] }

const words = (text: string): string[] => text.match(/[\p{L}\p{N}_]+|\n|[^\S\n]+|./gu) ?? [];
const isPunctuation = (word: string | undefined) => word !== undefined && /^[^\s\p{L}\p{N}_]+$/u.test(word);

/**
 * The same text can often be inserted or removed at several places (`a;` → `a;b;` is `b;` after or `;b` before the last
 * `;`). Both sides of a merge must pick the same one, or the same typing lands twice: the latest.
 */
function slide(a: string[], list: Change[]): Change[] {
  list.forEach((change, index) => {
    const limit = list[index + 1]?.start ?? a.length;
    const removed = change.end - change.start;
    if (removed && change.add.length) return;
    while (change.end < limit && a[change.end] === (removed ? a[change.start] : change.add[0])) {
      if (!removed) change.add = [...change.add.slice(1), change.add[0]!];
      change.start++;
      change.end++;
    }
  });
  return list;
}

/** Myers' diff, as the changes that turn `a` into `b`. */
function changes(a: string[], b: string[]): Change[] {
  let head = 0, endA = a.length, endB = b.length;
  while (head < endA && head < endB && a[head] === b[head]) head++;
  while (endA > head && endB > head && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const n = endA - head, m = endB - head;
  if (!n && !m) return [];
  const whole = [{ start: head, end: endA, add: b.slice(head, endB) }];
  const trace: Int32Array[] = [];
  // reach[d + 1 + k]: how far into `a` the furthest path with `d` differences gets on diagonal k.
  let reach = new Int32Array(3), steps = -1;
  for (let d = 0; steps < 0 && d <= Math.min(n + m, MAX_EDITS); d++) {
    const next = new Int32Array(2 * d + 3);
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && reach[d + k - 1]! < reach[d + k + 1]!);
      let x = d === 0 ? 0 : down ? reach[d + k + 1]! : reach[d + k - 1]! + 1;
      while (x < n && x - k < m && a[head + x] === b[head + x - k]) x++;
      next[d + 1 + k] = x;
      if (x >= n && x - k >= m) steps = d;
    }
    trace.push(next);
    reach = next;
  }
  if (steps < 0) return whole;
  const out: Change[] = [];
  for (let d = steps, x = n, y = m; d > 0; d--) {
    const before = trace[d - 1]!, k = x - y;
    const down = k === -d || (k !== d && before[d + k - 1]! < before[d + k + 1]!);
    const fromK = down ? k + 1 : k - 1, fromX = before[d + fromK]!, fromY = fromX - fromK;
    const start = head + fromX, change = down ? { start, end: start, add: [b[head + fromY]!] } : { start, end: start + 1, add: [] as string[] };
    const last = out[0];
    if (last && change.end === last.start) out[0] = { start: change.start, end: last.end, add: [...change.add, ...last.add] };
    else out.unshift(change);
    x = fromX;
    y = fromY;
  }
  return slide(a, out);
}

const holds = (whole: string[], part: string[]) => !part.length || whole.some((_, at) => part.every((word, index) => whole[at + index] === word));

/**
 * Both sides rewrote the same stretch. Ours stays whole; of theirs, only the span that ours does not already have, so
 * that what a save without a record had merged before never comes a second time.
 */
function both(ours: string[], theirs: string[]): string[] {
  if (holds(theirs, ours)) return theirs;
  let start = -1, end = -1, shift = 0;
  for (const change of changes(ours, theirs)) {
    const at = change.start + shift;
    if (change.add.length) { if (start < 0) start = at; end = at + change.add.length; }
    shift += change.add.length - (change.end - change.start);
  }
  // The punctuation right after the last word goes with it.
  while (start >= 0 && isPunctuation(theirs[end])) end++;
  const extra = theirs.slice(Math.max(start, 0), Math.max(end, 0));
  return holds(ours, extra) ? ours : ours.concat(`\n\n${WARNING}\n\n`, extra);
}

/** The splices that turn `from` into `to`, last first, so that each position is still valid when it is applied. */
export function textSplices(from: string, to: string): { at: number; remove: number; insert: string }[] {
  const a = words(from);
  const offsets = [0];
  for (const word of a) offsets.push(offsets[offsets.length - 1]! + word.length);
  return changes(a, words(to)).map((change) => ({ at: offsets[change.start]!, remove: offsets[change.end]! - offsets[change.start]!, insert: change.add.join('') })).reverse();
}

/** Three-way merge of a text: what each side changed since `base`, nothing refused and nothing lost. */
export function mergeTexts(base: string, ours: string, theirs: string): string {
  const from = words(base);
  const sides = [changes(from, words(ours)), changes(from, words(theirs))];
  const all = sides.flatMap((list, side) => list.map((change) => ({ ...change, side }))).sort((a, b) => a.start - b.start || a.end - b.end);
  /** One side's text for the base range `[start, end)`, which holds all of its changes there. */
  const region = (list: Change[], start: number, end: number) => {
    let out: string[] = [], at = start;
    for (const change of list) { out = out.concat(from.slice(at, change.start), change.add); at = change.end; }
    return out.concat(from.slice(at, end));
  };
  let out = '', done = 0;
  for (let index = 0; index < all.length;) {
    const { start } = all[index]!;
    let { end } = all[index]!;
    const group = [all[index++]!];
    // Changes that only touch (one ends where the other starts) are applied one after the other, as live editing does.
    while (index < all.length && (all[index]!.start < end || all[index]!.start === start)) { end = Math.max(end, all[index]!.end); group.push(all[index++]!); }
    const [mine, file] = [0, 1].map((side) => group.filter((change) => change.side === side));
    const merged = !file!.length ? region(mine!, start, end) : !mine!.length ? region(file!, start, end) : both(region(mine!, start, end), region(file!, start, end));
    out += from.slice(done, start).join('') + merged.join('');
    done = end;
  }
  return out + from.slice(done).join('');
}
