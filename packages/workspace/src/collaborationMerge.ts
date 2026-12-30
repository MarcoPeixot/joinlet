/** Past this many differences the changed region is not aligned (see `changes`). */
const MAX_EDITS = 3_000;
const WARNING = '> Aviso do Joinlet: este trecho mudou no arquivo e aqui ao mesmo tempo. Ficaram as duas versões.';

/** The range `[start, end)` of the base replaced by `add`. */
interface Change { start: number; end: number; add: string[] }

const words = (text: string): string[] => text.match(/[\p{L}\p{N}_]+|\n|[^\S\n]+|./gu) ?? [];
const lines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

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

/**
 * Myers' diff, as the changes that turn `a` into `b`. Past `MAX_EDITS` the whole region counts as one change, unless
 * `paired` (lines) and both have as many: then they are compared one to one, which covers a reindent or a replace-all.
 */
function changes(a: string[], b: string[], paired = false): Change[] {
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
  if (steps < 0) {
    if (!paired || n !== m) return whole;
    return a.slice(head, endA).flatMap((line, i) => line === b[head + i] ? [] : [{ start: head + i, end: head + i + 1, add: [b[head + i]!] }]);
  }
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

/** Line changes, one per line where as many lines replace as many, so that each is merged on its own. */
const lineChanges = (from: string[], to: string[]) => changes(from, to, true).flatMap((change) => change.end - change.start !== change.add.length
  ? [change]
  : change.add.map((line, i) => ({ start: change.start + i, end: change.start + i + 1, add: [line] })));

const holds = (whole: string[], part: string[]) => !part.length || whole.some((_, at) => part.every((word, index) => whole[at + index] === word));

/** Lines and `;`-ended statements: what counts as already there when the base may be old. */
const pieces = (list: string[]) => list.reduce<string[][]>((out, word) => {
  const last = out[out.length - 1];
  if (!last || /^[\n;]$/.test(last[last.length - 1]!)) out.push([word]);
  else last.push(word);
  return out;
}, []);

/**
 * `behind`: a save failed, so what is taken as the base may be older than what was written. `reopened`: that may be so
 * too, and nobody saw the two texts meet.
 */
export type MergeCase = 'live' | 'behind' | 'reopened';

/**
 * Two texts for the same place: both stay, ours first, once if they are equal. Behind, a whole piece of theirs that
 * ours has does not come a second time.
 */
function join(ours: string, theirs: string, behind: boolean, between: string): string {
  if (ours === theirs || !theirs) return ours;
  if (!ours) return theirs;
  let extra = theirs;
  if (behind) {
    const a = words(ours), b = words(theirs);
    if (holds(b, a)) return theirs;
    extra = holds(a, b) ? '' : pieces(b).filter((piece) => !piece.join('').trim() || !holds(a, piece)).flat().join('');
    if (!extra.trim()) return ours;
  }
  return ours + between + extra;
}

/** Lines first, then words inside each changed stretch of lines: small changes are found however large the text is. */
function wordChanges(from: string, to: string): Change[] {
  const a = lines(from);
  let at = 0, line = 0;
  return lineChanges(a, lines(to)).flatMap((change) => {
    for (; line < change.start; line++) at += words(a[line]!).length;
    return changes(words(a.slice(change.start, change.end).join('')), words(change.add.join(''))).map(({ start, end, add }) => ({ start: at + start, end: at + end, add }));
  });
}

/** The splices that turn `from` into `to`, last first, so that each position is still valid when it is applied. */
export function textSplices(from: string, to: string): { at: number; remove: number; insert: string }[] {
  const offsets = [0];
  for (const word of words(from)) offsets.push(offsets[offsets.length - 1]! + word.length);
  return wordChanges(from, to).map((change) => ({ at: offsets[change.start]!, remove: offsets[change.end]! - offsets[change.start]!, insert: change.add.join('') })).reverse();
}

/** `side`: 0 ours, 1 theirs, -1 marks lines that are merged as a whole. */
interface Sided extends Change { side: number }

/** Changes that overlap, or start at the same place, with the range of the base they cover. */
function clusters(list: Sided[], length: number): { start: number; end: number; group: Sided[] }[] {
  const all = [...list].sort((a, b) => a.start - b.start || a.side - b.side || a.end - b.end), out = [];
  for (let index = 0; index < all.length;) {
    const { start } = all[index]!;
    let { end } = all[index]!;
    const group = [all[index++]!];
    // A marked range that ends the text also takes what is added after it.
    while (index < all.length && (all[index]!.start < end || all[index]!.start === start || (group[0]!.side < 0 && end === length))) {
      end = Math.max(end, all[index]!.end);
      group.push(all[index++]!);
    }
    out.push({ start, end, group });
  }
  return out;
}

/** Both sides took away the same words, or one wrote inside what the other took away. */
const clash = (group: Sided[]) => group.some((a) => a.side === 0 && group.some((b) => b.side === 1 && a.start < b.end && b.start < a.end));

/**
 * Three-way merge of a text: what each side changed since `base`, nothing refused and nothing lost. Where both rewrote
 * the same words, both lines stay whole, one below the other; a reopened room gets a warning there. The result is never
 * longer than the base plus what each side added.
 */
export function mergeTexts(base: string, ours: string, theirs: string, how: MergeCase = 'live'): string {
  const from = words(base), behind = how !== 'live';
  const all: Sided[] = [ours, theirs].flatMap((text, side) => wordChanges(base, text).map((change) => ({ ...change, side })));
  const marks = clusters(all, from.length).filter(({ start, end, group }) => {
    const text = (side: number) => apply(group.filter((change) => change.side === side), start, end);
    return clash(group) && text(0) !== text(1);
  }).map(({ start, end }): Sided => {
    while (start > 0 && from[start - 1] !== '\n') start--;
    while (end < from.length && from[end - 1] !== '\n') end++;
    return { start, end, add: [], side: -1 };
  });
  function apply(list: Change[], start: number, end: number): string {
    let out: string[] = [], at = start;
    for (const change of list) { out = out.concat(from.slice(at, change.start), change.add); at = change.end; }
    return out.concat(from.slice(at, end)).join('');
  }
  let out = '', done = 0;
  for (const { start, end, group } of clusters(marks.length ? all.concat(marks) : all, from.length)) {
    const mine = group.filter((change) => change.side === 0), file = group.filter((change) => change.side === 1);
    const a = apply(mine, start, end), b = apply(file, start, end);
    let merged: string;
    if (!file.length || a === b) merged = a;
    else if (!mine.length) merged = b;
    else if (group.some((change) => change.side < 0)) {
      // Only the lines ours wrote, never its whole stretch: a change too large to align must not double the text.
      const written = lineChanges(lines(from.slice(start, end).join('')), lines(a)).flatMap((change) => change.add).join('');
      const gap = written.endsWith('\n') ? '' : '\n';
      merged = join(written, b, behind, how === 'reopened' ? `${gap}\n${WARNING}\n\n` : gap);
    } else if (group.every((change) => change.start === start && change.end === start)) {
      // Both only added here: one after the other, on separate lines when they add whole lines.
      merged = join(a, b, behind, (!start || from[start - 1] === '\n') && !a.endsWith('\n') ? '\n' : '');
    } else merged = apply(group, start, end);
    out += from.slice(done, start).join('') + merged;
    done = end;
  }
  return out + from.slice(done).join('');
}
