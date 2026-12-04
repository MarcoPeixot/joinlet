import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

export interface ProjectSdkState {
  open: boolean;
  root: string | null;
  name: string;
  initialized: boolean;
  diagramCount: number;
}

export const projectSdkStore = createStore<ProjectSdkState>()(() => ({
  open: false,
  root: null,
  name: '',
  initialized: false,
  diagramCount: 0,
}));

export function useProjectSdk<T>(selector: (state: ProjectSdkState) => T): T {
  return useStore(projectSdkStore, selector);
}

export function openProjectSdk(info: Omit<ProjectSdkState, 'open'>): void {
  projectSdkStore.setState({ ...info, open: true });
}

export function closeProjectSdk(): void {
  projectSdkStore.setState({ open: false });
}
