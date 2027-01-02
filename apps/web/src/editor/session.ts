import { useStore } from 'zustand';
import { errorText } from '../i18n/errors';
import { createStore } from 'zustand/vanilla';
import { ITEM_HASH, openHash } from '../workspace/actions';
import { workspace } from '../workspace/appWorkspace';
import { navigationIdentity, navigationPersistence } from '../workspace/navigation';
import type { WorkspaceState } from '../workspace/workspace';
import { diagramStore } from '../state/appStore';
import type { DiagramState } from '../state/diagramStore';
import { showToast } from '../ui/uiStore';
import { activeTab, closeTabs, group, groups, initialLayout, itemKey, keepTab, mapGroup, mergeGroups, moveTab, openTab, restoreLayout, setRatio, splitGroup } from './layout';
import type { EditorItem, EditorLayout, EditorSplit } from './layout';

export const editorStore = createStore<EditorLayout>(() => initialLayout());
export const useEditors = <T,>(select: (layout: EditorLayout) => T) => useStore(editorStore, select);
const currentItem = (s: WorkspaceState): EditorItem => s.view.kind === 'diagram' && s.diagram ? { kind: 'diagram', slug: s.diagram } : s.view.kind === 'diagram' ? { kind: 'board' } : s.view;
const exists = (item: EditorItem) => {
  const data = workspace.store.getState().data;
  return item.kind === 'board' || !!data?.manifest[item.kind === 'diagram' ? 'diagrams' : item.kind === 'doc' ? 'docs' : 'sketches'].some(e => e.slug === item.slug);
};
const storageKey = () => {
  const adapter = workspace.storage(), identity = adapter && navigationIdentity(adapter);
  return identity ? `joinlet:editors:v1:${identity}` : null;
};
let busy = false, queue = Promise.resolve();
type History = Pick<DiagramState, 'model' | 'layout' | 'past' | 'future' | 'selection'>;
const histories = new Map<string, History>();
const rememberHistory = () => {
  const slug = workspace.store.getState().diagram, state = diagramStore.getState();
  if (slug && !state.pending) histories.set(slug, { model:state.model, layout:state.layout, past:state.past, future:state.future, selection:state.selection });
};
const restoreHistory = () => {
  const slug = workspace.store.getState().diagram, state = diagramStore.getState(), saved = slug && histories.get(slug);
  if (saved && !state.readOnly && state.model === saved.model && state.layout.nodes === saved.layout.nodes) diagramStore.setState({ past:saved.past, future:saved.future, selection:saved.selection });
};
const stored = (): EditorLayout | null => {
  try { const key = storageKey(), text = key && localStorage.getItem(key); return text ? restoreLayout(JSON.parse(text), exists) : null; } catch { return null; /* Invalid or unavailable storage. */ }
};
const persist = () => { try { const key = storageKey(); if (key) localStorage.setItem(key, JSON.stringify(editorStore.getState())); } catch { /* Personal layout must not block editing. */ } };
async function navigate(tab: EditorItem | undefined) {
  if (!tab) { await workspace.prepareSwitch(); await workspace.show({kind:'board'}); return; }
  if (tab.kind === 'diagram') await workspace.openDiagram(tab.slug);
  else await workspace.show(tab);
}
/** Serialize focus changes; an invalid JSON draft or AI proposal must leave the previous group active. */
function command(change: (layout: EditorLayout) => EditorLayout): Promise<void> {
  const owner = workspace.storage();
  queue = queue.then(async () => {
    if (owner !== workspace.storage()) return;
    busy = true;
    try {
      const next = change(editorStore.getState());
      await navigate(activeTab(next));
      if (owner !== workspace.storage()) return;
      restoreHistory();
      editorStore.setState(next, true); persist();
    } catch (error) { showToast(errorText(error)); }
    finally { busy = false; }
  });
  return queue;
}
/** Once the tabs asked for so far are on screen. */
export const tabsSettled = () => queue;
export function startEditors(): () => void {
  let source = workspace.store.getState().source;
  const restore = () => {
    const saved = stored();
    let state = saved ?? initialLayout(currentItem(workspace.store.getState()));
    // With nothing saved, keep the group on screen: a new id would remount it and drop open panels' state.
    const shown = editorStore.getState().focused;
    if (!saved && state.root.type === 'group') state = { ...state, focused: shown, root: { ...state.root, id: shown } };
    editorStore.setState(state, true);
    if (saved) void command(layout => layout); else persist();
  };
  restore();
  // A document link opened in a new tab: after the saved tabs, which would otherwise take the focus back.
  // (A guest's invite link is taken by boot before this.)
  const link = typeof location === 'undefined' ? '' : location.hash;
  if (ITEM_HASH.test(link)) {
    history.replaceState(null, '', location.pathname + location.search);
    queue = queue.then(() => openHash(link));
  }
  const stopHistory = workspace.onBeforeSwitch(rememberHistory);
  const unsubscribe = workspace.store.subscribe((state, previous) => {
    if (state.source !== source) { histories.clear(); source = state.source; restore(); return; }
    if (busy || !state.data) return;
    const old = editorStore.getState();
    let next = old;
    if (state.data.manifest !== previous.data?.manifest) next = restoreLayout(old, exists) ?? initialLayout(currentItem(state));
    if (state.view !== previous.view || state.diagram !== previous.diagram) { restoreHistory(); next = openTab(next, { ...currentItem(state), preview: true }); }
    if (next !== old) { editorStore.setState(next, true); persist(); }
  });
  return () => { unsubscribe(); stopHistory(); histories.clear(); };
}
/** A preview tab becomes a normal one: the item was edited, double-clicked or just created. */
export function keepEditor(item: EditorItem): void {
  const key = itemKey(item);
  const open = groups(editorStore.getState().root).flatMap(g => g.tabs).filter(t => itemKey(t) === key);
  if (!open.length) { void command(layout => openTab(layout, item)); return; }
  if (!open.some(t => t.preview)) return; // called on every keystroke: nothing to write
  editorStore.setState(keepTab(editorStore.getState(), key)); persist();
}
export const openAside = (item: EditorItem) => splitWithEditor(editorStore.getState().focused, item);
/** An item dragged from the sidebar: onto a group opens it there, onto an edge splits. */
export const dropItem = (to: string, item: EditorItem, edge: 'left' | 'right' | 'top' | 'bottom' | null) => command(layout =>
  edge ? splitGroup(layout, to, edge === 'left' || edge === 'right' ? 'row' : 'column', item, edge === 'left' || edge === 'top') : openTab(layout, item, to));
