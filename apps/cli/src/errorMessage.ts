/** What the terminal shows when a command throws: what happened and what to do, in the terminal's language. */
const say = (pt: string, en: string) => /^en/i.test(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '') ? en : pt;

export function errorMessage(error: unknown): string {
  const { code, path, name, message } = (error ?? {}) as NodeJS.ErrnoException;
  // A remote address may carry `user:token@`; it never reaches the screen.
  const raw = (typeof message === 'string' ? message : String(error)).replace(/(:\/\/)[^/\s'"]+@/g, '$1***@');
  const at = path ? ` "${path}"` : '';
  const detail = `\n${say('Detalhe técnico', 'Technical detail')}: ${raw}`;
  if (code === 'ENOENT' && path) return say(`O caminho${at} não existe. Confira o caminho e rode o comando de novo.`, `The path${at} does not exist. Check it and run the command again.`) + detail;
  if (code === 'EACCES' || code === 'EPERM') return say(`Sem permissão para acessar${at || ' o arquivo'}. Libere o acesso e rode o comando de novo.`, `No permission to access${at || ' the file'}. Allow access and run the command again.`) + detail;
  if (code === 'ENOSPC') return say('Não há espaço em disco. Libere espaço e rode o comando de novo.', 'The disk is full. Free up space and run the command again.') + detail;
  if (code === 'EROFS') return say(`A pasta${at} é somente leitura. Use uma pasta onde você possa gravar.`, `The folder${at} is read-only. Use a folder you can write to.`) + detail;
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|Unable to connect/i.test(`${code} ${raw}`)) return say('Sem conexão. Confira a internet e rode o comando de novo.', 'No connection. Check your internet and run the command again.') + detail;
  if (/^(fatal|error):|no git remotes/im.test(raw)) return say('O Git recusou a operação. O motivo está no detalhe técnico.', 'Git refused the operation. The reason is in the technical detail.') + detail;
  if (!(error instanceof Error) || code || ['TypeError', 'ReferenceError', 'RangeError', 'SyntaxError'].includes(name)) return say('Algo deu errado. Rode o comando de novo; se continuar, peça ajuda e envie o detalhe técnico.', 'Something went wrong. Run the command again; if it keeps happening, ask for help and send the technical detail.') + detail;
  // Messages written by Joinlet itself are already sentences.
  return `${say('Erro', 'Error')}: ${raw}`;
}
