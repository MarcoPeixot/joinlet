import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageConflict } from '@strukt/workspace';
import { createRepositoryAdapter } from './repository';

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
