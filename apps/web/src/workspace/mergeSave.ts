import { mergeSavedFile } from '@strukt/workspace/collaboration';

/** Puts what changed here on top of the disk's text; a file that cannot be read as one is overwritten, as before. */
export async function mergeSave(path: string, base: string, mine: string, theirs: string, known: (path: string) => string | undefined): Promise<string> {
  try {
    return mergeSavedFile(path, base, mine, theirs, known(path.replace('.layout.json', '.strukt.json')) ?? null);
  } catch (error) {
    console.warn(error);
    return mine;
  }
}
