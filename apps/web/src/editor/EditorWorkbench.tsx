import { ChevronRight, Columns2, LayoutDashboard, MoreHorizontal, Pin, Rows2, X } from 'lucide-react';
import { openSettings } from '../settings/store';
import { Keys } from '../ui/Kbd';
import { Logo } from '../ui/Logo';
import { ITEM_LIST } from '@strukt/workspace';
import { ITEM_ICONS, ITEM_LABELS } from '../workspace/labels';
import { useEffect, useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import { ContextMenu } from 'radix-ui';
import { uiText } from '../i18n';
import { workspace, useWorkspace } from '../workspace/appWorkspace';
import { catalogStore } from '../workspace/catalog';
import { toggleRightPanel, toggleSidebar, useUi } from '../ui/uiStore';
import { Menu, MenuItem, MenuSeparator } from '../ui/Menu';
import { editorGeometry, groups, itemKey } from './layout';
import type { EditorGroup, EditorItem, EditorRect, EditorSplit, EditorTab } from './layout';
import { activateEditor, closeEditors, dropEditor, dropItem, editorStore, focusEditor, keepEditor, mergeEditors, moveEditor, pinEditor, reopenEditor, resizeEditor, splitEditor, startEditors, useEditors } from './session';
import './editors.css';

const DRAG = 'application/x-joinlet-editor-tab';
/** Set by the sidebar (`SidebarSection`): "kind\nslug" per line after the kind. */
const SIDEBAR_DRAG = 'application/x-strukt-item';
const dragged = (event: DragEvent) => event.dataTransfer.types.includes(DRAG) || event.dataTransfer.types.includes(SIDEBAR_DRAG);
function sidebarValue(event: DragEvent): EditorItem | null {
  const [kind, slug] = event.dataTransfer.getData(SIDEBAR_DRAG).split('\n');
  return (kind === 'diagram' || kind === 'doc' || kind === 'sketch') && slug ? { kind, slug } : null;
}
const icons = { board: LayoutDashboard, ...ITEM_ICONS };
function useTitle(item: EditorItem) {
  return useWorkspace(s => item.kind === 'board' ? 'Overview' : s.data?.manifest[item.kind === 'diagram' ? 'diagrams' : item.kind === 'doc' ? 'docs' : 'sketches'].find(e => e.slug === item.slug)?.title ?? item.slug);
}
function dragValue(event: DragEvent) {
  try { const value = JSON.parse(event.dataTransfer.getData(DRAG)); return typeof value.from === 'string' && typeof value.key === 'string' ? value as {from: string; key: string} : null; } catch { return null; }
}
function TabActions({ group, tab, children }: { group: EditorGroup; tab: EditorTab; children: ReactNode }) {
  const key = itemKey(tab), index = group.tabs.findIndex(t => itemKey(t) === key);
  const action = (label: string, onSelect: () => void) => <ContextMenu.Item className="sk-editor-context-item" onSelect={onSelect}>{label}</ContextMenu.Item>;
  return <ContextMenu.Root><ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger><ContextMenu.Portal><ContextMenu.Content className="sk-pop sk-editor-context" collisionPadding={12}>
    {action(uiText('Fechar aba'), () => { void closeEditors(group.id, [key]); })}
    {action(uiText('Fechar outras abas'), () => { void closeEditors(group.id, group.tabs.filter(t => itemKey(t) !== key && !t.pinned).map(itemKey)); })}
    {action(uiText('Fechar abas à direita'), () => { void closeEditors(group.id, group.tabs.slice(index + 1).filter(t => !t.pinned).map(itemKey)); })}
    {action(uiText('Fechar todas as abas'), () => { void closeEditors(group.id, group.tabs.filter(t => !t.pinned).map(itemKey)); })}
    <ContextMenu.Separator className="my-1 h-px bg-line" />
    {tab.preview && action(uiText('Manter aberta'), () => keepEditor(tab))}
    {action(tab.pinned ? uiText('Desafixar aba') : uiText('Fixar aba'), () => pinEditor(group.id, key))}
    {action(uiText('Dividir à direita'), () => { void activateEditor(group.id, tab).then(() => splitEditor(group.id, 'row')); })}
    {action(uiText('Dividir abaixo'), () => { void activateEditor(group.id, tab).then(() => splitEditor(group.id, 'column')); })}
    {groups(editorStore.getState().root).filter(g => g.id !== group.id).map((g, i) => <ContextMenu.Item key={g.id} className="sk-editor-context-item" onSelect={() => { void moveEditor(group.id, g.id, key); }}>{uiText('Mover para grupo {0}', [i + 1])}</ContextMenu.Item>)}
  </ContextMenu.Content></ContextMenu.Portal></ContextMenu.Root>;
}
function Tab({ tab, group, index }: { tab: EditorTab; group: EditorGroup; index: number }) {
  const title = useTitle(tab), key = itemKey(tab), selected = key === group.active;
  const Icon = icons[tab.kind];
  const ref = useRef<HTMLDivElement>(null);
  // Scroll only the strip: `scrollIntoView` also moves where the first Tab key starts from.
  useEffect(() => {
    const tab = ref.current, strip = tab?.parentElement;
    if (!selected || !tab || !strip) return;
    const box = tab.getBoundingClientRect(), view = strip.getBoundingClientRect();
    if (box.left < view.left) strip.scrollLeft += box.left - view.left;
    else if (box.right > view.right) strip.scrollLeft += box.right - view.right;
  }, [selected]);
  const activate = () => { void activateEditor(group.id, tab); };
  return <TabActions group={group} tab={tab}><div ref={ref} className="sk-editor-tab" role="presentation" data-tab-selected={selected} data-kind={tab.kind} data-pinned={tab.pinned || undefined} data-preview={tab.preview || undefined}
    draggable onDragStart={event => { event.dataTransfer.clearData(); event.dataTransfer.setData(DRAG, JSON.stringify({ from: group.id, key })); event.dataTransfer.effectAllowed = 'move'; }}
    onDragOver={event => { if (event.dataTransfer.types.includes(DRAG)) { event.preventDefault(); event.stopPropagation(); event.currentTarget.dataset.drop = 'true'; } }}
    onDragLeave={event => { delete event.currentTarget.dataset.drop; }}
    onDrop={event => { event.preventDefault(); event.stopPropagation(); delete event.currentTarget.dataset.drop; const value = dragValue(event); if (value) void moveEditor(value.from, group.id, value.key, index); }}
    onAuxClick={event => { if (event.button === 1) { event.preventDefault(); void closeEditors(group.id, [key]); } }}
    >
    <button type="button" role="tab" aria-selected={selected} aria-label={title} aria-controls={`editor-panel-${group.id}-${key}`} id={`editor-tab-${group.id}-${key}`} aria-keyshortcuts="Delete Control+W Meta+W" tabIndex={selected ? 0 : -1} className="sk-editor-tab-target" onClick={activate} onDoubleClick={() => keepEditor(tab)}
    onKeyDown={event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); }
      const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? group.tabs.length - 1 : -1;
      if (next >= 0 && group.tabs[next]) { event.preventDefault(); void activateEditor(group.id, group.tabs[next]!).then(() => { ref.current?.parentElement?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.focus(); }); }
      if (event.key === 'Delete') { event.preventDefault(); void closeEditors(group.id, [key]); }
    }}>
    <Icon size={14} className="sk-editor-tab-icon" /><span className="sk-editor-tab-label">{title}</span>
    {tab.pinned && <Pin size={11} className="sk-editor-tab-pin" />}
    </button>
    <span aria-hidden="true" title={uiText('Fechar {0}', [title])} className="sk-editor-tab-close" onClick={event => { event.stopPropagation(); void closeEditors(group.id, [key]); }}><X size={13} /></span>
  </div></TabActions>;
}
/** The path under the tabs, as in VS Code. Documents draw their own, next to their actions. */
function Breadcrumbs({ tab }: { tab: EditorTab }) {
  const entry = useWorkspace(s => tab.kind === 'diagram' || tab.kind === 'sketch' ? s.data?.manifest[ITEM_LIST[tab.kind]].find(e => e.slug === tab.slug) : undefined);
  if (!entry || (tab.kind !== 'diagram' && tab.kind !== 'sketch')) return null;
  const Icon = icons[tab.kind];
  return <div className="sk-editor-breadcrumbs" data-kind={tab.kind}>
    {[ITEM_LABELS[tab.kind].section, ...(entry.folder?.split('/') ?? [])].map((part, index) => <span key={index}>{part}<ChevronRight size={14} aria-hidden /></span>)}
    <span><Icon size={14} className="sk-editor-tab-icon" />{entry.title}</span>
  </div>;
}
/** Nothing open: VS Code's watermark and a short list of what to do next, with no tab strip. */
function EmptyEditor({ group }: { group: string }) {
  const canReopen = useEditors(s => s.closed.length > 0);
  const row = (label: string, combo: string, run: () => void) => <button type="button" onClick={run}><span>{label}</span>{combo && <Keys combo={combo} />}</button>;
  return <div className="sk-editor-empty">
    <span className="sk-editor-watermark" aria-hidden><Logo size={130} /></span>
    <div className="sk-editor-commands">
      {row(uiText('Abrir o chat'), '', () => toggleRightPanel('chat'))}
      {row(uiText('Abrir Overview'), '', () => { void activateEditor(group, { kind: 'board' }); })}
      {canReopen && row(uiText('Reabrir aba fechada'), '⌘⇧T', () => { void reopenEditor(); })}
      {row(uiText('Mostrar/ocultar barra lateral'), '⌘B', toggleSidebar)}
      {row(uiText('Configurações'), '⌘,', () => openSettings())}
    </div>
  </div>;
}
function Group({ group, render }: { group: EditorGroup; render: (item: EditorItem, active: boolean, group: string) => ReactNode }) {
  const focused = useEditors(s => s.focused === group.id);
  const number = useEditors(s => groups(s.root).findIndex(g => g.id === group.id) + 1);
  const [edge, setEdge] = useState<'left' | 'right' | 'top' | 'bottom' | null>(null);
  const current = group.tabs.find(t => itemKey(t) === group.active);
  const visited = useRef(new Set<string>());
  if (current) visited.current.add(itemKey(current));
  return <section className="sk-editor-group" data-editor-group={group.id} data-focused={focused} aria-label={uiText('Grupo de editores {0}', [number])} onPointerDownCapture={() => { if (!focused) void focusEditor(group.id); }} onFocusCapture={event => {
    const target = event.target as HTMLElement;
    // Radix restores focus to its old trigger after a split; that must not reactivate the old group.
    if (!focused && target.closest('[contenteditable=true], textarea, input, .cm-scroller, [role=tab]')) void focusEditor(group.id);
  }}>
    {group.tabs.length > 0 && <div className="sk-editor-group-header">
      <div className="sk-editor-tabs" role="tablist" aria-label={uiText('Abas abertas')} onDragOver={event => { if (event.dataTransfer.types.includes(DRAG)) event.preventDefault(); }} onDrop={event => { event.preventDefault(); const value = dragValue(event); if (value) void moveEditor(value.from, group.id, value.key); }}>
        {group.tabs.map((tab, index) => <Tab key={itemKey(tab)} tab={tab} group={group} index={index} />)}
      </div>
      <div className="sk-editor-group-actions">
        <button type="button" aria-label={uiText('Dividir à direita')} title={uiText('Dividir à direita (⌘\\)')} onClick={() => { void splitEditor(group.id, 'row'); }}><Columns2 size={16} /></button>
        <Menu label={uiText('Ações do grupo')} trigger={<button type="button" aria-label={uiText('Ações do grupo')}><MoreHorizontal size={16} /></button>}>
          <MenuItem icon={<Columns2 size={14} />} onSelect={() => { void splitEditor(group.id, 'row'); }}>{uiText('Dividir à direita')}</MenuItem>
          <MenuItem icon={<Rows2 size={14} />} onSelect={() => { void splitEditor(group.id, 'column'); }}>{uiText('Dividir abaixo')}</MenuItem>
          <MenuSeparator />
          <MenuItem onSelect={() => { void closeEditors(group.id, group.tabs.filter(t => !t.pinned).map(itemKey)); }}>{uiText('Fechar todas as abas')}</MenuItem>
          <MenuItem onSelect={() => { void reopenEditor(); }}>{uiText('Reabrir aba fechada')}</MenuItem>
          <MenuSeparator />
          <MenuItem onSelect={() => { void mergeEditors(group.id); }}>{uiText('Unir todos os grupos')}</MenuItem>
        </Menu>
      </div>
    </div>}
    {current && <Breadcrumbs tab={current} />}
    <div className="sk-editor-group-body" onDragOverCapture={event => {
      if (!dragged(event)) return;
      event.preventDefault(); event.stopPropagation();
      const r = event.currentTarget.getBoundingClientRect(), x = (event.clientX - r.left) / r.width, y = (event.clientY - r.top) / r.height;
      setEdge(x < .22 ? 'left' : x > .78 ? 'right' : y < .22 ? 'top' : y > .78 ? 'bottom' : null);
    }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setEdge(null); }} onDropCapture={event => {
      if (!dragged(event)) return;
      event.preventDefault(); event.stopPropagation();
      const item = event.dataTransfer.types.includes(SIDEBAR_DRAG) ? sidebarValue(event) : null; if (item) void dropItem(group.id, item, edge);
      const value = dragValue(event); if (value) { if (edge) void dropEditor(value.from, group.id, value.key, edge); else void moveEditor(value.from, group.id, value.key); } setEdge(null);
    }}>
      {/* Kept document editors retain selection, undo and unsaved collaboration state across tab switches. */}
      {group.tabs.map(tab => {
        const visible = itemKey(tab) === group.active;
        return <div key={itemKey(tab)} className="sk-editor-page" role="tabpanel" id={`editor-panel-${group.id}-${itemKey(tab)}`} aria-labelledby={`editor-tab-${group.id}-${itemKey(tab)}`} hidden={!visible} data-editor-kind={tab.kind}>
          {(visible || (tab.kind === 'doc' || tab.kind === 'sketch') && visited.current.has(itemKey(tab))) && render(tab, focused && visible, group.id)}
        </div>;
      })}
      {!current && <EmptyEditor group={group.id} />}
      {edge && <div className="sk-editor-drop" data-edge={edge} aria-hidden="true" />}
    </div>
  </section>;
}
function Divider({ split, rect, position }: { split: EditorSplit; rect: EditorRect; position: number }) {
  return <div className="sk-editor-divider" data-axis={split.axis} style={split.axis === 'row' ? { left:`${position}%`, top:`${rect.top}%`, height:`${rect.height}%` } : { top:`${position}%`, left:`${rect.left}%`, width:`${rect.width}%` }} role="separator" tabIndex={0} aria-label={uiText('Redimensionar grupos de editores')} aria-orientation={split.axis === 'row' ? 'vertical' : 'horizontal'} aria-valuemin={15} aria-valuemax={85} aria-valuenow={Math.round(split.ratio)}
    onDoubleClick={() => resizeEditor(split.id, 50)}
    onKeyDown={event => { const delta = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -5 : ['ArrowRight', 'ArrowDown'].includes(event.key) ? 5 : 0; if (delta) { event.preventDefault(); resizeEditor(split.id, split.ratio + delta); } }}
    onPointerDown={event => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); }}
    onPointerMove={event => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
      const coordinate = split.axis === 'row' ? (event.clientX-bounds.left)/bounds.width*100 : (event.clientY-bounds.top)/bounds.height*100;
      resizeEditor(split.id, (coordinate-(split.axis === 'row'?rect.left:rect.top))/(split.axis === 'row'?rect.width:rect.height)*100);
    }}
    onPointerUp={event => { if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId); }} />;
}
export function EditorWorkbench({ render }: { render: (item: EditorItem, active: boolean, group: string) => ReactNode }) {
  const root = useEditors(s => s.root), presenting = useUi(s => s.presenting);
  const focused = useEditors(s => s.focused);
  useEffect(() => startEditors(), []);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || catalogStore.getState().open || catalogStore.getState().busy || document.querySelector('[role="dialog"], [role="menu"]')) return;
      const layout = editorStore.getState(), g = groups(layout.root).find(g => g.id === layout.focused)!;
      const mod = event.ctrlKey || event.metaKey;
      if (mod && (event.key === '\\' || event.code === 'Backslash')) { event.preventDefault(); void splitEditor(g.id, event.shiftKey ? 'column' : 'row'); }
      else if (mod && event.key.toLowerCase() === 'w' && !event.shiftKey && g.active) { event.preventDefault(); void closeEditors(g.id, [g.active]); }
      else if (mod && event.shiftKey && event.key.toLowerCase() === 't') { event.preventDefault(); void reopenEditor(); }
      else if (mod && ['PageUp', 'PageDown'].includes(event.key)) { event.preventDefault(); const index = g.tabs.findIndex(t => itemKey(t) === g.active), next = g.tabs[(index + (event.key === 'PageDown' ? 1 : -1) + g.tabs.length) % g.tabs.length]; if (next) void activateEditor(g.id, next); }
      else if (mod && /^[1-8]$/.test(event.key)) { const target = groups(layout.root)[Number(event.key) - 1]; if (target) { event.preventDefault(); void focusEditor(target.id); } }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, []);
  const geometry = editorGeometry(root);
  // Presenting only hides the chrome (CSS): unmounting the editor would end the presentation at once.
  return <div className="sk-editor-workbench" data-presenting={presenting || undefined}>
    {geometry.panels.map(({group,rect}) => <div key={group.id} className="sk-editor-group-frame" data-top={rect.top === 0 || undefined} data-left={rect.left === 0 || undefined} data-corner={rect.top === 0 && rect.left + rect.width > 99.9 || undefined} data-focused={group.id === focused || undefined} style={{left:`${rect.left}%`,top:`${rect.top}%`,width:`${rect.width}%`,height:`${rect.height}%`}}><Group group={group} render={render} /></div>)}
    {geometry.dividers.map(divider => <Divider key={divider.split.id} {...divider} />)}
  </div>;
}
