import { readdir } from 'node:fs/promises';

/** Terminal text: Portuguese, like the rest of the CLI, unless this terminal is set to English. */
export const say = (pt: string, en: string) => /^en/i.test(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '') ? en : pt;

export const NO_CODE = () => say('Pasta sem código para ler: ela está vazia ou é ignorada pelo Git. Abra a pasta que tem o código, ou tire-a do .gitignore.',
  'There is no code to read in this folder: it is empty or ignored by Git. Open the folder that has the code, or remove it from .gitignore.');

/** Why `dir` cannot be used as a project folder, in words; `null` when it can. */
export async function folderProblem(dir: string): Promise<string | null> {
  try { await readdir(dir); return null; }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return say(`A pasta ${dir} não existe. Confira o caminho e rode o comando de novo.`, `The folder ${dir} does not exist. Check the path and run the command again.`);
    if (code === 'ENOTDIR') return say(`${dir} não é uma pasta. Informe a pasta do projeto.`, `${dir} is not a folder. Point to the project folder.`);
    if (code === 'EACCES' || code === 'EPERM') return say(`Sem permissão para ler a pasta ${dir}. Libere a leitura dela e rode o comando de novo.`, `No permission to read the folder ${dir}. Allow reading it and run the command again.`);
    return say(`Não foi possível abrir a pasta ${dir} (${code}).`, `The folder ${dir} could not be opened (${code}).`);
  }
}
