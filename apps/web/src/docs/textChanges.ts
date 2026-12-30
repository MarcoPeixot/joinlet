export interface TextChange { from: number; to: number; insert: string }

/** `old[from..to]` → `insert` edits that turn `old` into `next`, narrow enough that a cursor outside them stays put. */
export function textChanges(old: string, next: string): TextChange[] {
  // An editor holds `\n` only: a `\r` put into it is one more line.
  if (!old.includes('\r')) next = next.replace(/\r\n?/g, '\n');
  const a = old.split(/(?<=\n)/), b = next.split(/(?<=\n)/);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const rows = endA - start, columns = endB - start;
  // shortcut: one change for the whole middle when both sides are thousands of lines apart; a diff library if that shows up.
  const table = rows * columns <= 4_000_000 ? Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1)) : null;
  if (table) for (let i = rows - 1; i >= 0; i--) for (let j = columns - 1; j >= 0; j--) {
    table[i]![j] = a[start + i] === b[start + j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  }
  const out: TextChange[] = [];
  let offset = a.slice(0, start).join('').length;
  let removed = '', added = '';
  const flush = () => {
    let head = 0, tail = 0;
    while (head < removed.length && head < added.length && removed[head] === added[head]) head++;
    while (tail < removed.length - head && tail < added.length - head && removed[removed.length - 1 - tail] === added[added.length - 1 - tail]) tail++;
    // Never between the two halves of one character (an emoji).
    if (head && /[\uD800-\uDBFF]/.test(removed[head - 1]!)) head--;
    if (tail && /[\uDC00-\uDFFF]/.test(removed[removed.length - tail]!)) tail--;
    if (removed.length > head + tail || added.length > head + tail) out.push({ from: offset + head, to: offset + removed.length - tail, insert: added.slice(head, added.length - tail) });
    offset += removed.length;
    removed = added = '';
  };
  for (let i = 0, j = 0; i < rows || j < columns;) {
    if (table && i < rows && j < columns && a[start + i] === b[start + j]) { flush(); offset += a[start + i]!.length; i++; j++; }
    else if (i < rows && (j === columns || !table || table[i + 1]![j]! >= table[i]![j + 1]!)) removed += a[start + i++]!;
    else added += b[start + j++]!;
  }
  flush();
  return out;
}
