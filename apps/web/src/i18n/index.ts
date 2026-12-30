import english from './en.json';

export type Locale = 'pt-BR' | 'en';
export const LOCALE_KEY = 'joinlet:locale';
const catalog: Record<string, string> = { ...english };
/** Feature catalogs can register when their interface is loaded. */
export function registerTranslations(messages: Readonly<Record<string, string>>): void {
  Object.assign(catalog, messages);
  errorPatterns = undefined;
}
const supported = (value: string | null): value is Locale => value === 'en' || value === 'pt-BR';
/** The link's `?lang` (this visit only), then the person's saved choice; without either, the browser's language. */
function readLocale(): { locale: Locale; chosen: boolean } {
  let stored: string | null = null;
  try { stored = localStorage.getItem(LOCALE_KEY); } catch { /* Blocked storage still follows the browser. */ }
  try {
    const query = new URLSearchParams(location.search).get('lang');
    if (supported(query)) return { locale: query, chosen: true };
    if (supported(stored)) return { locale: stored, chosen: true };
    return { locale: typeof window !== 'undefined' && /^pt\b/i.test(navigator.language) ? 'pt-BR' : 'en', chosen: false };
  } catch { return { locale: 'en', chosen: false }; }
}
const { locale, chosen } = readLocale();
export function getLocale(): Locale { return locale; }
/** False while the language only follows the browser. */
export function isLocaleChosen(): boolean { return chosen; }

/** Translate application-owned copy only. Never pass user documents, names, or AI output. */
export function uiText(source: string, values?: readonly unknown[]): string {
  const message = locale === 'en' ? catalog[source] ?? source : source;
  return values ? message.replace(/\{(\d+)\}/g, (token, index: string) => Number(index) < values.length ? String(values[Number(index)]) : token) : message;
}

/** The same copy in a chosen language: what another visit, in that language, would have written. */
export const textIn = (to: Locale) => (source: string): string => (to === 'en' ? catalog[source] ?? source : source);

let prepareChange: (() => Promise<void>) | undefined;
export function beforeLocaleChange(prepare: () => Promise<void>): void { prepareChange = prepare; }
/** Reload also refreshes module-level menus and third-party editors; flush workspace writes first. */
export async function changeLocale(next: Locale): Promise<void> {
  if (next === locale) return;
  await prepareChange?.();
  try { localStorage.setItem(LOCALE_KEY, next); } catch { /* URL preserves the choice when storage is blocked. */ }
  const url = new URL(location.href);
  url.searchParams.set('lang', next);
  location.assign(url.href);
}

if (typeof document !== 'undefined') {
  document.documentElement.lang = locale;
  document.title = locale === 'en'
    ? document.title.replace('conecte ideias, construa sistemas', 'connect ideas, build systems')
    : document.title.replace('connect ideas, build systems', 'conecte ideias, construa sistemas');
}

type ServerTranslator = (source: string, to: Locale) => string | undefined;
let serverTranslator: ServerTranslator | undefined;
let serverMessages: Promise<unknown> | undefined;
let serverText: ((written: string) => string) | undefined;
/** What the servers write, in both languages. Fetched only when there is such a message to show: a normal start never pays for it. */
export function loadServerMessages(): Promise<unknown> {
  return serverMessages ??= import('./fromServer').then((loaded) => {
    serverTranslator = loaded.translateServerMessage;
    serverText = loaded.serverText;
  }, () => { serverMessages = undefined; });
}

/** A server's words as the person reads them; see ./fromServer. */
export async function fromServer(written: string): Promise<string> {
  await loadServerMessages();
  return serverText?.(written) ?? written;
}

let errorPatterns: { pattern: RegExp; translated: string }[] | undefined;
/** Local server/core errors may arrive already interpolated. Match only catalogued application messages. */
export function systemMessage(source: string): string {
  const fromServer = serverTranslator?.(source, locale);
  if (fromServer !== undefined) return fromServer;
  if (locale !== 'en') return source;
  if (catalog[source]) return catalog[source];
  errorPatterns ??= Object.entries(catalog).filter(([key]) => /\{\d+\}/.test(key) && /[a-zÀ-ÿ]{3}/i.test(key)
    // "{0} arquivo{1}" is a counter for the screen: as a pattern it would translate one word of any sentence.
    && !/^\{\d+\} [a-zÀ-ÿ]+(\{\d+\})?$/i.test(key)).map(([key, translated]) => ({
    pattern: new RegExp('^' + key.split(/\{\d+\}/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([\\s\\S]*?)') + '$'), translated,
  }));
  if (source.length <= 10_000) for (const entry of errorPatterns) {
    const match = entry.pattern.exec(source);
    if (match) return entry.translated.replace(/\{(\d+)\}/g, (_, index: string) => match[Number(index) + 1] ?? '');
  }
  return source;
}
