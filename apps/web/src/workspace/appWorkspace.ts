import { uiText } from '../i18n';
import { useStore } from 'zustand';
import { aiStore } from '../ai/session';
import { flushCodeEdits, hasPendingCodeEdits, hasUnappliedCodeEdits } from '../code/registry';
import { diagramStore } from '../state/appStore';
import { showToast } from '../ui/uiStore';
import { isCollaborativeSource } from './collaborativeSource';
import { createExternalWatcher } from './external';
import { createStore } from 'zustand/vanilla';
import { MANIFEST_PATH } from '@strukt/workspace';
import type { StorageAdapter } from '@strukt/workspace';
import { mergeManifestTexts } from './manifestMerge';
import { folderNotices, retellKept } from './folder';
import { joining } from './idb';
import { createWorkspace } from './workspace';
import { navigationPersistence } from './navigation';
import type { WorkspaceState } from './workspace';
import { errorText } from '../i18n/errors';

export const workspace = createWorkspace(diagramStore, { navigation: navigationPersistence });
joining.list = mergeManifestTexts;
// A tab left open across a publish can load nothing more: of the other files, the last save stays.
joining.load = () => import('./join').then((m) => m.join, () => null);
const liveSource = () => isCollaborativeSource(workspace.store.getState().source?.label);

// Typing in the Código panel belongs to the diagram it was typed in: commit it before anything switches.
workspace.onBeforeSwitch(async () => {
  await flushCodeEdits();
  if (hasUnappliedCodeEdits()) throw new Error(uiText("Corrija o JSON no painel Código antes de trocar de projeto ou diagrama."));
});
// An AI draft (M3) locks the diagram store; it cannot follow the user into another diagram. A request
// still in flight is cancelled too (its fetch would keep billing for an answer that gets dropped).
workspace.onBeforeSwitch((reload) => {
  const ai = aiStore.getState();
  if (reload && (ai.draft || ai.status === 'loading')) ai.discard();
});

export function useWorkspace<T>(selector: (state: WorkspaceState) => T): T {
  return useStore(workspace.store, selector);
}

/**
 * Watches the open folder for writes made outside the app (an agent, a checkout): the banner offers to
 * reload. The baseline is refreshed after every save (our own writes never look external), after a
 * reload and whenever the workspace changes.
 */
const busy = () => workspace.hasUnsaved() || hasPendingCodeEdits() || !!diagramStore.getState().readOnly || aiStore.getState().status === 'loading';
/** Onto the screen by itself; the banner while something of the person's is still in the way. */
const takeIn = (files: string[]) => {
  if (busy()) workspace.setExternal(files);
  else void workspace.reload().catch(() => workspace.setExternal(files));
};

export const externalWatcher = createExternalWatcher({
  adapter: () => workspace.storage(),
  onChanges: (files) => {
    if (liveSource()) return;
    // A second report adds to a banner still up, so taking in one file never dismisses another's.
    const all = [...new Set([...(workspace.store.getState().external?.files ?? []), ...files])];
    takeIn(all);
  },
});

workspace.store.subscribe((state, prev) => {
  if (state.source !== prev.source) void externalWatcher.resync();
  if (state.save === 'saved' && prev.save !== 'saved') {
    // A banner that was only waiting for this save.
    if (state.external && !liveSource() && !busy()) takeIn(state.external.files);
    void externalWatcher.check();
  }
  if (state.external === null && prev.external !== null) void externalWatcher.check();
});
externalWatcher.start();

/** Versions kept aside because disk and screen changed the same place: listed until the person closes them. */
export interface KeptCopy { adapter: StorageAdapter; path: string; copy: string; listed(): Promise<boolean>; dismiss(): void }
export const keptCopies = createStore<{ list: KeptCopy[] }>(() => ({ list: [] }));
export const closeCopy = (copy: string) => keptCopies.setState(({ list }) => {
  list.find((c) => c.copy === copy)?.dismiss();
  return { list: list.filter((c) => c.copy !== copy) };
});

/** Puts the kept version on screen and keeps the one leaving it in its place, so this can be undone too. */
export async function useKeptVersion({ adapter, path, copy, listed }: KeptCopy): Promise<void> {
  await workspace.flush();
  const other = await adapter.read(copy), current = workspace.files()[path];
  if (other === null || current === undefined || !await listed() || workspace.storage() !== adapter) throw new Error(uiText("O arquivo mudou depois da escolha, então ela não foi desfeita."));
  // The list is joined, not swapped: with no base nothing counts as removed, so what was created since the clash stays.
  const next = path === MANIFEST_PATH ? mergeManifestTexts(null, other, current) : other;
  await adapter.write(copy, current);
  await adapter.write(path, next);
  await workspace.adoptDisk(adapter, path, current, next);
}

// Answered or kept in another tab of this folder: the list here follows.
globalThis.addEventListener?.('storage', (event) => {
  const adapter = workspace.storage();
  // Work kept in this browser, and another tab saved it (`idb.ts`).
  if (adapter?.kind === 'indexeddb' && event.key?.startsWith('joinlet:touched:')) void externalWatcher.check();
  if (!adapter || !event.key?.startsWith('joinlet:kept:')) return;
  keptCopies.setState(({ list }) => ({ list: list.filter((c) => c.adapter !== adapter) }));
  void retellKept.get(adapter)?.();
});

folderNotices.merged = ({ adapter, path, sent, disk, copy, adopted, dismiss, listed }) => {
  if (copy) keptCopies.setState(({ list }) => ({ list: [...list.filter((c) => c.path !== path), { adapter, path, copy, dismiss, listed }] }));
  else showToast(uiText("O disco também tinha mudado: as duas mudanças foram juntadas."));
  if (!sent) return;
  // Into the screen as it is now, without reloading: nothing typed is dropped and the cursor stays.
  void flushCodeEdits().then(() => workspace.adoptDisk(adapter, path, sent, disk)).then(async (shown) => {
    if (!shown) return;
    adopted();
    // Written again since the merge: that banner stays.
    if (!(await adapter.outside?.([path]))?.length && workspace.store.getState().external?.files.every((file) => file === path)) workspace.dismissExternal();
  }).catch(() => workspace.setExternal([path]));
};
folderNotices.stashFailed = () => showToast(uiText("Não foi possível guardar neste navegador o que ainda não foi gravado (armazenamento cheio ou bloqueado). Espere aparecer “Salvo” antes de fechar ou recarregar."));

/** "Recarregar do disco" (banner and ⌘K): drops pending writes after confirming, then re-reads. */
export async function reloadWorkspace(): Promise<void> {
  if (liveSource()) {
    showToast(uiText("A colaboração está ativa. As mudanças do documento e diagrama chegam automaticamente."));
    return;
  }
  if (workspace.hasUnsaved() && !globalThis.confirm?.(uiText("Há mudanças ainda não salvas; recarregar descarta essas mudanças. Continuar?"))) return;
  try {
    const warnings = await workspace.reload();
    showToast(warnings.length ? uiText("Workspace recarregado com avisos: {0}", [warnings[0]]) : uiText("Workspace recarregado do disco."));
  } catch (err) {
    showToast(errorText(err));
  }
}
