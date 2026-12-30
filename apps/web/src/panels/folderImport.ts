import { create } from 'zustand';
import { uiStore } from '../ui/uiStore';
import type { AnalyzeProgress } from '../workspace/analyzeFolder.worker';
import { importFolderArchitecture } from '../workspace/boot';
import { catalogStore } from '../workspace/catalog';
import type { DirHandleLike } from '../workspace/folder';

export interface FolderImport { analyzing: boolean; files: number | null; progress?: AnalyzeProgress }
/**
 * Outside the panel on purpose: importing reloads the workspace and opens the new diagram, which remounts the panel.
 * One entry per workspace, so one analysis never answers for another.
 */
export const useFolderImport = create<{ byWorkspace: Record<string, FolderImport> }>(() => ({ byWorkspace: {} }));

const current = () => catalogStore.getState().activeId ?? '';
function put(workspace: string, entry: FolderImport | null) {
  useFolderImport.setState(({ byWorkspace }) => {
    const next = { ...byWorkspace };
    if (entry) next[workspace] = entry; else delete next[workspace];
    return { byWorkspace: next };
  });
}
export function dismissFolderImport(workspace = current()) {
  if (!useFolderImport.getState().byWorkspace[workspace]?.analyzing) put(workspace, null);
}
// The confirmation belongs to the moment: closing the panel or leaving the workspace ends it.
uiStore.subscribe((state, previous) => { if (previous.rightPanel === 'github' && state.rightPanel !== 'github') dismissFolderImport(); });
catalogStore.subscribe((state, previous) => { if (state.activeId !== previous.activeId) dismissFolderImport(previous.activeId ?? ''); });

export async function runFolderImport(handle: DirHandleLike): Promise<number> {
  const workspace = current();
  put(workspace, { analyzing: true, files: null });
  // The analysis lives in this page: the browser asks before a reload (switching cloud workspaces is one).
  const warn = (event: Event) => event.preventDefault();
  globalThis.addEventListener?.('beforeunload', warn);
  try {
    const files = await importFolderArchitecture(handle, (progress) => put(workspace, { analyzing: true, files: null, progress }));
    // Finished elsewhere: nothing to show there when the person comes back.
    put(workspace, current() === workspace ? { analyzing: false, files } : null);
    return files;
  } catch (error) {
    put(workspace, null);
    throw error;
  } finally {
    globalThis.removeEventListener?.('beforeunload', warn);
  }
}
