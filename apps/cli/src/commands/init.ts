import { newWorkspace, workspaceFiles, writeFiles } from '@strukt/workspace';
import { createFsAdapter } from '@strukt/workspace/fs';
import { lstat, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { CliArgs } from '../args';
import type { CliIo } from '../io';
import { runContext } from './context';

/** `joinlet init [--dir <pasta>] [--title <nome>] [--json]` — creates a clean `.arch/` workspace + context. */
export async function runInit(args: CliArgs, io: CliIo): Promise<number> {
  const root = resolve(args.dir);
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(root);
  } catch {
    io.err(`A pasta "${root}" não existe.`);
    return 2;
  }
  if (!info.isDirectory()) {
    io.err(`"${root}" não é uma pasta.`);
    return 2;
  }

  const archDir = join(root, '.arch');
  const manifest = join(archDir, 'strukt.json');
  let existing: Awaited<ReturnType<typeof lstat>> | null = null;
  try { existing = await lstat(archDir); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      io.err(`Não foi possível verificar ${archDir}.`);
      return 2;
    }
  }

  if (existing && !existing.isDirectory()) {
    io.err(`A entrada ${archDir} já existe e não é uma pasta.`);
    return 1;
  }
  const hasManifest = existing ? await stat(manifest).then((s) => s.isFile(), () => false) : false;
  if (existing && !hasManifest) {
    io.err(`A pasta ${archDir} já existe sem strukt.json.`);
    return 1;
  }

  if (hasManifest) {
    if (args.json) io.out(JSON.stringify({ ok: true, root, archDir, initialized: false }));
    else io.out(`Workspace Joinlet já existe em ${archDir}.`);
    return 0;
  }

  const name = args.title?.trim() || basename(root) || 'Projeto';
  const data = newWorkspace(name);
  const temporary = await mkdtemp(join(root, '.arch-joinlet-'));
  try {
    await writeFiles(createFsAdapter(temporary), workspaceFiles(data));
    await rename(temporary, archDir);
  } catch (err) {
    await rm(temporary, { recursive: true, force: true });
    io.err(`Não foi possível criar ${archDir}: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }

  await runContext({ ...args, command: 'context', dir: root, check: false, json: false }, { out: () => {}, err: () => {} });
  if (args.json) io.out(JSON.stringify({ ok: true, root, archDir, name, initialized: true }));
  else io.out(`Workspace Joinlet "${name}" inicializado em ${archDir}.`);
  return 0;
}
