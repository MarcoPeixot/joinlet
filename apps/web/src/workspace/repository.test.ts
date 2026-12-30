import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageConflict } from '@strukt/workspace';
import { createRepositoryAdapter } from './repository';
import { keptStore } from './unsent';

vi.mock('./repositoryEvents', () => ({ showMerged: vi.fn() }));

type Change = { path: string; text: string; expected: string | null };
/** The local engine's file API: a write is refused when the file is not what the writer last saw. */
function engine(disk: Map<string, string>) {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!init) return Response.json({ text: disk.get(new URL(url, 'http://x').searchParams.get('path')!) ?? null });
    const body = JSON.parse(String(init.body)) as Change & { changes?: Change[] };
    const changes = body.changes ?? [body];
    if (changes.some((c) => (disk.get(c.path) ?? null) !== c.expected)) return Response.json({ error: 'mudou' }, { status: 409 });
    for (const c of changes) disk.set(c.path, c.text);
    return Response.json({ ok: true });
  });
}
const doc = (...lines: string[]) => lines.join('\n') + '\n';

describe('createRepositoryAdapter with two windows', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps both changes, also on the next save of the window that has not reloaded', async () => {
    const disk = new Map([['docs/a.md', doc('um', '-', 'dois', '-', 'três')]]);
    engine(disk);
    const [first, second] = [createRepositoryAdapter('/p'), createRepositoryAdapter('/p')];
    await first.read('docs/a.md'); await second.read('docs/a.md');
    await first.write('docs/a.md', doc('UM', '-', 'dois', '-', 'três'));
    await second.write('docs/a.md', doc('um', '-', 'dois', '-', 'TRÊS'));
    await second.write('docs/a.md', doc('um', '-', 'DOIS', '-', 'TRÊS'));
    expect(disk.get('docs/a.md')).toBe(doc('UM', '-', 'DOIS', '-', 'TRÊS'));
  });

  it('merges the files the editor saves together', async () => {
    const disk = new Map([['docs/a.md', doc('um', '-', 'dois')], ['docs/b.md', doc('b')]]);
    engine(disk);
    const [first, second] = [createRepositoryAdapter('/p'), createRepositoryAdapter('/p')];
    for (const adapter of [first, second]) { await adapter.read('docs/a.md'); await adapter.read('docs/b.md'); }
    await first.write('docs/a.md', doc('UM', '-', 'dois'));
    await second.batch!([{ path: 'docs/a.md', text: doc('um', '-', 'DOIS'), expected: null }, { path: 'docs/b.md', text: doc('B'), expected: null }]);
    expect(disk.get('docs/a.md')).toBe(doc('UM', '-', 'DOIS'));
    expect(disk.get('docs/b.md')).toBe(doc('B'));
  });

  it('after a reload writes what was left unwritten, and shows what clashes', async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) });
    const disk = new Map([['docs/a.md', doc('um')], ['docs/b.md', doc('b')]]);
    engine(disk);
    const closing = createRepositoryAdapter('/p');
    await closing.read('docs/a.md'); await closing.read('docs/b.md');
    closing.stash!([['docs/a.md', doc('da aba')], ['docs/b.md', doc('B')]]);
    disk.set('docs/a.md', doc('de outro'));
    const reopened = createRepositoryAdapter('/p');
    await reopened.snapshot!();
    expect(disk.get('docs/a.md')).toBe(doc('de outro'));
    expect(disk.get('docs/b.md')).toBe(doc('B'));
    expect(keptStore.getState().kept).toMatchObject([{ repo: '/p', item: 'file:docs/a.md', text: doc('da aba') }]);
    expect(stored.has('joinlet:pending:repository:/p')).toBe(false);
  });

  it('still refuses when both changed the same line', async () => {
    const disk = new Map([['docs/a.md', doc('um')]]);
    engine(disk);
    const [first, second] = [createRepositoryAdapter('/p'), createRepositoryAdapter('/p')];
    await first.read('docs/a.md'); await second.read('docs/a.md');
    await first.write('docs/a.md', doc('primeira'));
    await expect(second.write('docs/a.md', doc('segunda'))).rejects.toBeInstanceOf(StorageConflict);
    expect(disk.get('docs/a.md')).toBe(doc('primeira'));
  });
});