/** Runs a workspace call that shows an item (creating one) without adding it to the focused group. */
export async function withoutOpening<T>(run: () => Promise<T>): Promise<T> {
  busy = true;
  try { return await run(); } finally { busy = false; }
}
export const activateEditor = (group: string, item: EditorItem) => command(layout => openTab(layout, item, group));
export const focusEditor = (id: string) => command(layout => ({ ...layout, focused: id }));
export const closeEditors = (group: string, keys: string[]) => command(layout => closeTabs(layout, group, keys));
export const splitWithEditor = (group: string, item: EditorItem) => command(layout => splitGroup(layout, group, typeof window !== 'undefined' && window.innerWidth < 640 ? 'column' : 'row', item));
export const splitEditor = (group: string, axis: EditorSplit['axis']) => command(layout => splitGroup(layout, group, axis));
export const mergeEditors = (group: string) => command(layout => mergeGroups(layout, group));
export const moveEditor = (from: string, to: string, key: string, index?: number) => command(layout => moveTab(layout, from, to, key, index));
export const dropEditor = (from: string, to: string, key: string, edge: 'left' | 'right' | 'top' | 'bottom') => command(layout => {
  const source = groups(layout.root).find(g => g.id === from), tab = source?.tabs.find(t => itemKey(t) === key);
  if (!tab || groups(layout.root).length >= 8) return layout;
  const next = splitGroup(layout, to, edge === 'left' || edge === 'right' ? 'row' : 'column', tab, edge === 'left' || edge === 'top');
  return { ...closeTabs(next, from, [key], false), focused: next.focused };
});
export function resizeEditor(id: string, ratio: number) { editorStore.setState(s => ({ root: setRatio(s.root, id, ratio) })); persist(); }
export const pinEditor = (id: string, key: string) => {
  editorStore.setState(s => ({ root: mapGroup(s.root, id, g => ({ ...g, tabs: g.tabs.map(t => itemKey(t) === key ? { ...t, pinned: !t.pinned, preview: undefined } : t) })) })); persist();
};
/** The next opening shows no item: for an error that comes back with what was open. ⌘⇧T still reopens each tab. */
export function closeEverything(): void {
  const adapter = workspace.storage(), { root, closed } = stored() ?? initialLayout(currentItem(workspace.store.getState())), empty = group();
  editorStore.setState({ root: empty, focused: empty.id, closed: [...closed, ...groups(root).flatMap(g => g.tabs)].slice(-30) }); persist();
  if (adapter) navigationPersistence.write(adapter, { view: { kind: 'board' }, diagram: null });
}
export const reopenEditor = () => command(layout => {
  const closed = [...layout.closed]; let item = closed.pop();
  while (item && !exists(item)) item = closed.pop();
  return item ? openTab({ ...layout, closed }, item) : layout;
});
