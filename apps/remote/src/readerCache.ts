/**
 * Opening a GitHub repository costs about eight API requests, so single reads reuse one opened moments ago.
 * Only reads go through here: a write always opens its own, then calls `forget`.
 */
export function createReaderCache<T extends { revision: number }>(ttl = 20_000, now = Date.now) {
  const entries = new Map<string, { at: number; repo: string; value: Promise<T> }>();
  return {
    /** `session` keeps one person's opening away from everyone else's; `fresh` replaces it. */
    get(session: string, repo: string, open: () => Promise<T>, fresh = false): Promise<T> {
      const key = `${session}\n${repo}`;
      const held = entries.get(key);
      if (!fresh && held && now() - held.at < ttl) return held.value;
      for (const [other, entry] of entries) if (now() - entry.at >= ttl) entries.delete(other);
      const value = open();
      entries.set(key, { at: now(), repo, value });
      value.catch(() => { if (entries.get(key)?.value === value) entries.delete(key); });
      return value;
    },
    forget(repo: string): void {
      for (const [key, entry] of entries) if (entry.repo === repo) entries.delete(key);
    },
    /** The branch was just seen at `revision`: whatever was opened at another one is out of date. */
    async keepOnly(repo: string, revision: number): Promise<void> {
      for (const [key, entry] of entries) {
        if (entry.repo !== repo) continue;
        const opened = await entry.value.catch(() => null);
        if (opened?.revision !== revision && entries.get(key) === entry) entries.delete(key);
      }
    },
  };
}
