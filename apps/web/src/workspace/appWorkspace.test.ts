import { createMemoryAdapter, newWorkspace, workspaceFiles } from '@strukt/workspace';
import { expect, it, vi } from 'vitest';
import { diagramStore } from '../state/appStore';
import { externalWatcher, workspace } from './appWorkspace';

it('looks at what another program wrote as soon as a save ends, not at the next look', async () => {
  const files: Record<string, string> = {}, memory = createMemoryAdapter(files);
  let written = 0;
  await workspace.open({ ...memory, stamps: async () => ({ 'docs/dela.md': written }), outside: async (paths) => paths }, () => newWorkspace('Loja', { title: 'Mapa', snapshot: diagramStore.getState() }));
  await workspace.create('doc', 'Dela', 'Antes');
  await workspace.create('doc', 'Minha', 'Antes');
  await workspace.flush();
  await externalWatcher.resync();

  await memory.write('docs/dela.md', 'Escrito fora');
  written++;
  workspace.setDoc('minha', 'Escrito aqui');
  await workspace.flush();

  await vi.waitFor(() => expect(workspaceFiles(workspace.store.getState().data!)).toMatchObject({ 'docs/dela.md': 'Escrito fora', 'docs/minha.md': 'Escrito aqui' }));
});
