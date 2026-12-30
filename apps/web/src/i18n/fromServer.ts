/** Loaded, with the catalog, only when a server has something to say (see `fromServer` in ./index). */
import { getLocale, systemMessage, uiText } from './index';
import english from './en.json';
import { DETAIL, errorText } from './errors';
import { translateServerMessage } from './serverMessages';

export { translateServerMessage };

const PORTUGUESE = /[ãõáéíóúâêôàç]|\b(os?|de|da|em|na|para|que|uma?|com|sem|seu|sua|este|esta|esse|essa|já|não|ao|pelo|pela|tente|informe|mais)\b/i;
const ENGLISH = /\b(the|is|not|found|failed|invalid|cannot|could|must|with|for|request|error|unauthorized|forbidden|denied|exceeded|refused|overloaded|bad)\b/i;
/** Hosts, paths and e-mails: "github.com" is not the Portuguese "com". */
const ADDRESS = /\S*\w[./@]\w\S*/g;
/** Codes, markup, JSON and stack lines: nothing a person can act on. */
const MACHINE = /^\s*[[{<]|^\S*[_:]\S*$|\n\s+at /;

/** When in doubt it reads: another language with advice beats "something went wrong" without it. */
function readable(written: string): boolean {
  if (MACHINE.test(written)) return false;
  const words = written.replace(ADDRESS, ' ');
  return getLocale() === 'en' ? !PORTUGUESE.test(words) : PORTUGUESE.test(words) || !ENGLISH.test(words);
}

/** A wording we know, in the person's language; an unknown one as written if they can read it, else only as the collapsed detail. */
export function serverText(written: string): string {
  const known = translateServerMessage(written, getLocale());
  if (known !== undefined) return known;
  // The app's own catalog has some of the servers' sentences too.
  const common = systemMessage(written);
  if (common !== written || (getLocale() === 'pt-BR' && Object.hasOwn(english, written))) return common;
  const said = errorText(written);
  if (said.includes(DETAIL) || readable(said)) return said;
  return `${uiText('Algo deu errado. Tente de novo; se continuar, peça ajuda e envie o detalhe técnico.')}${DETAIL}${said}`;
}
