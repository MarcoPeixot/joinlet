/** Runs the repository analysis off the main thread: the picked folder never leaves the computer. */
import { createMemoryAdapter } from '@strukt/workspace';
import { RepositoryEngine } from '@strukt/workspace/repository';
import type { RepositoryLocale, RepositoryStatus } from '@strukt/workspace/repository-contracts';
import type { FileMutation } from '@strukt/workspace/repository-transaction';
import type { DirHandleLike } from './folder';
import { folderReader } from './folderReader';

/** `current`: what the open workspace holds. `seed`: the folder's own `.arch`, to start from instead. */
export interface AnalyzeRequest { folder: DirHandleLike; current: Record<string, string>; seed: Record<string, string> | null; name: string; locale: RepositoryLocale }
export type AnalyzeProgress = { phase: RepositoryStatus['phase'] | 'save'; completed: number; total: number };
export type AnalyzeReply = { changes: FileMutation[]; files: number } | { error: string };
export type AnalyzeMessage = AnalyzeReply | { progress: AnalyzeProgress };

self.onmessage = async ({ data }: MessageEvent<AnalyzeRequest>) => {
  let reply: AnalyzeReply;
  try {
    const storage = createMemoryAdapter(data.seed ?? data.current);
    const result = await new RepositoryEngine(folderReader(data.folder), storage).run({ name: data.name, locale: data.locale, progress: ({ phase, completed, total }) => self.postMessage({ progress: { phase, completed, total } }) });
    const changes: FileMutation[] = [];
    for (const path of await storage.list()) {
      const text = await storage.read(path);
      if (text !== null && text !== data.current[path]) changes.push({ path, text, expected: data.current[path] ?? null });
    }
    reply = { files: result.status.total, changes };
  } catch (error) {
    reply = { error: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(reply);
};
