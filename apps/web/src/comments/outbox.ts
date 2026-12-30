import type { CommentOp, StorageAdapter } from '@strukt/workspace';
import { navigationIdentity } from '../workspace/navigation';
import type { CommentTarget, Outbox } from './store';

/** `Outbox` in localStorage, written synchronously, one entry per workspace and item. Blocked storage keeps nothing. */
export function createOutbox(adapter: () => StorageAdapter | null, storage: () => Storage | null): Outbox {
  const key = (target: CommentTarget) => {
    const current = adapter();
    const identity = current && navigationIdentity(current);
    return identity ? `joinlet:comment-ops:${JSON.stringify([identity, target.kind, target.slug])}` : null;
  };
  const list = (target: CommentTarget): CommentOp[] => {
    try {
      const id = key(target);
      const value: unknown = JSON.parse((id && storage()?.getItem(id)) || '[]');
      return Array.isArray(value) ? value.filter((op): op is CommentOp => !!op && typeof (op as CommentOp).op === 'string') : [];
    } catch { return []; }
  };
  const change = (target: CommentTarget, next: (kept: CommentOp[]) => CommentOp[]) => {
    try {
      const id = key(target);
      if (!id) return;
      const ops = next(list(target));
      if (ops.length) storage()?.setItem(id, JSON.stringify(ops));
      else storage()?.removeItem(id);
    } catch { /* storage full or blocked: the write itself still goes on */ }
  };
  const without = (kept: CommentOp[], ops: readonly CommentOp[]) => {
    const gone = new Set(ops.map((op) => JSON.stringify(op)));
    return kept.filter((op) => !gone.has(JSON.stringify(op)));
  };
  return {
    list,
    add: (target, ops) => change(target, (kept) => [...without(kept, ops), ...ops]),
    remove: (target, ops) => change(target, (kept) => without(kept, ops)),
  };
}
