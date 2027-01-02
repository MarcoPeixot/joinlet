import type { StorageAdapter } from '../storage';
import { StorageConflict } from '../storage';
import { isTrashPath } from '../trash';

const queues = new Map<string, Promise<unknown>>();
/** Shared by API, MCP, collaboration and repository analysis in this process. */
export function coordinateWrite<T>(key: string, work: () => Promise<T>): Promise<T> {
  const result = (queues.get(key) ?? Promise.resolve()).then(work, work);
  queues.set(key, result);
  void result.then(() => { if (queues.get(key) === result) queues.delete(key); }, () => { if (queues.get(key) === result) queues.delete(key); });
  return result;
}
export interface FileMutation { path: string; text: string | null; expected: string | null }
/** Validate the whole batch before touching any file. Adapters may provide a durable transaction. */
export async function writeBatch(adapter: StorageAdapter, changes: FileMutation[]): Promise<void> {
  return coordinateWrite(adapter.label, async () => {
    // A remote adapter answers every read below from one request: the whole workspace, which never holds the trash.
    const read = (changes.every((change) => isTrashPath(change.path)) ? undefined : await adapter.snapshot?.()) ?? ((path: string) => adapter.read(path));
    const found = await Promise.all(changes.map((change) => read(change.path)));
    // Removing what is already gone is done, whatever the caller last saw there.
    const needed = changes.filter((change, index) => !(change.text === null && found[index] === null));
    const stale = changes.find((change, index) => needed.includes(change) && found[index] !== change.expected);
    if (stale) throw new StorageConflict(`${stale.path} changed during synchronization.`);
    if (adapter.batch) return adapter.batch(needed);
    const applied: FileMutation[] = [];
    try {
      for (const change of needed) {
        if (change.text === null) await adapter.remove(change.path); else await adapter.write(change.path, change.text);
        applied.push(change);
      }
    } catch (error) {
      // Roll back only our own writes; never replace a concurrent external edit.
      for (const change of applied.reverse()) if (await adapter.read(change.path) === change.text) {
        if (change.expected === null) await adapter.remove(change.path); else await adapter.write(change.path, change.expected);
      }
      throw error;
    }
  });
}
