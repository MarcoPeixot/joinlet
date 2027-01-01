type Read = (path: string) => Promise<string | null>;

/**
 * What an adapter checks its writes against. A `draft` reads without moving it: only `accept`, once the screen holds
 * what was read, does. Dropping a draft is all it takes to give up.
 */
export class Reference extends Map<string, string | null> {
  private written?: Set<string>;
  override set(path: string, text: string | null) {
    this.written?.add(path);
    return super.set(path, text);
  }
  async draft(open: () => Promise<Read>, apply: (path: string, text: string | null) => void) {
    // One at a time: reloads queue, and the next draft replaces this one.
    const written = this.written = new Set<string>(), seen = new Map<string, string | null>();
    const load = await open();
    return {
      read: async (path: string) => { const text = await load(path); seen.set(path, text); return text; },
      /** A write moved the reference of a file read here: what was read may be from before it. */
      stale: () => [...written].some((path) => seen.has(path)),
      accept: () => { for (const [path, text] of seen) apply(path, text); },
    };
  }
}
