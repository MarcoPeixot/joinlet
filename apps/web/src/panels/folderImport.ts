import { create } from 'zustand';
import { importFolderArchitecture } from '../workspace/boot';
import { catalogStore } from '../workspace/catalog';
import type { DirHandleLike } from '../workspace/folder';

/**
 * Outside the panel on purpose: importing reloads the workspace and opens the new diagram, which remounts the panel.
 * Keyed by the workspace it ran in, so another one never shows its confirmation.
 */
export const useFolderImport = create<{ workspace: string | null; analyzing: boolean; files: number | null }>(() => ({ workspace: null, analyzing: false, files: null }));

export async function runFolderImport(handle: DirHandleLike): Promise<number> {
  const workspace = catalogStore.getState().activeId;
  useFolderImport.setState({ workspace, analyzing: true, files: null });
  try {
    const files = await importFolderArchitecture(handle);
    useFolderImport.setState({ files });
    return files;
  } finally {
    useFolderImport.setState({ analyzing: false });
  }
}
