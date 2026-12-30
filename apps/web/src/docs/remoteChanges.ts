import { textChanges } from './textChanges';
import type { TextChange } from './textChanges';

export interface DeltaOp { retain?: number; delete?: number; insert?: unknown }

const apply = (text: string, changes: TextChange[]) => changes.reduceRight((out, c) => out.slice(0, c.from) + c.insert + out.slice(c.to), text);

/**
 * What another writer changed, as separate editor changes, so that the cursor, the selection and undo keep their place.
 * Each stretch of the shared text's delta is narrowed again: a writer may replace everything between two edits at once.
 */
export function remoteChanges(old: string, next: string, delta: DeltaOp[]): TextChange[] {
  const out: TextChange[] = [];
  let from = 0, at = 0, insert = '';
  const flush = () => {
    for (const c of textChanges(old.slice(from, at), insert)) out.push({ from: from + c.from, to: from + c.to, insert: c.insert });
    insert = '';
  };
  for (const op of delta) {
    if (op.retain !== undefined) { flush(); from = at += op.retain; }
    else if (op.delete !== undefined) at += op.delete;
    else insert += op.insert as string;
  }
  flush();
  // A file with \r\n: the editor holds \n, so the shared positions are not the editor's.
  return out.every((c) => c.to <= old.length) && apply(old, out) === next ? out : textChanges(old, next);
}
