import { fromServer, uiText } from '../i18n';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { DirHandleLike } from './folder';
import { requestAuthHeaders } from './requestAuth';
import { errorText } from '../i18n/errors';

export type WorkspaceLocation =
  | { kind: 'browser'; namespace: string | null }
  | { kind: 'folder'; handle: DirHandleLike }
  | { kind: 'cloud'; workspace: string }
  | { kind: 'repository'; root: string };

export interface WorkspaceEntry {
  id: string;
  name: string;
  logo?: string;
  location: WorkspaceLocation;
  createdAt: number;
  lastOpenedAt: number;
}

export interface WorkspaceCatalog {
  version: 1;
  activeId: string | null;
  entries: WorkspaceEntry[];
}

export const LEGACY_WORKSPACE = 'browser-legacy';

/** For the Beta limit: the browser's first workspace does not count while a folder of the person's own is listed beside it. */
export const workspaceCount = (entries: readonly Pick<WorkspaceEntry, 'id' | 'location'>[]): number =>
  entries.length - (entries.some((entry) => entry.id === LEGACY_WORKSPACE) && entries.some((entry) => entry.location.kind === 'folder') ? 1 : 0);
export const catalogStore = createStore<{
  catalog: WorkspaceCatalog | null;
  activeId: string | null;
  open: boolean;
  creating: boolean;
  repositoryOpen: boolean;
  busy: boolean;
  error: string | null;
  available: boolean;
  cloud: boolean;
}>()(() => ({ catalog: null, activeId: null, open: false, creating: false, repositoryOpen: false, busy: false, error: null, available: true, cloud:false }));

export function useCatalog<T>(selector: (state: ReturnType<typeof catalogStore.getState>) => T): T {
  return useStore(catalogStore, selector);
}

export async function loadCatalog(): Promise<WorkspaceCatalog | null> {
  if(catalogStore.getState().cloud) {
    const response=await fetch('/api/remote/workspaces',{headers:requestAuthHeaders()});
    const data=await response.json();if(!response.ok)throw Error(data.error ? await fromServer(data.error) : uiText('Não foi possível carregar os workspaces.'));
    const catalog:WorkspaceCatalog={version:1,activeId:data.activeId,entries:data.workspaces.map((entry:Omit<WorkspaceEntry,'location'>)=>({...entry,location:{kind:'cloud',workspace:entry.id}}))};
    catalogStore.setState({catalog,activeId:catalog.activeId,available:true});return catalog;
  }
  return (await import('./catalogStorage')).loadCatalog();
}

export async function updateCatalog(change: (current: WorkspaceCatalog | null) => WorkspaceCatalog): Promise<WorkspaceCatalog> {
  return (await import('./catalogStorage')).updateCatalog(change);
}

/** `beside`: lists it as just opened without making it the project this browser comes back to. */
export async function rememberWorkspace(location: WorkspaceLocation, name: string, id?: string, beside = false): Promise<void> {
  return (await import('./catalogStorage')).rememberWorkspace(location, name, id, beside);
}

export function locationLabel(location: WorkspaceLocation): string {
  return location.kind === 'cloud' ? 'Joinlet Cloud' : location.kind === 'browser' ? uiText("Neste navegador") : location.kind === 'folder' ? `${location.handle.name}/.arch` : `${location.root}/.arch`;
}

export function showProjects(): void {
  catalogStore.setState({ open: true, error: null });
  void loadCatalog().catch((error) => catalogStore.setState({ error: errorText(error), available: false }));
}

export function showCreateWorkspace(): void {
  catalogStore.setState({ creating: true, error: null });
}

/** Set by boot, which already holds what a project leaves behind: importing it from the storage chunk would cost the first load a file. */
export const catalogHooks: { left?: (id: string) => void } = {};
