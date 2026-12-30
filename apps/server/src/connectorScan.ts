import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isSyncedPath } from './collaborationHttp';
import { say } from './terminal';

/** The most one file may weigh: what the Joinlet accepts (`hostedStore.ts`). */
const MAX_FILE = 1_000_000;
export type Reason = 'unreadable' | 'large' | 'name' | 'link';
/** What editors and systems leave around, and Joinlet's own files that stay on the computer: said to nobody. */
const SILENT = /(^|\/)(Thumbs\.db|desktop\.ini|Icon\r|4913|#[^/]*#)$|(~|\.tmp|\.swp|\.swo|___jb_(tmp|old)___)$|^(cloud|agent)\.json$/;
const denied = (error: unknown) => ['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '');

export interface ArchScan {
  /** Path → text of every file that goes to the Joinlet. */
  texts: Map<string, string>;
  /** Files (and whole folders) that stay out, and why. They exist: none of them was deleted. */
  leftOut: Map<string, Reason>;
  isLeftOut(path: string): boolean;
}

/** Reads `.arch` for sending: one bad file never stops the others. */
export async function scanArch(arch: string): Promise<ArchScan> {
  const texts = new Map<string, string>(), leftOut = new Map<string, Reason>();
  const visit = async (relative: string): Promise<void> => {
    const entries = await readdir(join(arch, relative), { withFileTypes: true }).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      if (!relative || !denied(error)) throw error;
      leftOut.set(relative, 'unreadable');
      return [];
    });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { await visit(path); continue; }
      if (SILENT.test(path)) continue;
      if (entry.isSymbolicLink()) { leftOut.set(path, 'link'); continue; }
      if (!entry.isFile()) continue;
      if (!isSyncedPath(path)) { leftOut.set(path, 'name'); continue; }
      try {
        if ((await lstat(join(arch, path))).size > MAX_FILE) leftOut.set(path, 'large');
        else texts.set(path, await readFile(join(arch, path), 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') leftOut.set(path, 'unreadable');
      }
    }
  };
  await visit('');
  const isLeftOut = (path: string) => path.split('/').some((_, index, parts) => leftOut.has(parts.slice(0, index + 1).join('/')));
  return { texts, leftOut, isLeftOut };
}

/** The web app translates these (`repositoryMessages.ts`). */
const PENDING: Record<Reason, string> = {
  unreadable: 'Left out, no permission to read it: ',
  large: 'Left out, larger than 1 MB: ',
  name: 'Left out, Joinlet does not use this name: ',
  link: 'Left out, it is a symbolic link: ',
};
/**
 * The connector's list for the same `pending` the analysis uses, bounded so that the status stays far from the
 * 2 MB the Joinlet accepts, however many files there are.
 */
export function pendingList(leftOut: Map<string, Reason>, analysis: string[]): string[] {
  const mine = [...leftOut].slice(0, 100).map(([path, reason]) => PENDING[reason] + path.slice(0, 300));
  if (leftOut.size > 100) mine.push(`Left out, more files not listed here: ${leftOut.size - 100}`);
  // A file named above is not also "listed without content".
  const rest = analysis.filter((line) => !(line.startsWith('Listed item without content: ') && leftOut.has(line.slice('Listed item without content: '.length))));
  return [...mine, ...rest.slice(0, 400).map((line) => line.slice(0, 500))];
}

export function terminalLine(path: string, reason: Reason): string {
  const name = `.arch/${path}`;
  if (reason === 'unreadable') return say(`Ficou de fora: ${name} (sem permissão de leitura). Libere a leitura dele.`, `Left out: ${name} (no permission to read it). Allow reading it.`);
  if (reason === 'large') return say(`Ficou de fora: ${name} (maior que 1 MB). Divida o arquivo ou tire-o da .arch.`, `Left out: ${name} (larger than 1 MB). Split it or move it out of .arch.`);
  if (reason === 'link') return say(`Ficou de fora: ${name} (é um link simbólico). Troque o link por uma cópia do arquivo.`, `Left out: ${name} (it is a symbolic link). Replace the link with a copy of the file.`);
  return say(`Ficou de fora: ${name} (nome que o Joinlet não usa). Use letras sem acento, números, "-" e "_".`, `Left out: ${name} (a name Joinlet does not use). Use unaccented letters, numbers, "-" and "_".`);
}
