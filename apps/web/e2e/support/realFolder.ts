import type { Page } from '@playwright/test';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** A directory picker over the real folder on disk (methods on the prototype, so the handle can be stored). */
export async function realFolder(page: Page, root: string) {
  await page.exposeFunction('__fs', async (op: string, path: string, data?: string) => {
    const full = join(root, path);
    try {
      if (op === 'read') return { text: await readFile(full, 'utf8'), lastModified: Math.round((await stat(full)).mtimeMs) };
      // The browser swaps the whole file in at close(): a reader never finds it empty or half written.
      if (op === 'write') { await writeFile(`${full}.swap`, data!); return await rename(`${full}.swap`, full); }
      if (op === 'kind') return void await stat(full);
      if (op === 'mkdir') return void await mkdir(full, { recursive: true });
      if (op === 'rm') return await rm(full);
      return (await readdir(full, { withFileTypes: true })).filter((entry) => !entry.name.endsWith('.swap')).map((entry) => [entry.name, entry.isDirectory()]);
    } catch (error) { if ((error as { code?: string }).code === 'ENOENT') return 'ENOENT'; throw error; }
  });
  await page.addInitScript(() => {
    const call = async (...args: unknown[]) => { const result = await (window as never as { __fs(...a: unknown[]): Promise<unknown> }).__fs(...args); if (result === 'ENOENT') throw new DOMException('x', 'NotFoundError'); return result as never; };
    class FileHandle { kind = 'file'; constructor(public path: string, public name: string) {}
      async getFile() { const file: { text: string; lastModified: number } = await call('read', this.path); return { text: async () => file.text, lastModified: file.lastModified, size: file.text.length }; }
      async createWritable() { let text = ''; const path = this.path; return { write: async (data: string) => { text = data; }, close: async () => { await call('write', path, text); } }; } }
    class Dir { kind = 'directory'; constructor(public path: string, public name: string) {}
      async getDirectoryHandle(name: string, options?: { create?: boolean }) { const path = `${this.path}${name}`; await call(options?.create ? 'mkdir' : 'kind', path); return new Dir(`${path}/`, name); }
      async getFileHandle(name: string, options?: { create?: boolean }) { const path = `${this.path}${name}`; if (!options?.create) await call('kind', path); return new FileHandle(path, name); }
      async removeEntry(name: string) { await call('rm', `${this.path}${name}`); }
      async *values() { for (const [name, isDir] of await call('list', this.path || '.') as [string, boolean][]) yield isDir ? new Dir(`${this.path}${name}/`, name) : new FileHandle(`${this.path}${name}`, name); } }
    Object.assign(window, { showDirectoryPicker: async () => new Dir('', 'repo') });
  });
}
