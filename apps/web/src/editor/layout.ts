/** Personal editor layout, independent of workspace content and collaborative state. */
export type EditorItem = { kind: 'board' } | { kind: 'diagram' | 'doc' | 'sketch'; slug: string };
/** `preview` is VS Code's italic tab: the next single click reuses it until it is edited or kept. */
export type EditorTab = EditorItem & { pinned?: boolean; preview?: boolean };
export interface EditorGroup { type: 'group'; id: string; tabs: EditorTab[]; active: string | null }
export interface EditorSplit { type: 'split'; id: string; axis: 'row' | 'column'; ratio: number; first: EditorNode; second: EditorNode }
export type EditorNode = EditorGroup | EditorSplit;
export interface EditorLayout { root: EditorNode; focused: string; closed: EditorItem[] }
export const itemKey = (item: EditorItem) => item.kind === 'board' ? 'board' : `${item.kind}:${item.slug}`;
export const groups = (node: EditorNode): EditorGroup[] => node.type === 'group' ? [node] : [...groups(node.first), ...groups(node.second)];
const id = () => crypto.randomUUID();
export const group = (tabs: EditorTab[] = []): EditorGroup => ({ type: 'group', id: id(), tabs, active: tabs[0] ? itemKey(tabs[0]) : null });
export function initialLayout(item: EditorItem = { kind: 'board' }): EditorLayout {
  const root = group([item.kind === 'board' ? { ...item, preview: true } : item]); return { root, focused: root.id, closed: [] };
}
export const activeTab = (layout: EditorLayout): EditorTab | undefined => {
  const g = groups(layout.root).find(g => g.id === layout.focused);
  return g?.tabs.find(t => itemKey(t) === g.active);
};
export function mapGroup(node: EditorNode, target: string, change: (g: EditorGroup) => EditorNode): EditorNode {
  return node.type === 'group' ? node.id === target ? change(node) : node : { ...node, first: mapGroup(node.first, target, change), second: mapGroup(node.second, target, change) };
}
export function openTab(layout: EditorLayout, tab: EditorTab, target = layout.focused): EditorLayout {
  const key = itemKey(tab);
  return { ...layout, focused: target, root: mapGroup(layout.root, target, g => {
    if (g.tabs.some(t => itemKey(t) === key)) return { ...g, active: key };
    const reused = tab.preview ? g.tabs.findIndex(t => t.preview) : -1;
    return { ...g, active: key, tabs: reused < 0 ? [...g.tabs, tab] : g.tabs.map((t, i) => i === reused ? tab : t) };
  }) };
}
const kept = ({ preview: _preview, ...tab }: EditorTab): EditorTab => tab as EditorTab;
export function keepTab(layout: EditorLayout, key: string): EditorLayout {
  const visit = (node: EditorNode): EditorNode => node.type === 'split' ? { ...node, first: visit(node.first), second: visit(node.second) }
    : { ...node, tabs: node.tabs.map(t => itemKey(t) === key && t.preview ? kept(t) : t) };
  return { ...layout, root: visit(layout.root) };
}
function compact(node: EditorNode): EditorNode {
  if (node.type === 'group') return node;
  const first = compact(node.first), second = compact(node.second);
  if (first.type === 'group' && !first.tabs.length) return second;
  if (second.type === 'group' && !second.tabs.length) return first;
  return { ...node, first, second };
}
export function closeTabs(layout: EditorLayout, target: string, keys: string[], remember = true): EditorLayout {
  const g = groups(layout.root).find(g => g.id === target);
  if (!g) return layout;
  const removed = g.tabs.filter(t => keys.includes(itemKey(t)));
  const root = compact(mapGroup(layout.root, target, g => {
    const tabs = g.tabs.filter(t => !keys.includes(itemKey(t)));
    const index = g.tabs.findIndex(t => itemKey(t) === g.active);
    return { ...g, tabs, active: tabs.some(t => itemKey(t) === g.active) ? g.active : tabs[Math.max(0, Math.min(index, tabs.length - 1))] ? itemKey(tabs[Math.max(0, Math.min(index, tabs.length - 1))]!) : null };
  }));
  const remaining = groups(root);
  return { ...layout, root, focused: remaining.some(g => g.id === layout.focused) ? layout.focused : remaining[0]!.id, closed: remember ? [...layout.closed, ...removed].slice(-30) : layout.closed };
}
export function splitGroup(layout: EditorLayout, target: string, axis: EditorSplit['axis'], tab?: EditorTab, before = false): EditorLayout {
  if (groups(layout.root).length >= 8) return layout;
  const source = groups(layout.root).find(g => g.id === target);
  if (!source) return layout;
  const selected = tab ?? source.tabs.find(t => itemKey(t) === source.active);
  const added = group(selected ? [kept(selected)] : []);
  return { ...layout, focused: added.id, root: mapGroup(layout.root, target, g => ({ type: 'split', id: id(), axis, ratio: 50, first: before ? added : g, second: before ? g : added })) };
}
export function moveTab(layout: EditorLayout, from: string, to: string, key: string, index?: number): EditorLayout {
  const source = groups(layout.root).find(g => g.id === from), destination = groups(layout.root).find(g => g.id === to);
  const tab = source?.tabs.find(t => itemKey(t) === key);
  if (!tab || !destination) return layout;
  let root = mapGroup(layout.root, to, g => {
    const tabs = g.tabs.filter(t => itemKey(t) !== key);
    tabs.splice(index === undefined ? tabs.length : Math.max(0, Math.min(index, tabs.length)), 0, kept(tab));
    return { ...g, tabs, active: key };
  });
  if (from !== to) root = closeTabs({ ...layout, root }, from, [key], false).root;
  return { ...layout, root, focused: to };
}
export function setRatio(node: EditorNode, target: string, ratio: number): EditorNode {
  if (node.type === 'group' || !Number.isFinite(ratio)) return node;
  return { ...node, ratio: node.id === target ? Math.max(15, Math.min(85, ratio)) : node.ratio, first: setRatio(node.first, target, ratio), second: setRatio(node.second, target, ratio) };
}
/** Treat localStorage as untrusted; bound depth, item count and duplicate identities. */
export function restoreLayout(value: unknown, exists: (item: EditorItem) => boolean): EditorLayout | null {
  let count = 0;
  const ids = new Set<string>();
  const item = (v: any): EditorTab | null => {
    if (!v || !['board', 'diagram', 'doc', 'sketch'].includes(v.kind) || (v.kind !== 'board' && (typeof v.slug !== 'string' || v.slug.length > 240))) return null;
    const tab: EditorTab = v.kind === 'board' ? { kind: 'board' } : { kind: v.kind, slug: v.slug };
    if (!exists(tab)) return null;
    return { ...tab, ...(v.pinned === true ? { pinned: true } : v.preview === true ? { preview: true } : {}) };
  };
  const read = (v: any, depth = 0): EditorNode | null => {
    if (!v || depth > 7 || typeof v.id !== 'string' || ids.has(v.id)) return null;
    ids.add(v.id);
    if (v.type === 'group') {
      if (++count > 8 || !Array.isArray(v.tabs) || v.tabs.length > 100) return null;
      const seen = new Set<string>();
      const tabs = v.tabs.map(item).filter((t: EditorTab | null): t is EditorTab => !!t && !seen.has(itemKey(t)) && !!seen.add(itemKey(t)));
      return { type: 'group', id: v.id, tabs, active: tabs.some((t: EditorTab) => itemKey(t) === v.active) ? v.active : tabs[0] ? itemKey(tabs[0]) : null };
    }
    if (v.type !== 'split' || !['row', 'column'].includes(v.axis)) return null;
    const first = read(v.first, depth + 1), second = read(v.second, depth + 1);
    return first && second ? { type: 'split', id: v.id, axis: v.axis, ratio: typeof v.ratio === 'number' && Number.isFinite(v.ratio) ? Math.min(85, Math.max(15, v.ratio)) : 50, first, second } : null;
  };
  const v = value as any;
  const parsed = read(v?.root);
  if (!parsed) return null;
  const root = compact(parsed), all = groups(root);
  return { root, focused: all.some(g => g.id === v.focused) ? v.focused : all[0]!.id, closed: Array.isArray(v.closed) ? v.closed.slice(-30).map(item).filter(Boolean) : [] };
}

