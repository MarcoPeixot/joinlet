import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isSyncedPath } from './collaborationHttp';
import { say } from './terminal';

/** The most one file may weigh: what the Joinlet accepts (`hostedStore.ts`). */
const MAX_FILE = 1_000_000;
export type Reason = 'unreadable' | 'large' | 'name' | 'link' | 'kept';
/** A document as last sent: its file identity, a digest of its text and, once renamed out, the name it went to. */
export type Sent = [string, string, string?];
export const digest = (text: string) => createHash('sha1').update(text).digest('hex');
/** What editors and systems leave around, and Joinlet's own files that stay on the computer: said to nobody. */
const SILENT = /(^|\/)(Thumbs\.db|desktop\.ini|Icon\r|4913|#[^/]*#)$|(~|\.tmp|\.swp|\.swo|___jb_(tmp|old)___)$|^(cloud|agent)\.json$/;
const denied = (error: unknown) => ['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '');

export interface ArchScan {
  /** Path → text of every file that goes to the Joinlet. */
  texts: Map<string, string>;
  /** Files (and whole folders) that stay out, and why. They exist: none of them was deleted. */
  leftOut: Map<string, Reason>;
  isLeftOut(path: string): boolean;
  /** Inode and birth time: Linux gives the inode of a deleted file to the next one created. */
  inodes: Map<string, string>;
}

/** Reads `.arch` for sending: one bad file never stops the others. */
export async function scanArch(arch: string): Promise<ArchScan> {
  const texts = new Map<string, string>(), leftOut = new Map<string, Reason>(), inodes = new Map<string, string>();
  const visit = async (relative: string): Promise<void> => {
    const entries = await readdir(join(arch, relative), { withFileTypes: true }).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      if (!denied(error)) throw error;
      // The empty path is `.arch` itself.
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
      try {
        const info = await lstat(join(arch, path));
        inodes.set(path, `${info.ino}:${info.birthtimeMs}`);
        if (!isSyncedPath(path)) leftOut.set(path, 'name');
        else if (info.size > MAX_FILE) leftOut.set(path, 'large');
        else texts.set(path, await readFile(join(arch, path), 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') leftOut.set(path, 'unreadable');
      }
    }
  };
  await visit('');
  const isLeftOut = (path: string) => leftOut.has('') || path.split('/').some((_, index, parts) => leftOut.has(parts.slice(0, index + 1).join('/')));
  return { texts, leftOut, isLeftOut, inodes };
}

/**
 * The documents sent before that are gone only because they were renamed to a name, or are now a size, that stays
 * out: the same file, or the same text, turned up among the files left out. They were not deleted. The new name is
 * then followed while it stays out: an editor that saves through a temporary file changes both file and text.
 * shortcut: a rename and such a save both made while the connector is off leave nothing to match; it reads as deleted.
 */
export async function renamedOut(arch: string, scan: ArchScan, sent: Iterable<string>, known: Map<string, Sent>): Promise<string[]> {
  const gone = [...sent].filter((path) => known.has(path) && !scan.texts.has(path) && !scan.isLeftOut(path));
  if (!gone.length) return [];
  const out = [...scan.leftOut].filter(([, reason]) => reason === 'name' || reason === 'large'), texts = new Map<string, string>();
  for (const [path, reason] of out) if (reason === 'name') await readFile(join(arch, path), 'utf8').then((text) => { if (text.length <= MAX_FILE) texts.set(path, digest(text)); }, () => {});
  return gone.filter((path) => {
    const [file, text, followed] = known.get(path)!;
    const now = followed && scan.leftOut.has(followed) ? followed
      : out.find(([other]) => scan.inodes.get(other) === file || texts.get(other) === text)?.[0];
    if (now === undefined) return false;
    known.set(path, [scan.inodes.get(now) ?? file, texts.get(now) ?? text, now]);
    return true;
  });
}

/** The web app translates these (`repositoryMessages.ts`). */
const PENDING: Record<Reason, string> = {
  unreadable: 'Left out, no permission to read it: ',
  large: 'Left out, larger than 1 MB: ',
  name: 'Left out, Joinlet does not use this name: ',
  link: 'Left out, it is a symbolic link: ',
  kept: 'Kept in Joinlet, renamed to a file left out: ',
};
/**
 * The connector's list for the same `pending` the analysis uses, bounded so that the status stays far from the
 * 2 MB the Joinlet accepts, however many files there are.
 */
export function pendingList(leftOut: Map<string, Reason>, analysis: string[]): string[] {
  const mine = [...leftOut].slice(0, 100).map(([path, reason]) => PENDING[reason] + (path.slice(0, 300) || '.arch'));
  if (leftOut.size > 100) mine.push(`Left out, more files not listed here: ${leftOut.size - 100}`);
  // A file named above is not also "listed without content".
  const rest = analysis.filter((line) => !(line.startsWith('Listed item without content: ') && leftOut.has(line.slice('Listed item without content: '.length))));
  return [...mine, ...rest.slice(0, 400).map((line) => line.slice(0, 500))];
}

export function terminalLine(path: string, reason: Reason): string {
  const name = `.arch/${path}`;
  if (reason === 'unreadable') return say(`Ficou de fora: ${name} (sem permissão de leitura). Libere a leitura dele.`, `Left out: ${name} (no permission to read it). Allow reading it.`);
  if (reason === 'large') return say(`Ficou de fora: ${name} (maior que 1 MB). Divida o arquivo ou tire-o da .arch.`, `Left out: ${name} (larger than 1 MB). Split it or move it out of .arch.`);
  if (reason === 'kept') return say(`Mantido no Joinlet: ${name} virou um arquivo que ficou de fora. Dê a ele um nome aceito (ou volte o antigo), ou apague-o para excluir.`, `Kept in Joinlet: ${name} became a file left out. Give it an accepted name (or the old one back), or delete it to remove the document.`);
  if (reason === 'link') return say(`Ficou de fora: ${name} (é um link simbólico). Troque o link por uma cópia do arquivo.`, `Left out: ${name} (it is a symbolic link). Replace the link with a copy of the file.`);
  return say(`Ficou de fora: ${name} (nome que o Joinlet não usa). Use letras sem acento, números, "-" e "_".`, `Left out: ${name} (a name Joinlet does not use). Use unaccented letters, numbers, "-" and "_".`);
}
