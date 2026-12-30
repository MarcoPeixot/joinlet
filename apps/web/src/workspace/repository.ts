import { identifyNavigation } from './navigation';
import { uiText } from '../i18n';
import { StorageConflict } from '@strukt/workspace';
import type { StorageAdapter } from '@strukt/workspace';
import { isWatchedPath } from './external';

type Change = { path: string; text: string | null; expected: string | null };

export function createRepositoryAdapter(root: string): StorageAdapter {
  const endpoint = `/api/workspace?dir=${encodeURIComponent(root)}`;
  const baseline = new Map<string, string | null>();
  async function response(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
    const result = await fetch(url, init);
    const data = await result.json() as Record<string, unknown>;
    if (!result.ok) {
      const message = typeof data.error === 'string' ? data.error : uiText("Falha ao acessar o repositório.");
      throw result.status === 409 ? new StorageConflict(message) : new Error(message);
    }
    return data;
  }
  const update = (body: Record<string, unknown>) => response('/api/workspace', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir: root, ...body }),
  });
  const read = async (path: string) => (await response(`${endpoint}&path=${encodeURIComponent(path)}`)).text as string | null;
  const post = (changes: Change[]) => response('/api/workspace/batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir: root, changes }) });
  /**
   * Another window or program wrote these files since they were read: keep both changes and write again, or keep
   * refusing when they clash. Comments and versions have their own rules and are never merged here.
   */
  async function merge(changes: Change[], refused: unknown, send: (merged: Change[]) => Promise<unknown>): Promise<void> {
    if (!(refused instanceof StorageConflict) || !changes.every((change) => isWatchedPath(change.path))) throw refused;
    const { join } = await import('./join');
    const touched: string[] = [];
    const merged = await Promise.all(changes.map(async (change) => {
      const disk = await read(change.path);
      if (disk === change.expected) return change;
      const file = change.text === null || disk === null ? { text: null, conflict: true } : join(change.path, change.expected, change.text, disk, 'cloud');
      if (file.conflict) throw refused;
      touched.push(change.path);
      return { path: change.path, text: file.text, expected: disk };
    }));
    if (!touched.length) throw refused;
    await send(merged);
    void import('./repositoryEvents').then((m) => m.showMerged(touched));
  }
  return identifyNavigation({
    kind: 'folder',
    label: `${root}/.arch`,
    async read(path) {
      const text = await read(path);
      baseline.set(path, text);
      return text;
    },
    async write(path, text) {
      const expected = baseline.get(path) ?? null;
      try {
        await update({ path, text, ...(!path.startsWith('context/') ? { expected } : {}) });
      } catch (error) {
        await merge([{ path, text, expected }], error, ([file]) => update({ path, text: file!.text, expected: file!.expected }));
      }
      // What the editor holds, not what a merge left on disk: its next save merges again instead of undoing the other one.
      baseline.set(path, text);
    },
    async remove(path) {
      await update({ path, remove: true, ...(!path.startsWith('context/') ? { expected: baseline.get(path) ?? null } : {}) });
      baseline.set(path, null);
    },
    async batch(changes) {
      const mutations = changes.filter(change => !change.path.startsWith('context/')).map(change => ({ ...change, expected: baseline.get(change.path) ?? change.expected }));
      try { await post(mutations); } catch (error) { await merge(mutations, error, post); }
      for (const change of mutations) baseline.set(change.path, change.text);
    },
    checkpoint() {
      const kept = new Map(baseline);
      return () => {
        baseline.clear();
        for (const [path, text] of kept) baseline.set(path, text);
      };
    },
    async list() { return (await response(endpoint)).files as string[]; },
    async stamps() { return (await response(endpoint)).stamps as Record<string, number>; },
  }, `repository:${root}`);
}
