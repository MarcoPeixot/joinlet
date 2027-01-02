import type { RepositoryReader, RepositoryAnalyzer } from '@strukt/workspace/repository-contracts';
import { isAbsolute } from 'node:path';
import { writeBatch } from '@strukt/workspace/repository-transaction';
import { writeGeneratedContext } from '@strukt/workspace/context-storage';
import { own } from '@strukt/core';
import { loadWorkspace, workspaceFiles } from '@strukt/workspace';
import type { StorageAdapter, WorkspaceData } from '@strukt/workspace';
import { openWorkspaceAt, writeWorkspace } from '@strukt/workspace/fs';

/** The open workspace and the storage it came from; every write goes through `save`. */
export interface McpWorkspace {
  root: string;
  archDir: string;
  adapter: StorageAdapter;
  data: WorkspaceData;
  warnings: string[];
  disk: Record<string, string | null>;
  /** Set by the HTTP server (never by stdio): reports events worth a webhook (a version saved by an agent, a PR opened). */
  notify?: (event: McpEvent) => void;
  repositoryReader?: RepositoryReader;
  /** Who is calling, when the host knows: what one agent read does not speak for another. */
  agent?: string;
  /** Account and workspace, when the host serves more than one: part of the key of what was read. */
  scope?: string;
  /** Holds a live item still before it is deleted; call the result with whether it was. */
  sealItem?: (kind: 'doc' | 'diagram' | 'sketch', slug: string) => Promise<((deleted: boolean) => Promise<void>) & { live?: Record<string, string> }>;
  listRepositoryFiles?: (options?:Parameters<typeof import('@strukt/workspace/repository-source-access').listRepositoryFiles>[1])=>ReturnType<typeof import('@strukt/workspace/repository-source-access').listRepositoryFiles>;
  readRepositorySource?: (path:string,start?:number,count?:number,revision?:string)=>ReturnType<typeof import('@strukt/workspace/repository-source-access').readRepositorySource>;
  inspectRepository?: () => Promise<unknown>;
  repositoryAnalyzer?: RepositoryAnalyzer;
  requestRepositorySync?: () => Promise<unknown>;
  onSaved?: (paths: string[]) => Promise<void>;
  /** What to tell the agent when there is no workspace to reload, instead of the default. */
  missing?: string;
}

/** Whether this session can reach the repository's code: without it the source tools only answer errors. */
export const hasSource = (ws: McpWorkspace) => isAbsolute(ws.root) || !!(ws.repositoryReader || ws.listRepositoryFiles || ws.inspectRepository || ws.requestRepositorySync);

export type McpEvent =
  | { event: 'version'; diagram: string; message: string; author: 'agent' }
  | { event: 'pr'; title: string; url: string; branch?: string };

async function diskFiles(adapter: StorageAdapter, data: WorkspaceData): Promise<Record<string, string | null>> {
  return Object.fromEntries(await Promise.all(Object.keys(workspaceFiles(data)).map(async (path) => [path, await adapter.read(path)] as const)));
}

export async function openMcpWorkspace(start: string): Promise<McpWorkspace | { error: string }> {
  const opened = await openWorkspaceAt(start);
  if (!opened) return { error: `Nenhum workspace do Joinlet encontrado a partir de "${start}" (procurei .arch/strukt.json).` };
  return { root: opened.root, archDir: opened.archDir, adapter: opened.adapter, data: opened.data, warnings: opened.warnings, disk: await diskFiles(opened.adapter, opened.data) };
}

/** The files each reading found. Calls made at the same time share `ws`, so `save` compares with its own reading, not the last one. */
const readings = new WeakMap<WorkspaceData, McpWorkspace['disk']>();

/** Stdio clients stay alive across editor writes; reload before each operation. */
export async function refresh(ws: McpWorkspace): Promise<void> {
  const disk: McpWorkspace['disk'] = {};
  // Kept as it is read: reading again afterwards, `save` would write over what changed in between.
  const loaded = await loadWorkspace(ws.adapter, async (path) => disk[path] = await ws.adapter.read(path));
  if (!loaded) throw new Error(ws.missing ?? 'O workspace não existe mais no disco.');
  ws.data = loaded.data;
  ws.warnings = loaded.warnings;
  readings.set(loaded.data, disk);
}

export async function flush(ws: McpWorkspace): Promise<void> {
  await (ws.adapter as StorageAdapter & { flush?: () => Promise<unknown> }).flush?.();
}

/** Writes the generated context files (changed only) and removes the ones the workspace no longer generates. */
export async function writeContext(ws: McpWorkspace, before: WorkspaceData, commit = true): Promise<string[]> {
  const touched = await writeGeneratedContext(ws.adapter, ws.data);
  if (commit) await flush(ws);
  return touched;
}

/**
 * Saves `before` → `ws.data` the way the app does (only changed files), and refreshes `.arch/context/`
 * when it already existed before the write. Returns the touched paths. Calls `stored` once no later error undoes it.
 */
export async function save(ws: McpWorkspace, before: WorkspaceData, stored?: () => void): Promise<string[]> {
  const disk = readings.get(before) ?? ws.disk;
  const previous = workspaceFiles(before);
  const current = workspaceFiles(ws.data);
  const paths = [...new Set([...Object.keys(previous), ...Object.keys(current)])].filter(path => previous[path] !== current[path]);
  const hadContext = (await ws.adapter.read('context/ARCHITECTURE.md')) !== null;
  await writeBatch(ws.adapter, paths.map(path => ({path, text:current[path] ?? null, expected:disk[path] ?? null})));
  const touched = [...paths];
  stored?.();
  // The change above is stored: a context that cannot be generated must not turn it into an error the agent retries.
  if (hadContext) touched.push(...(await writeContext(ws, before, false).catch(() => [])));
  await flush(ws);
  ws.disk = await diskFiles(ws.adapter, ws.data);
  await ws.onSaved?.(touched);
  return touched.sort();
}

/** Replaces one diagram in the workspace data (never mutates the previous object). */
export function withDiagram(ws: McpWorkspace, slug: string, snapshot: WorkspaceData['diagrams'][string]): void {
  ws.data = { ...ws.data, diagrams: { ...ws.data.diagrams, [slug]: snapshot } };
}

/** A short pt-BR summary of a diagram: components, groups, connections and the first ids. */
export function diagramSummary(slug: string, data: WorkspaceData): string {
  const model = own(data.diagrams, slug)?.model;
  if (!model) return `Diagrama "${slug}": vazio.`;
  const components = model.order.filter((id) => model.elements[id]?.kind === 'node').length;
  const groups = model.order.length - components;
  const names = model.order.slice(0, 12).join(', ');
  return `Diagrama "${slug}": ${components} componente(s), ${groups} grupo(s), ${model.edges.length} conexão(ões). Elementos: ${names}${model.order.length > 12 ? ', …' : ''}`;
}

export { workspaceFiles };
