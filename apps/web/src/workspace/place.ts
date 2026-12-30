/** Where the person was (doc scroll, diagram selection), kept in this tab so that F5 comes back to it. */
const KEY = 'joinlet:place:';

export function readPlace<T>(name: string): T | null {
  try { return JSON.parse(sessionStorage.getItem(KEY + name) ?? 'null') as T | null; } catch { return null; }
}

export function writePlace(name: string, value: unknown): void {
  try { sessionStorage.setItem(KEY + name, JSON.stringify(value)); } catch { /* best effort */ }
}
