import { applyOps, emptyLayout, emptyModel } from '@strukt/core';
import { createMemoryAdapter, newWorkspace } from '@strukt/workspace';
import { beforeEach, expect, it, vi } from 'vitest';

const watcher = vi.hoisted(() => ({ onChanges: (_files: string[]) => {} }));
vi.mock('../workspace/external', () => ({ createExternalWatcher: (options: typeof watcher) => {
  watcher.onChanges = options.onChanges;
  return { start() {}, stop() {}, async resync() {} };
} }));
vi.mock('../workspace/boot', () => ({ isViewOnly: () => false, collaborationSession: () => null }));
beforeEach(() => vi.resetModules());

it('keeps an in-flight Cloud chat edit valid when a remote revision notification arrives', async () => {
  const { workspace } = await import('../workspace/appWorkspace');
  const { diagramStore } = await import('../state/appStore');
  const { captureChatEdit } = await import('./edit');
  const made = applyOps(emptyModel(), [{ op: 'add_node', id: 'Git', presentation: 'card' }]);
  if (!made.ok) throw Error(made.error.message);
  const adapter = createMemoryAdapter({}, 'Joinlet Cloud');
  await workspace.open(adapter, () => newWorkspace('Workspace', { title: 'Git', snapshot: {model: made.model, layout: emptyLayout()} }));
  diagramStore.getState().setReadOnly(null); // The collaboration room has finished its initial sync.
  await workspace.flush();
  const captured = captureChatEdit();
  expect(captured.target?.kind).toBe('diagram');
  const reload = vi.spyOn(workspace, 'reload');
  watcher.onChanges(['diagrams/git.strukt.json']);
  await workspace.flush();
  await Promise.all(reload.mock.results.map(result => result.value));
  await expect(captured.apply({kind:'diagram',summary:'Ícone',ops:[{op:'update',id:'Git',set:{icon:'git-branch'}}]}, new AbortController().signal)).resolves.toMatchObject({summary:'Ícone'});
  expect(diagramStore.getState().model.elements.Git?.icon).toBe('git-branch');
});

it('still rejects a Cloud response after a real diagram edit', async () => {
  const { workspace } = await import('../workspace/appWorkspace');
  const { diagramStore } = await import('../state/appStore');
  const { captureChatEdit } = await import('./edit');
  const made = applyOps(emptyModel(), [{op:'add_node',id:'Git'}]);
  if (!made.ok) throw Error(made.error.message);
  await workspace.open(createMemoryAdapter({},'Joinlet Cloud'),()=>newWorkspace('Workspace',{title:'Git',snapshot:{model:made.model,layout:emptyLayout()}}));
  diagramStore.getState().setReadOnly(null);
  const captured=captureChatEdit();
  diagramStore.getState().apply([{op:'update',id:'Git',set:{label:'Manual change'}}]);
  await expect(captured.apply({kind:'diagram',summary:'Ícone',ops:[{op:'update',id:'Git',set:{icon:'git-branch'}}]},new AbortController().signal)).rejects.toThrow('O item mudou');
  expect(diagramStore.getState().model.elements.Git).toMatchObject({label:'Manual change'});
  expect(diagramStore.getState().model.elements.Git?.icon).toBeUndefined();
});
