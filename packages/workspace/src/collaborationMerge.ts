/** Past this many differences the changed region is not aligned (see `changes`). */
const MAX_EDITS = 3_000;
/** And past this much comparing in one call, all regions together, so do the ones still to come. */
const MAX_WORK = 30_000_000;
interface Budget { left: number }

/** The range `[start, end)` of the base replaced by `add`. */
interface Change { start: number; end: number; add: string[] }

/**
 * A flag or a joined emoji is one word, as is a letter with the accent written after it, and what punctuation holds
 * together with no space (10.50, a date, an address): never half of one, or both sides' halves make a third value.
 */
const words = (text: string): string[] => text.match(/\p{RI}{2}|\p{Extended_Pictographic}[\p{M}\p{Emoji_Modifier}]*(?:\u200D\p{Extended_Pictographic}[\p{M}\p{Emoji_Modifier}]*)*|[\p{L}\p{M}\p{N}_]+(?:[.,:/@+?=&#%~'’-]+[\p{L}\p{M}\p{N}_]+)*|\n|[^\S\n]+|./gu) ?? [];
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
 * Myers' diff, as the changes that turn `a` into `b`. Past `MAX_EDITS`, or out of budget, the whole region counts as one change, unless
 * `paired` (lines) and both have as many: then they are compared one to one, which covers a reindent or a replace-all.
 */
function changes(a: string[], b: string[], budget: Budget, paired = false): Change[] {
  let head = 0, endA = a.length, endB = b.length;
  while (head < endA && head < endB && a[head] === b[head]) head++;
  while (endA > head && endB > head && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const n = endA - head, m = endB - head;
  if (!n && !m) return [];
  const whole = [{ start: head, end: endA, add: b.slice(head, endB) }];
  const trace: Int32Array[] = [];
  // reach[d + 1 + k]: how far into `a` the furthest path with `d` differences gets on diagonal k.
  let reach = new Int32Array(3), steps = -1;
  for (let d = 0; steps < 0 && d <= Math.min(n + m, MAX_EDITS) && budget.left > 0; d++) {
    budget.left -= d;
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
const lineChanges = (from: string[], to: string[], budget: Budget) => changes(from, to, budget, true).flatMap((change) => change.end - change.start !== change.add.length
  ? [change]
  : change.add.map((line, i) => ({ start: change.start + i, end: change.start + i + 1, add: [line] })));

/** Lines and `;`-ended statements: what counts as already there when the base may be old. */
const pieces = (text: string): string[] => text.match(/[^\n;]*[\n;]|[^\n;]+$/g) ?? [];

/** Whole words, not letters: `b` is not inside `banana`. */
const inside = (whole: string, part: string) => `\0${words(whole).join('\0')}\0`.includes(`\0${words(part).join('\0')}\0`);

/**
 * Two texts for the same place: both stay, ours first, once if they are equal. `behind` (the base may be older than what
 * was written), a whole piece of theirs that ours has does not come a second time.
 */
function join(ours: string, theirs: string, behind: boolean, between: string): string {
  if (ours === theirs || !theirs) return ours;
  if (!ours) return theirs;
  let extra = theirs;
  if (behind) {
    if (inside(theirs, ours)) return theirs;
    const have = new Set(pieces(ours));
    extra = inside(ours, theirs) ? '' : pieces(theirs).filter((piece) => !piece.trim() || !have.has(piece)).join('');
    if (!extra.trim()) return ours;
  }
  return ours + between + extra;
}

/** Lines first, then words inside each changed stretch of lines: small changes are found however large the text is. */
function wordChanges(from: string, to: string, budget: Budget): Change[] {
  const a = lines(from);
  let at = 0, line = 0;
  return lineChanges(a, lines(to), budget).flatMap((change) => {
    for (; line < change.start; line++) at += words(a[line]!).length;
    return changes(words(a.slice(change.start, change.end).join('')), words(change.add.join('')), budget).map(({ start, end, add }) => ({ start: at + start, end: at + end, add }));
  });
}

/** The splices that turn `from` into `to`, last first, so that each position is still valid when it is applied. */
export function textSplices(from: string, to: string): { at: number; remove: number; insert: string }[] {
  const offsets = [0];
  for (const word of words(from)) offsets.push(offsets[offsets.length - 1]! + word.length);
  return wordChanges(from, to, { left: MAX_WORK }).map((change) => ({ at: offsets[change.start]!, remove: offsets[change.end]! - offsets[change.start]!, insert: change.add.join('') })).reverse();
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
function clash(group: Sided[]): boolean {
  const [mine, file] = [0, 1].map((side) => group.filter((change) => change.side === side));
  // Each side's changes are in order and apart, so one pass over both finds any overlap.
  for (let i = 0, j = 0; i < mine!.length && j < file!.length;) {
    const a = mine![i]!, b = file![j]!;
    if (a.start < b.end && b.start < a.end) return true;
    if (a.end <= b.start) i++;
    else j++;
  }
  return false;
}

/**
 * Three-way merge of a text: what each side changed since `base`, nothing refused, nothing lost and nothing added to it.
 * Where both rewrote the same words, both lines stay whole, one below the other; of the side that changed less, only the
 * lines it wrote, so a change too large to align does not double the text.
 */
export function mergeTexts(base: string, ours: string, theirs: string, behind = false, clashed?: () => void): string {
  const from = words(base), budget = { left: MAX_WORK };
  const all: Sided[] = [ours, theirs].flatMap((text, side) => wordChanges(base, text, budget).map((change) => ({ ...change, side })));
  function apply(list: Change[], start: number, end: number): string {
    const out: string[] = [];
    let at = start;
    for (const change of list) {
      for (; at < change.start; at++) out.push(from[at]!);
      for (const word of change.add) out.push(word);
      // Never back: what one side inserts where the other removes may come after the removal.
      at = Math.max(at, change.end);
    }
    for (; at < end; at++) out.push(from[at]!);
    return out.join('');
  }
  const marks: Sided[] = [];
  for (const { start, end, group } of clusters(all, from.length)) {
    if (!clash(group) || apply(group.filter((c) => c.side === 0), start, end) === apply(group.filter((c) => c.side === 1), start, end)) continue;
    clashed?.();
    let first = start, last = end;
    // Inside the previous mark already: walking a very long line again for each place in it takes too long.
    if (marks.length && last <= marks[marks.length - 1]!.end) continue;
    while (first > 0 && from[first - 1] !== '\n') first--;
    while (last < from.length && from[last - 1] !== '\n') last++;
    marks.push({ start: first, end: last, add: [], side: -1 });
  }
  let out = '', done = 0;
  for (const { start, end, group } of clusters(marks.length ? all.concat(marks) : all, from.length)) {
    const mine = group.filter((change) => change.side === 0), file = group.filter((change) => change.side === 1);
    const a = apply(mine, start, end), b = apply(file, start, end);
    let merged: string;
    if (!file.length || a === b) merged = a;
    else if (!mine.length) merged = b;
    else if (group.some((change) => change.side < 0)) {
      const stretch = lines(from.slice(start, end).join(''));
      // What each side wrote, and how much of the stretch it touched: removing counts, or a deletion would come back.
      const side = (text: string) => {
        const changed = lineChanges(stretch, lines(text), budget);
        const written = changed.flatMap((change) => change.add).join('');
        return { written, touched: written.length + changed.reduce((sum, change) => sum + stretch.slice(change.start, change.end).join('').length, 0) };
      };
      const oursDid = side(a), theirsDid = side(b);
      // The side that changed more stays whole; ours comes first either way.
      const [first, second] = oursDid.touched <= theirsDid.touched ? [oursDid.written, b] : [a, theirsDid.written];
      merged = join(first, second, behind, first.endsWith('\n') ? '' : '\n');
    } else if (group.every((change) => change.start === start && change.end === start)) {
      // Both only added here. Whole lines (the place is an empty line or the end of one) stay apart, ours first. Inside
      // a line, live, theirs goes first: right after ours is where the person's cursor is, and it would split a word.
      const ownLine = (!start || from[start - 1] === '\n') && (start === from.length || from[start] === '\n');
      if (ownLine) merged = join(a, b, behind, a.endsWith('\n') ? '' : '\n');
      else merged = a.endsWith('\n') || (behind && !b.endsWith('\n')) ? join(a, b, behind, '') : join(b, a, behind, '');
    } else {
      // At one place, what is only inserted goes before what replaces or removes, whole lines first, whichever side it is.
      const rank = (change: Change) => change.end > change.start ? 2 : change.add[change.add.length - 1] === '\n' ? 0 : 1;
      merged = apply([...group].sort((x, y) => x.start - y.start || rank(x) - rank(y) || x.side - y.side), start, end);
    }
    out += from.slice(done, start).join('') + merged;
    done = end;
  }
  return out + from.slice(done).join('');
}
