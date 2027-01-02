import type { StorageAdapter } from '@strukt/workspace';
import { diagramStore } from '../state/appStore';
import { workspace } from './appWorkspace';

/**
 * Two tabs of this browser on the same workspace: what the other one saves enters this screen, over what is being typed here.
 * shortcut: only tabs opened by a post's link do this, and of two saves in the same instant the last one stays; every tab
 * without an account needs it, with the merge where the files are written.
 */
export function followOtherTab(storage: StorageAdapter): void {
  /** What this tab and the storage last agreed on: the base to merge from. */
  let agreed = workspace.files();
  workspace.store.subscribe(({ save }, before) => {
    if (save === 'saved' && before.save !== 'saved' && workspace.storage() === storage) agreed = workspace.files();
  });
  const take = async () => {
    for (const path of Object.keys(agreed)) {
      if (workspace.storage() !== storage) return;
      const { readOnly, pending } = diagramStore.getState();
      // A drag, a version being compared, a presentation: taken in once it is over.
      if (readOnly || pending) { setTimeout(next, 500); return; }
      const base = agreed[path], stored = await storage.read(path);
      if (base === undefined || stored === null || stored === base) continue;
      if (await workspace.adoptDisk(storage, path, base, stored)) agreed[path] = stored;
    }
  };
  let turn = Promise.resolve();
  const next = () => { turn = turn.then(take).catch(() => {}); };
  // `idb.ts` marks every save here, and the browser tells the other tabs.
  addEventListener('storage', ({ key }) => { if (key?.startsWith('joinlet:touched:')) next(); });
}
