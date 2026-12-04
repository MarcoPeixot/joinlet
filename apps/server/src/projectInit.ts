import { newWorkspace, writeFiles, workspaceFiles } from '@strukt/workspace';
import { createFsAdapter } from '@strukt/workspace/fs';
import { writeContext } from '@strukt/mcp';
import type { McpWorkspace } from '@strukt/mcp';
import type { CommandRunner } from '@strukt/git';
import { execFile } from 'node:child_process';
import { lstat, mkdtemp, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface DirectoryEntry {
  name: string;
  path: string;
  hasArch: boolean;
  hasGit: boolean;
}

export interface DirectoryListing {
  current: string;
  parent: string | null;
  hasArch: boolean;
  hasGit: boolean;
  entries: DirectoryEntry[];
}

export type PickDirectoryResult =
  | { ok: true; dir: string }
  | { ok: false; cancelled?: boolean; unsupported?: boolean; error: string };

export type InitLocalProjectResult =
  | {
      ok: true;
      root: string;
      name: string;
      initialized: boolean;
      isGit: boolean;
      diagramCount: number;
    }
  | { ok: false; error: string };

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

/** Lists readable subdirectories for the server-assisted folder picker fallback. */
export async function listLocalDirectory(rawDir?: string): Promise<{ ok: true; listing: DirectoryListing } | { ok: false; error: string }> {
  const target = rawDir?.trim() ? resolve(rawDir.trim()) : homedir();
  if (!isAbsolute(target)) return { ok: false, error: 'Informe um caminho absoluto.' };
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(target);
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    return { ok: false, error: code === 'ENOENT' ? 'A pasta informada não existe neste computador.' : `Não foi possível abrir a pasta (${code ?? 'erro de acesso'}).` };
  }
  if (!info.isDirectory()) return { ok: false, error: 'O caminho informado não é uma pasta.' };
  let rawEntries;
  try {
    rawEntries = await readdir(target, { withFileTypes: true });
  } catch {
    return { ok: false, error: 'Sem permissão para listar esta pasta.' };
  }
  const dirs = rawEntries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 120);
  const entries = await Promise.all(dirs.map(async (entry): Promise<DirectoryEntry> => {
    const full = join(target, entry.name);
    const [hasArch, hasGit] = await Promise.all([
      exists(join(full, '.arch', 'strukt.json')),
      exists(join(full, '.git')),
    ]);
    return { name: entry.name, path: full, hasArch, hasGit };
  }));
  const [hasArch, hasGit] = await Promise.all([
    exists(join(target, '.arch', 'strukt.json')),
    exists(join(target, '.git')),
  ]);
  const parent = dirname(target);
  return {
    ok: true,
    listing: {
      current: target,
      parent: parent !== target ? parent : null,
      hasArch,
      hasGit,
      entries,
    },
  };
}

/** Opens the host OS native folder picker (no shell interpolation); falls back cleanly when unsupported. */
export async function pickLocalDirectory(
  platform: NodeJS.Platform = process.platform,
  exec: (file: string, args: readonly string[]) => Promise<{ stdout: string }> = (file, args) => execFileAsync(file, [...args], { timeout: 120_000, encoding: 'utf8' }),
): Promise<PickDirectoryResult> {
  try {
    if (platform === 'darwin') {
      const { stdout } = await exec('osascript', ['-e', 'POSIX path of (choose folder with prompt "Escolha a pasta do projeto para o Joinlet")']);
      const dir = stdout.trim().replace(/\/+$/, '') || '/';
      return { ok: true, dir: resolve(dir) };
    }
    if (platform === 'linux') {
      const { stdout } = await exec('zenity', ['--file-selection', '--directory', '--title=Escolha a pasta do projeto para o Joinlet']);
      const dir = stdout.trim();
      return dir ? { ok: true, dir: resolve(dir) } : { ok: false, cancelled: true, error: 'Seleção de pasta cancelada.' };
    }
    if (platform === 'win32') {
      const script = 'Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = "Escolha a pasta do projeto para o Joinlet"; if ($d.ShowDialog() -eq "OK") { Write-Output $d.SelectedPath }';
      const { stdout } = await exec('powershell', ['-NoProfile', '-STA', '-Command', script]);
      const dir = stdout.trim();
      return dir ? { ok: true, dir: resolve(dir) } : { ok: false, cancelled: true, error: 'Seleção de pasta cancelada.' };
    }
    return { ok: false, unsupported: true, error: 'Seletor nativo indisponível neste sistema. Navegue pelas pastas abaixo.' };
  } catch (cause) {
    const err = cause as { code?: string | number; stderr?: string; message?: string };
    const text = `${err.stderr ?? ''} ${err.message ?? ''}`;
    if (err.code === 'ENOENT') {
      return { ok: false, unsupported: true, error: 'Seletor nativo indisponível neste computador. Escolha a pasta pelo navegador abaixo.' };
    }
    if (text.includes('-128') || err.code === 1 || /cancel/i.test(text)) {
      return { ok: false, cancelled: true, error: 'Seleção de pasta cancelada.' };
    }
    return { ok: false, error: 'Não foi possível abrir o seletor de pastas do sistema.' };
  }
}

