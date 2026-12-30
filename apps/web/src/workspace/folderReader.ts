import ignore from 'ignore';
import type { RepositoryEntry, RepositoryReader } from '@strukt/workspace/repository-contracts';
import { digest, sourcePath, sourceText } from '@strukt/workspace/repository-rules';
import type { DirHandleLike, FileHandleLike } from './folder';

/** A picked folder as the analysis reads it: the same exclusions and `.gitignore` rules as the local connector. */
export function folderReader(root: DirHandleLike): RepositoryReader & { unreadable: string[] } {
  const files = new Map<string, FileHandleLike>();
  let entries: RepositoryEntry[] = [];
  const unreadable: string[] = [];
  return {
    unreadable,
    async list() {
      unreadable.length = 0;
      files.clear();
      entries = [];
      const rules: { base: string; rule: ReturnType<typeof ignore> }[] = [];
      const ignored = (path: string, directory: boolean) => {
        let result = false;
        for (const { base, rule } of rules) {
          if (!path.startsWith(base)) continue;
          const match = rule.test(path.slice(base.length) + (directory ? '/' : ''));
          if (match.ignored) result = true; else if (match.unignored) result = false;
        }
        return result;
      };
      let visited = 0;
      const walk = async (dir: DirHandleLike, base: string) => {
        const own = await dir.getFileHandle('.gitignore').then(async (file) => (await file.getFile()).text(), () => null);
        const depth = rules.length;
        if (own !== null) rules.push({ base, rule: ignore().add(own) });
        for await (const child of dir.values()) {
          if (++visited > 100_000) throw new Error('Repository inventory limit reached. Narrow the selected directory.');
          const path = base + child.name;
          if (!sourcePath(path) || ignored(path, child.kind === 'directory')) continue;
          // What the system will not let us read is reported; the rest of the project is still analyzed.
          try {
            if (child.kind === 'directory') await walk(child, path + '/');
            else {
              const file = await child.getFile();
              files.set(path, child);
              entries.push({ path, revision: `${file.lastModified}:${file.size}`, bytes: file.size });
            }
          } catch (error) {
            if ((error as Error).message.startsWith('Repository inventory')) throw error;
            rules.length = depth + (own !== null ? 1 : 0);
            unreadable.push(child.kind === 'directory' ? path + '/' : path);
          }
        }
        rules.length = depth;
      };
      await walk(root, '');
      return entries.sort((a, b) => a.path.localeCompare(b.path));
    },
    async revision() {
      return digest(entries.map((entry) => `${entry.path}:${entry.revision}`).join('\n'));
    },
    async read(path) {
      const file = await files.get(path)?.getFile();
      return !file || (file.size ?? 0) > 2_000_000 ? null : sourceText(await file.text());
    },
  };
}
