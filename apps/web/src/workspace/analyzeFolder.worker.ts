/** Runs the repository analysis off the main thread: the picked folder never leaves the computer. */
import { createMemoryAdapter } from '@strukt/workspace';
import { RepositoryEngine } from '@strukt/workspace/repository';
import type { RepositoryLocale, RepositoryStatus } from '@strukt/workspace/repository-contracts';
import { originUrl, remoteIdentity } from '@strukt/workspace/repository-remote';
import type { FileMutation } from '@strukt/workspace/repository-transaction';
import type { DirHandleLike } from './folder';
import { folderReader } from './folderReader';

/** `current`: what the open workspace holds. `seed`: the folder's own `.arch`, to start from instead. `gitConfig`: the text of its `.git/config`. */
export interface AnalyzeRequest { folder: DirHandleLike; current: Record<string, string>; seed: Record<string, string> | null; name: string; locale: RepositoryLocale; gitConfig: string }
export type AnalyzeProgress = { phase: RepositoryStatus['phase'] | 'save'; completed: number; total: number };
export type AnalyzeReply = { changes: FileMutation[]; files: number; unreadable: string[] } | { error: string; name: string };
export type AnalyzeMessage = AnalyzeReply | { progress: AnalyzeProgress };

self.onmessage = async ({ data }: MessageEvent<AnalyzeRequest>) => {
  let reply: AnalyzeReply;
  try {
    const storage = createMemoryAdapter(data.seed ?? data.current);
    const reader = folderReader(data.folder);
    const result = await new RepositoryEngine(reader, storage).run({ name: data.name, locale: data.locale, progress: ({ phase, completed, total }) => self.postMessage({ progress: { phase, completed, total } }) });
    // Which repository drew this workspace: `joinlet connect` in a clone of it later offers this same workspace.
    const config = await storage.read('repository.json'), remote = await remoteIdentity(originUrl(data.gitConfig) ?? '');
    if (config) await storage.write('repository.json', JSON.stringify({ ...JSON.parse(config), folder: data.folder.name, ...(remote ? { remote } : {}) }, null, 2) + '\n');
    const changes: FileMutation[] = [];
    for (const path of await storage.list()) {
      const text = await storage.read(path);
      if (text !== null && text !== data.current[path]) changes.push({ path, text, expected: data.current[path] ?? null });
    }
    reply = { files: result.status.total, changes, unreadable: [...reader.unreadable] };
  } catch (error) {
    reply = { error: error instanceof Error ? error.message : String(error), name: error instanceof Error ? error.name : '' };
  }
  self.postMessage(reply);
};