export interface EditorRect { left: number; top: number; width: number; height: number }
/** A flat projection keeps group components mounted when the split tree changes around them. */
export function editorGeometry(root: EditorNode) {
  const panels: { group: EditorGroup; rect: EditorRect }[] = [];
  const dividers: { split: EditorSplit; rect: EditorRect; position: number }[] = [];
  const visit = (node: EditorNode, rect: EditorRect) => {
    if (node.type === 'group') { panels.push({ group:node, rect }); return; }
    const part = node.ratio / 100;
    dividers.push({ split:node, rect, position:node.axis === 'row' ? rect.left + rect.width * part : rect.top + rect.height * part });
    visit(node.first, node.axis === 'row' ? { ...rect, width:rect.width*part } : { ...rect, height:rect.height*part });
    visit(node.second, node.axis === 'row' ? { ...rect, left:rect.left+rect.width*part, width:rect.width*(1-part) } : { ...rect, top:rect.top+rect.height*part, height:rect.height*(1-part) });
  };
  visit(root,{left:0,top:0,width:100,height:100});
  return { panels, dividers };
}

export function mergeGroups(layout: EditorLayout, target = layout.focused): EditorLayout {
  const destination = groups(layout.root).find(g => g.id === target);
  if (!destination) return layout;
  const active = destination.tabs.find(t => itemKey(t) === destination.active);
  let next = layout;
  for (const source of groups(layout.root)) {
    if (source.id === target) continue;
    for (const tab of source.tabs) {
      const exists = groups(next.root).find(g => g.id === target)?.tabs.some(t => itemKey(t) === itemKey(tab));
      next = exists ? closeTabs(next, source.id, [itemKey(tab)], false) : moveTab(next, source.id, target, itemKey(tab));
    }
  }
  return active ? openTab(next, active, target) : { ...next, focused:target };
}
