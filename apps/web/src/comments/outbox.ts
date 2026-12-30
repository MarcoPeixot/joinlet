import type { CommentOp, StorageAdapter } from '@strukt/workspace';
import { navigationIdentity } from '../workspace/navigation';
import type { Outbox } from './store';

/**
 * `Outbox` in localStorage, written synchronously, one entry per workspace, person and item: what someone wrote is
 * only ever shown or sent as that person. Blocked storage keeps nothing.
 */
export function createOutbox(adapter: () => StorageAdapter | null, storage: () => Storage | null, person: () => string | undefined = () => undefined): Outbox {
  const list = (slot: string): CommentOp[] => {
    try {
      const value: unknown = JSON.parse(storage()?.getItem(slot) || '[]');
      return Array.isArray(value) ? value.filter((op): op is CommentOp => !!op && typeof (op as CommentOp).op === 'string') : [];
    } catch { return []; }
  };
  const change = (slot: string, next: (kept: CommentOp[]) => CommentOp[]) => {
    try {
      const ops = next(list(slot));
      if (ops.length) storage()?.setItem(slot, JSON.stringify(ops));
      else storage()?.removeItem(slot);
    } catch { /* storage full or blocked: the write itself still goes on */ }
  };
  const without = (from: readonly CommentOp[], ops: readonly CommentOp[]) => {
    const gone = new Set(ops.map((op) => JSON.stringify(op)));
    return from.filter((op) => !gone.has(JSON.stringify(op)));
  };
  return {
    slot(target) {
      const current = adapter();
      const identity = current && navigationIdentity(current);
      return identity ? `joinlet:comment-ops:${JSON.stringify([identity, person() ?? '', target.kind, target.slug])}` : null;
    },
    list,
    // Kept in the order first sent: a conversation goes before the replies to it.
    add: (slot, ops) => change(slot, (kept) => [...kept, ...without(ops, kept)]),
    remove: (slot, ops) => change(slot, (kept) => without(kept, ops)),
  };
}
