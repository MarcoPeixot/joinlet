import { textChanges } from './textChanges';
import type { TextChange } from './textChanges';

export interface DeltaOp { retain?: number; delete?: number; insert?: unknown }

/** `changes` in order and apart, so one pass builds the text. */
function apply(text: string, changes: TextChange[]): string {
  let out = '', at = 0;
  for (const c of changes) { out += text.slice(at, c.from) + c.insert; at = c.to; }
  return out + text.slice(at);
}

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
