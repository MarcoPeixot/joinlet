/** Line-based three-way merge: both sides' changes when they do not touch, `null` when they do. */
export interface Hunk { start: number; end: number; lines: string[] }

/** The changed ranges of `base` that turn it into `next` (longest common subsequence of lines). */
export function lineHunks(base: string[], next: string[]): Hunk[] {
  let head = 0;
  while (head < base.length && head < next.length && base[head] === next[head]) head++;
  let tail = 0;
  while (tail < base.length - head && tail < next.length - head && base[base.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  const a = base.slice(head, base.length - tail), b = next.slice(head, next.length - tail);
  if (!a.length && !b.length) return [];
  // shortcut: the table is quadratic; past 4M cells the whole middle is one change, so more merges are refused.
  if (!a.length || !b.length || a.length * b.length > 4_000_000) return [{ start: head, end: head + a.length, lines: b }];
  const width = b.length + 1, table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
  const out: Hunk[] = [];
  let open: Hunk | null = null, i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { open = null; i++; j++; continue; }
    if (!open) out.push(open = { start: head + i, end: head + i, lines: [] });
    if (j >= b.length || (i < a.length && table[(i + 1) * width + j]! >= table[i * width + j + 1]!)) open.end = head + ++i;
    else open.lines.push(b[j++]!);
  }
  return out;
}

export function mergeText(base: string, mine: string, theirs: string): string | null {
  if (mine === base || mine === theirs) return theirs;
  if (theirs === base) return mine;
  const lines = base.split('\n');
  const a = lineHunks(lines, mine.split('\n')), b = lineHunks(lines, theirs.split('\n'));
  const same = (x: Hunk, y: Hunk) => x.start === y.start && x.end === y.end && x.lines.join('\n') === y.lines.join('\n');
  // Ranges that overlap, or two insertions at one point, have no safe order.
  const touch = (x: Hunk, y: Hunk) => (x.start < y.end && y.start < x.end) || x.start === y.start;
  if (a.some((x) => b.some((y) => !same(x, y) && touch(x, y)))) return null;
  // Both moved the same lines to different places: applying both would write them twice.
  const moved = (hunks: Hunk[]) => {
    const removed = new Set(hunks.flatMap((hunk) => lines.slice(hunk.start, hunk.end)).filter((line) => line.trim()));
    return hunks.flatMap((hunk) => hunk.lines.filter((line) => removed.has(line)).map((line) => [line, hunk] as const));
  };
  const theirsMoved = moved(b);
  if (moved(a).some(([line, x]) => theirsMoved.some(([other, y]) => line === other && !same(x, y)))) return null;
  const all = [...a, ...b.filter((y) => !a.some((x) => same(x, y)))].sort((x, y) => y.start - x.start || y.end - x.end);
  for (const hunk of all) lines.splice(hunk.start, hunk.end - hunk.start, ...hunk.lines);
  return lines.join('\n');
}
