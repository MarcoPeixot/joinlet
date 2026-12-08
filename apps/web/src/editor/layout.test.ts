import { describe, expect, it } from 'vitest';
import { activeTab, closeTabs, groups, initialLayout, itemKey, keepTab, mergeGroups, moveTab, openTab, restoreLayout, setRatio, splitGroup } from './layout';

const a = { kind: 'doc' as const, slug: 'a' }, b = { kind: 'diagram' as const, slug: 'b' }, c = { kind: 'sketch' as const, slug: 'c' };
describe('editor groups', () => {
  it('reuses the preview tab on the next preview open until it is kept', () => {
    const tabs = (s: ReturnType<typeof initialLayout>) => groups(s.root)[0]!.tabs.map(t => `${itemKey(t)}${t.preview ? '*' : ''}`);
    let state = openTab(initialLayout(a), { ...b, preview: true });
    state = openTab(state, { ...c, preview: true });
    expect(tabs(state)).toEqual(['doc:a', 'sketch:c*']);
    state = openTab(keepTab(state, 'sketch:c'), { ...b, preview: true });
    expect(tabs(state)).toEqual(['doc:a', 'sketch:c', 'diagram:b*']);
    // Opening what is already there only activates it: a preview stays a preview, a kept tab stays kept.
    state = openTab(openTab(state, { ...c, preview: true }), b);
    expect(tabs(state)).toEqual(['doc:a', 'sketch:c', 'diagram:b*']);
  });
  it('keeps a tab that is moved or split, and the first overview is a preview', () => {
    let state = openTab(initialLayout(a), { ...b, preview: true });
    state = splitGroup(state, state.focused, 'row');
    expect(groups(state.root)[1]!.tabs[0]!.preview).toBeUndefined();
    expect(groups(initialLayout().root)[0]!.tabs[0]).toEqual({ kind: 'board', preview: true });
  });
  it('keeps multiple item types open and activates without duplicating tabs', () => {
    let state = initialLayout(a);
    state = openTab(openTab(openTab(state, b), c), a);
    expect(groups(state.root)[0]!.tabs.map(itemKey)).toEqual(['doc:a', 'diagram:b', 'sketch:c']);
    expect(activeTab(state)).toEqual(a);
  });
  it('nests horizontal and vertical splits, preserves tabs and clamps the divider', () => {
    const state = initialLayout(a), second = splitGroup(state, state.focused, 'row');
    const third = splitGroup(second, second.focused, 'column', b);
    expect(groups(third.root)).toHaveLength(3);
    expect(third.root).toMatchObject({ type: 'split', axis: 'row', second: { type:'split', axis:'column' } });
    expect(setRatio(third.root, third.root.id, 100)).toMatchObject({ ratio:85 });
  });
  it('moves a last tab into another group, removes the empty split and keeps the destination active', () => {
    let state = initialLayout(a);
    const first = state.focused;
    state = splitGroup(state, first, 'row', b);
    const destination = state.focused;
    state = moveTab(state, first, destination, 'doc:a', 0);
    expect(groups(state.root)).toHaveLength(1);
    expect(state.focused).toBe(destination);
    expect(groups(state.root)[0]!.tabs.map(itemKey)).toEqual(['doc:a', 'diagram:b']);
    expect(activeTab(state)).toEqual(a);
  });
  it('reorders tabs without closing them and removes duplicate destination tabs on a move', () => {
    let state = openTab(openTab(initialLayout(a), b), c);
    state = moveTab(state, state.focused, state.focused, 'sketch:c', 0);
    expect(groups(state.root)[0]!.tabs.map(itemKey)).toEqual(['sketch:c','doc:a','diagram:b']);
    state = splitGroup(state, state.focused, 'row', a);
    const source = groups(state.root)[0]!.id;
    state = moveTab(state, source, state.focused, 'doc:a');
    expect(groups(state.root).flatMap(g=>g.tabs).filter(t=>itemKey(t)==='doc:a')).toHaveLength(1);
  });
  it('closes the active tab using its neighbour and remembers the closed items', () => {
    let state = openTab(openTab(initialLayout(a), b), c);
    state = closeTabs(state, state.focused, ['sketch:c']);
    expect(activeTab(state)).toEqual(b);
    state = closeTabs(state, state.focused, ['doc:a','diagram:b']);
    expect(activeTab(state)).toBeUndefined();
    expect(state.closed.map(itemKey)).toEqual(['sketch:c','doc:a','diagram:b']);
    expect(groups(state.root)).toHaveLength(1);
  });
  it('restores nested groups and filters deleted items without crossing workspace data', () => {
    const state = initialLayout(a), split = splitGroup(openTab(state,b),state.focused,'row',c);
    const restored = restoreLayout(JSON.parse(JSON.stringify(split)), item=>item.kind==='doc');
    expect(groups(restored!.root)).toHaveLength(1);
    expect(activeTab(restored!)).toEqual(a);
  });
  it('rejects cycles, excessive groups, invalid item kinds and unsafe saved ratios', () => {
    const state = initialLayout(a);
    expect(restoreLayout({root:{type:'split',id:'bad',axis:'row',first:state.root,second:state.root}},()=>true)).toBeNull();
    expect(restoreLayout({root:{...state.root,tabs:[{kind:'invalid'}]}},()=>true)?.root).toMatchObject({tabs:[]});
    let split = state;
    for(let i=0;i<20;i++) split=splitGroup(split,split.focused,'row');
    expect(groups(split.root)).toHaveLength(8);
    expect(restoreLayout({...split,root:{...split.root,ratio:NaN}},()=>true)?.root).toMatchObject({ratio:50});
  });
});

it('joins groups without changing the target group or its active document', () => {
  const state = initialLayout(a);
  let next = splitGroup(openTab(state,b),state.focused,'row',c);
  const target = next.focused;
  next = mergeGroups(next,target);
  expect(groups(next.root)).toHaveLength(1);
  expect(groups(next.root)[0]!.id).toBe(target);
  expect(activeTab(next)).toEqual(c);
  expect(groups(next.root)[0]!.tabs.map(itemKey)).toEqual(['sketch:c','doc:a','diagram:b']);
});
