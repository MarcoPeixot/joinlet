/** The entry script of a built page; a publish changes its hashed name. Null on the dev server and on anything else. */
export function entryScript(html: string): string | null {
  return /<script[^>]+type="module"[^>]+src="([^"]*\/assets\/[^"]+\.js)"/.exec(html)?.[1] ?? null;
}
