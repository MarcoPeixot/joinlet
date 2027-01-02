import { identifyNavigation } from './navigation';
import { fromServer, uiText } from '../i18n';
import { StorageConflict, isTrashPath } from '@strukt/workspace';
import type { StorageAdapter } from '@strukt/workspace';
import { isWatchedPath } from './external';
import { Reference } from './reference';
import { keptVersions, readStash, retellKept, STASH, writeStash } from './folder';

type Change = { path: string; text: string | null; expected: string | null };

export function createRepositoryAdapter(root: string): StorageAdapter {
  const endpoint = `/api/workspace?dir=${encodeURIComponent(root)}`;
  const baseline = new Reference();
  /** What this app last sent, which a merge makes differ from what it holds. */
  const wrote = new Map<string, string | null>();
  const sending = (changes: { path: string; text?: unknown }[]) => { for (const { path, text } of changes) wrote.set(path, typeof text === 'string' ? text : null); };
  async function response(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
    const result = await fetch(url, init);
    const data = await result.json() as Record<string, unknown>;
    if (!result.ok) {
      const message = typeof data.error === 'string' ? await fromServer(data.error) : uiText("Falha ao acessar o repositório.");
      throw result.status === 409 ? new StorageConflict(message) : new Error(message);
    }
    return data;
  }
  const update = (body: { path: string } & Record<string, unknown>) => { sending([body]); return response('/api/workspace', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir: root, ...body }),
  }); };
  const read = async (path: string) => (await response(`${endpoint}&path=${encodeURIComponent(path)}`)).text as string | null;
  const post = (changes: Change[]) => { sending(changes); return response('/api/workspace/batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir: root, changes }) }); };
  const put = async (path: string, text: string) => void await update({ path, text });
  const { keepCopy, settle, tell, retell } = keptVersions({
    stored: read,
    put,
    async drop(path) { await update({ path, remove: true }); },
    async names(dir) {
      const files = (await response(`${endpoint}&copies=1`)).files as string[];
      return files.filter((file) => file.startsWith(`${dir}/`)).map((file) => file.slice(dir.length + 1));
    },
  }, `repository:${root}`, baseline, () => adapter);
  /**
   * Another window or program wrote these files since they were read: keep both changes and write again; where they
   * clash, what is on screen is written and the disk's version is kept aside, for the person to choose. Comments and
   * versions have their own rules and are never merged here.
   */
  async function merge(changes: Change[], refused: unknown, send: (merged: Change[]) => Promise<unknown>, attempt = 1): Promise<void> {
    if (!(refused instanceof StorageConflict) || !changes.every((change) => isWatchedPath(change.path))) throw refused;
    const disks = new Map<string, string | null>();
    const settled = await Promise.all(changes.map(async (change) => {
      const { path, text, expected } = change;
      const disk = await read(path);
      disks.set(path, disk);
      if (disk === expected) return { change, next: text, copy: null, met: false };
      // Restored or thrown away by someone else: nothing of this batch is merged over that.
      if (isTrashPath(path)) throw refused;
      const result = text === null ? { next: null, copy: disk === null ? null : await keepCopy(path, disk) } : await settle(path, text, expected, disk);
      return { change, ...result, met: true };
    }));
    if (!settled.some((file) => file.met)) throw refused;
    // A document that is gone from the disk and its list is not written back.
    const written = settled.filter(({ change, next }) => change.text === null || next !== null);
    try {
      if (written.length) await send(written.map(({ change, next, met }) => (met ? { path: change.path, text: next, expected: disks.get(change.path)! } : change)));
    } catch (error) {
      // Written again from outside between the read and this send: meet it once more, a few times.
      if (attempt === 3) throw error;
      return merge(changes, error, send, attempt + 1);
    }
    const joined: string[] = [];
    for (const { change, next, copy, met } of settled) {
      if (copy) tell(change.path, next === null ? '' : change.text!, next ?? '', copy);
      else if (met && next !== change.text) joined.push(change.path);
    }
    if (joined.length) void import('./repositoryEvents').then((m) => m.showMerged(joined));
  }
  /** What a page left unwritten, as in the browser folder: written on the next open, or shown when it clashes. */
  // One key per window: two tabs closed on the same file must not overwrite each other. The bare one is from older pages.
  const shared = `${STASH}repository:${root}`, mine = `${shared}\n${crypto.randomUUID()}`;
  const forget = (path: string, key = mine) => {
    const entries = readStash(key);
    if (Object.hasOwn(entries, path)) { delete entries[path]; writeStash(key, entries); }
  };
  const stashKeys = () => {
    try {
      return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((key) => key === shared || key.startsWith(`${shared}\n`));
    } catch { return []; }
  };
  let replayed = false;
  async function replay() {
    for (const key of stashKeys()) for (const [path, { base, text }] of Object.entries(readStash(key))) {
      try {
        if (await read(path) !== text) {
          baseline.set(path, base);
          if (text === null) await adapter.remove(path);
          else await adapter.write(path, text);
        }
        forget(path, key);
      } catch {
        // Left for the next open.
      }
    }
  }
  const adapter: StorageAdapter = {
    kind: 'folder',
    label: `${root}/.arch`,
    async read(path) {
      const text = await read(path);
      baseline.set(path, text);
      wrote.delete(path);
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
      forget(path);
    },
    async remove(path) {
      const expected = baseline.get(path) ?? null;
      try {
        await update({ path, remove: true, ...(!path.startsWith('context/') ? { expected } : {}) });
      } catch (error) {
        await merge([{ path, text: null, expected }], error, ([file]) => update({ path, remove: true, expected: file!.expected }));
      }
      baseline.set(path, null);
      forget(path);
    },
    async batch(changes) {
      const mutations = changes.filter(change => !change.path.startsWith('context/')).map(change => ({ ...change, expected: baseline.get(change.path) ?? change.expected }));
      try { await post(mutations); } catch (error) { await merge(mutations, error, post); }
      for (const change of mutations) { baseline.set(change.path, change.text); forget(change.path); }
    },
    async keepAside(path, text) {
      tell(path, '', text, await keepCopy(path, text));
    },
    stash(files) {
      writeStash(mine, Object.fromEntries(files.filter(([path]) => !path.startsWith('context/')).map(([path, text]) => [path, { base: baseline.get(path) ?? null, text }])));
    },
    async snapshot() {
      // Once: a reload of the open workspace has the screen to compare with.
      if (!replayed) { replayed = true; await replay(); await retell(); }
      return adapter.read;
    },
    async reread() {
      await adapter.snapshot!();
      return baseline.draft(async () => read, (path, text) => { baseline.set(path, text); wrote.delete(path); });
    },
    async list() { return (await response(endpoint)).files as string[]; },
    async trashFiles() { return (await response(`${endpoint}&trash=1`)).files as string[]; },
    async stamps() { return (await response(endpoint)).stamps as Record<string, number>; },
    async outside(paths) {
      const texts = await Promise.all(paths.map(read));
      return paths.filter((path, i) => texts[i] !== baseline.get(path) && texts[i] !== wrote.get(path));
    },
  };
  retellKept.set(adapter, retell);
  return identifyNavigation(adapter, `repository:${root}`);
}