/**
 * Ensures `<dir>/.arch/strukt.json` exists for a local folder (git OR non-git).
 * Never overwrites an existing workspace; initializes a clean project-named `.arch/` atomically when absent.
 */
export async function initLocalProject(
  dir: string,
  options: { name?: string; runner?: CommandRunner } = {},
): Promise<InitLocalProjectResult> {
  if (!dir.trim() || !isAbsolute(dir)) return { ok: false, error: 'Informe o caminho absoluto da pasta do projeto.' };
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(dir);
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    return { ok: false, error: code === 'ENOENT' ? 'A pasta do projeto não existe neste computador.' : `Não foi possível abrir a pasta do projeto (${code ?? 'erro de acesso'}).` };
  }
  if (!info.isDirectory()) return { ok: false, error: 'O caminho informado não é uma pasta.' };

  let root = resolve(dir);
  let isGit = false;
  if (options.runner) {
    try {
      const gitTop = await options.runner('git', ['rev-parse', '--show-toplevel'], { cwd: root });
      const resolvedGit = gitTop.stdout.trim();
      if (gitTop.code === 0 && isAbsolute(resolvedGit)) {
        isGit = true;
        // Stay in the user-chosen folder if it already has its own .arch/, otherwise prefer git root only if it matches or has .arch/.
        if (resolvedGit === root || await exists(join(resolvedGit, '.arch', 'strukt.json'))) {
          root = resolve(resolvedGit);
        }
      }
    } catch {
      // Non-git folder or git unavailable: proceed cleanly without requiring Git.
    }
  } else {
    isGit = await exists(join(root, '.git'));
  }

  const archDir = join(root, '.arch');
  const manifestPath = join(archDir, 'strukt.json');
  let existingArch: Awaited<ReturnType<typeof lstat>> | null = null;
  try {
    existingArch = await lstat(archDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false, error: 'Não foi possível verificar a pasta .arch/.' };
  }

  if (existingArch && !existingArch.isDirectory()) {
    return { ok: false, error: 'A entrada .arch/ já existe e não é uma pasta.' };
  }

  if (existingArch && await exists(manifestPath)) {
    const adapter = createFsAdapter(archDir);
    const rawManifest = await adapter.read('strukt.json');
    let name = basename(root);
    let diagramCount = 0;
    try {
      const parsed = JSON.parse(rawManifest ?? '{}') as { name?: unknown; diagrams?: unknown };
      if (typeof parsed.name === 'string' && parsed.name.trim()) name = parsed.name.trim();
      if (Array.isArray(parsed.diagrams)) diagramCount = parsed.diagrams.length;
    } catch { /* fallback defaults */ }
    return { ok: true, root, name, initialized: false, isGit, diagramCount };
  }

  if (existingArch) {
    return { ok: false, error: 'A pasta .arch/ já existe sem strukt.json. Confira o conteúdo antes de inicializar.' };
  }

  let detectedName: string | undefined;
  if (!options.name?.trim()) {
    try {
      const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { name?: unknown };
      if (typeof pkg.name === 'string' && pkg.name.trim()) detectedName = pkg.name.replace(/^@[^/]+\//, '').trim();
    } catch { /* fall back to folder name */ }
  }
  const projectName = options.name?.trim() || detectedName || basename(root) || 'Projeto';
  const data = newWorkspace(projectName);
  const files = workspaceFiles(data);
  const temporary = await mkdtemp(join(root, '.arch-joinlet-'));
  try {
    const tempAdapter = createFsAdapter(temporary);
    await writeFiles(tempAdapter, files);
    await rename(temporary, archDir);
  } catch {
    await rm(temporary, { recursive: true, force: true });
    return { ok: false, error: 'Não foi possível inicializar .arch/ nesta pasta.' };
  }

  // Generate initial .arch/context/ right away so agents can read it immediately.
  try {
    const adapter = createFsAdapter(archDir);
    const ws: McpWorkspace = { root, archDir, adapter, data, warnings: [], disk: files };
    await writeContext(ws, data);
  } catch {
    // Non-fatal: .arch/ is already initialized and valid.
  }

  return { ok: true, root, name: projectName, initialized: true, isGit, diagramCount: 0 };
}
