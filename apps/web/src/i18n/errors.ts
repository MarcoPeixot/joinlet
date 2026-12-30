/** One place that turns a thrown error into what happened and what to do. Raw system text only goes in the detail. */
import { registerTranslations, systemMessage, uiText } from './index';

registerTranslations({
  'Sem conexão com o Joinlet. Confira a internet (ou se o app local está rodando) e tente de novo.': 'Could not reach Joinlet. Check your internet connection (or that the local app is running) and try again.',
  'Sem permissão para a pasta. Clique no ícone ao lado do endereço, libere a edição de arquivos e tente de novo.': 'No permission for this folder. Click the icon next to the address, allow file editing and try again.',
  'O computador não deixa ler ou gravar nesta pasta. Confira as permissões dela no sistema e tente de novo.': 'The computer does not allow reading or writing this folder. Check its permissions in the system and try again.',
  'A pasta não foi encontrada. Ela pode ter sido movida ou apagada: escolha a pasta de novo.': 'The folder was not found. It may have been moved or deleted: choose the folder again.',
  'Não há espaço para gravar neste navegador ou computador. Libere espaço e tente de novo.': 'There is no space left to save in this browser or computer. Free up space and try again.',
  'O Git recusou a operação. O motivo está no detalhe técnico.': 'Git refused the operation. The reason is in the technical detail.',
  'Essa branch já está aberta em outro worktree. Troque de branch por lá ou escolha outra aqui.': 'That branch is already open in another worktree. Switch branches there or pick another one here.',
  'Ficou um bloqueio do Git no repositório. Feche o que estiver usando o Git, apague o arquivo .git/index.lock e tente de novo.': 'A Git lock was left in the repository. Close whatever is using Git, delete the .git/index.lock file and try again.',
  'O Git não conseguiu listar os arquivos do repositório, que pode ser grande demais. Escolha uma pasta menor.': 'Git could not list the repository files; it may be too large. Choose a smaller folder.',
  'Algo deu errado. Tente de novo; se continuar, peça ajuda e envie o detalhe técnico.': 'Something went wrong. Try again; if it keeps happening, ask for help and send the technical detail.',
  'O servidor respondeu algo inesperado. Tente de novo.': 'The server sent an unexpected response. Try again.',
  'Detalhe técnico': 'Technical detail',
});

/** Separates the sentence from the technical detail inside one string; `ErrorText` shows the detail collapsed. */
export const DETAIL = '\u001f';

const NETWORK = /Failed to fetch|NetworkError when|^Load failed$|fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT/i;
/** An answer that is not the JSON expected: the server replied, so it is not the internet. */
const GARBLED = /Failed to execute 'json'|Unexpected end of JSON input|Unexpected token '<'/i;
const GIT = /^(fatal|error):|no git remotes|^git [\w-]+ (falhou|failed)/im;
const WORKTREE = /is already (checked out|used by worktree) at/i;
const INDEX_LOCK = /index\.lock['"]?: File exists/i;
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
  const written = cause instanceof Error || (cause as { message?: unknown } | null)?.message !== undefined ? String((cause as Error).message) : String(cause ?? '');
  // A remote address may carry `user:token@`; it never reaches the screen.
  const raw = written.replace(/(:\/\/)[^/\s'"]+@/g, '$1***@');
  // Already turned into a sentence: a second pass must not wrap it again.
  if (raw.includes(DETAIL)) return raw;
  const because = (sentence: string) => `${uiText(sentence)}${DETAIL}${name && name !== 'Error' ? `${name}: ` : ''}${raw}`;
  if (NETWORK.test(raw)) return because('Sem conexão com o Joinlet. Confira a internet (ou se o app local está rodando) e tente de novo.');
  // Each engine words a cut JSON body differently; the name is what they share.
  if (GARBLED.test(raw) || (name === 'SyntaxError' && /JSON|expected pattern/i.test(raw))) return because('O servidor respondeu algo inesperado. Tente de novo.');
  // A deadline that already says what happened (see workspace/remote.ts).
  if (name === 'TimeoutError' && raw === uiText('O servidor demorou a responder. Nada foi perdido: o Joinlet tenta de novo.')) return raw;
  const folder = Object.hasOwn(FOLDER, name) ? FOLDER[name] : undefined;
  if (folder) return because(folder);
  // Our own message, although it starts like a Git one.
  if (raw.startsWith('Git inventory failed')) return uiText('O Git não conseguiu listar os arquivos do repositório, que pode ser grande demais. Escolha uma pasta menor.');
  if (WORKTREE.test(raw)) return because('Essa branch já está aberta em outro worktree. Troque de branch por lá ou escolha outra aqui.');
  if (INDEX_LOCK.test(raw)) return because('Ficou um bloqueio do Git no repositório. Feche o que estiver usando o Git, apague o arquivo .git/index.lock e tente de novo.');
  if (GIT.test(raw)) return because('O Git recusou a operação. O motivo está no detalhe técnico.');
  // Our own sentence that names the system code, e.g. "… (EACCES)."
  if (/\((E[A-Z]+|erro de acesso)\)\.$/.test(raw)) return systemMessage(raw);
  if (!raw || raw === 'undefined' || BUGS.includes(name) || SYSTEM.test(raw) || (typeof DOMException !== 'undefined' && cause instanceof DOMException)) return because('Algo deu errado. Tente de novo; se continuar, peça ajuda e envie o detalhe técnico.');
  return systemMessage(raw);
}
