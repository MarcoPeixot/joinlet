/** One place that turns a thrown error into what happened and what to do. Raw system text only goes in the detail. */
import { registerTranslations, systemMessage, uiText } from './index';

registerTranslations({
  'Sem conexão com o Joinlet. Confira a internet (ou se o app local está rodando) e tente de novo.': 'Could not reach Joinlet. Check your internet connection (or that the local app is running) and try again.',
  'Sem permissão para a pasta. Clique no ícone ao lado do endereço, libere a edição de arquivos e tente de novo.': 'No permission for this folder. Click the icon next to the address, allow file editing and try again.',
  'O computador não deixa ler ou gravar nesta pasta. Confira as permissões dela no sistema e tente de novo.': 'The computer does not allow reading or writing this folder. Check its permissions in the system and try again.',
  'A pasta não foi encontrada. Ela pode ter sido movida ou apagada: escolha a pasta de novo.': 'The folder was not found. It may have been moved or deleted: choose the folder again.',
  'Não há espaço para gravar neste navegador ou computador. Libere espaço e tente de novo.': 'There is no space left to save in this browser or computer. Free up space and try again.',
  'O Git recusou a operação. Confira a branch, o repositório remoto e o seu acesso, e tente de novo.': 'Git refused the operation. Check the branch, the remote repository and your access, then try again.',
  'Algo deu errado. Tente de novo; se continuar, peça ajuda e envie o detalhe técnico.': 'Something went wrong. Try again; if it keeps happening, ask for help and send the technical detail.',
  'Detalhe técnico': 'Technical detail',
});

/** Separates the sentence from the technical detail inside one string; `ErrorText` shows the detail collapsed. */
export const DETAIL = '\u001f';

const NETWORK = /Failed to fetch|NetworkError when|^Load failed$|fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT/i;
const GIT = /^(fatal|error):|no git remotes|^git [\w-]+ (falhou|failed)/im;
const SYSTEM = /^E[A-Z]{3,}\b|\b(EACCES|EPERM|ENOENT|EISDIR|ENOSPC|EROFS)\b/;
const BUGS = ['TypeError', 'ReferenceError', 'RangeError', 'SyntaxError'];
const FOLDER: Record<string, string> = {
  NotAllowedError: 'Sem permissão para a pasta. Clique no ícone ao lado do endereço, libere a edição de arquivos e tente de novo.',
  SecurityError: 'Sem permissão para a pasta. Clique no ícone ao lado do endereço, libere a edição de arquivos e tente de novo.',
  NotReadableError: 'O computador não deixa ler ou gravar nesta pasta. Confira as permissões dela no sistema e tente de novo.',
  NoModificationAllowedError: 'O computador não deixa ler ou gravar nesta pasta. Confira as permissões dela no sistema e tente de novo.',
  InvalidModificationError: 'O computador não deixa ler ou gravar nesta pasta. Confira as permissões dela no sistema e tente de novo.',
  NotFoundError: 'A pasta não foi encontrada. Ela pode ter sido movida ou apagada: escolha a pasta de novo.',
  QuotaExceededError: 'Não há espaço para gravar neste navegador ou computador. Libere espaço e tente de novo.',
};

/** Our own messages (and the server's) pass through `systemMessage`; anything the system wrote is replaced. */
export function errorText(cause: unknown): string {
  const name = (cause as { name?: string } | null)?.name ?? '';
  const raw = cause instanceof Error || (cause as { message?: unknown } | null)?.message !== undefined ? String((cause as Error).message) : String(cause ?? '');
  const because = (sentence: string) => `${uiText(sentence)}${DETAIL}${name && name !== 'Error' ? `${name}: ` : ''}${raw}`;
  if (NETWORK.test(raw)) return because('Sem conexão com o Joinlet. Confira a internet (ou se o app local está rodando) e tente de novo.');
  const folder = Object.hasOwn(FOLDER, name) ? FOLDER[name] : undefined;
  if (folder) return because(folder);
  if (GIT.test(raw)) return because('O Git recusou a operação. Confira a branch, o repositório remoto e o seu acesso, e tente de novo.');
  if (!raw || raw === 'undefined' || BUGS.includes(name) || SYSTEM.test(raw) || (typeof DOMException !== 'undefined' && cause instanceof DOMException)) return because('Algo deu errado. Tente de novo; se continuar, peça ajuda e envie o detalhe técnico.');
  return systemMessage(raw);
}
