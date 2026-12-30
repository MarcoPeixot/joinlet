import { describe, expect, it, vi } from 'vitest';
import { emptyLayout, emptyModel } from '@strukt/core';
import { arrangeSimple } from '@strukt/layout';
import { mergeSavedFile } from './collaborationFiles';
import { serializeDiagram } from './diagram';
import { createSaver } from './saver';
import { createMemoryAdapter, StorageConflict } from './storage';

const diagram = (ids: string[], nodes: Record<string, { x: number; y: number }> = {}, labels: Record<string, string> = {}) => serializeDiagram({
  model: { ...emptyModel(), elements: Object.fromEntries(ids.map((id) => [id, { id, kind: 'node' as const, label: labels[id] ?? id }])), order: ids },
  layout: { ...emptyLayout(), nodes },
});
const json = 'diagrams/a.strukt.json', layout = 'diagrams/a.layout.json';
const nodes = (text: string) => (JSON.parse(text) as { nodes: unknown }).nodes;

describe('mergeSavedFile', () => {
  it('keeps what each side created, deleted and renamed, and the save wins the same field', () => {
    const base = diagram(['A', 'B', 'C']).json;
    const mine = diagram(['A', 'C', 'Mine'], {}, { C: 'mine' }).json;
    const theirs = diagram(['A', 'B', 'C', 'Theirs'], {}, { A: 'theirs', C: 'theirs' }).json;
    const merged = mergeSavedFile(json, base, mine, theirs, null);
    expect(merged).toBe(diagram(['A', 'C', 'Mine', 'Theirs'], {}, { A: 'theirs', C: 'mine' }).json);
  });
  it('keeps a delete on each side', () => {
    const merged = mergeSavedFile(json, diagram(['A', 'B', 'C']).json, diagram(['A', 'B']).json, diagram(['B', 'C']).json, null);
    expect(merged).toBe(diagram(['B']).json);
  });
  it('keeps the other side\'s move, also when the app only arranged what had no position', () => {
    const model = diagram(['A', 'B']);
    const grid = arrangeSimple({ ...emptyModel(), elements: { A: { id: 'A', kind: 'node', label: 'A' }, B: { id: 'B', kind: 'node', label: 'B' } }, order: ['A', 'B'] }, emptyLayout());
    const moved = { x: 900, y: 900 };
    for (const base of [diagram(['A', 'B']).layout, diagram(['A', 'B'], grid).layout]) {
      const mine = diagram(['A', 'B'], { ...grid, B: { x: 500, y: 0 } }).layout;
      const theirs = diagram(['A', 'B'], { ...grid, A: moved }).layout;
      expect(nodes(mergeSavedFile(layout, base, mine, theirs, model.json))).toEqual({ A: moved, B: { x: 500, y: 0 } });
    }
  });
  it('keeps text typed on both sides of a document', () => {
    expect(mergeSavedFile('docs/a.md', 'Olá', 'um. Olá', 'Olá dois.', null)).toBe('um. Olá dois.');
  });
  it('throws on a file that cannot be read, so the caller keeps today\'s behaviour', () => {
    expect(() => mergeSavedFile(layout, '{"nodes":{}}', '{"nodes":{}}', '<<<<<<<', null)).toThrow();
  });
});

describe('createSaver with a folder others also write', () => {
  const merge = () => ({ of: (path: string) => path === 'docs/a.md', merge: vi.fn(async (_p: string, base: string, mine: string, theirs: string) => `${mine.slice(0, -base.length)}${theirs}`), onMerged: vi.fn() });

  it('merges a write over someone else\'s, and keeps merging until the app has read it', async () => {
    const adapter = createMemoryAdapter({ 'docs/a.md': 'base' });
    const options = merge();
    const saver = createSaver(adapter, { merge: options });
    saver.seed({ 'docs/a.md': 'base' });
    adapter.files.set('docs/a.md', 'base+theirs');
    saver.schedule('docs/a.md', '1 base');
    await saver.flush();
    expect(adapter.files.get('docs/a.md')).toBe('1 base+theirs');
    expect(options.onMerged).toHaveBeenCalled();
    saver.schedule('docs/a.md', '2 1 base');
    await saver.flush();
    expect(adapter.files.get('docs/a.md')).toBe('2 1 base+theirs');
  });
  it('reads a backend that checks `expected` only after it refused', async () => {
    const adapter = createMemoryAdapter({ 'docs/a.md': 'base+theirs' });
    const read = vi.spyOn(adapter, 'read');
    let expected = 'base';
    const checked = { ...adapter, async batch(changes: { path: string; text: string | null }[]) {
      if (adapter.files.get('docs/a.md') !== expected) { expected = adapter.files.get('docs/a.md')!; throw new StorageConflict('changed'); }
      for (const change of changes) adapter.files.set(change.path, change.text!);
    } };
    const saver = createSaver(checked, { merge: merge() });
    saver.seed({ 'docs/a.md': 'base' });
    saver.schedule('docs/a.md', '1 base');
    await saver.flush();
    expect(adapter.files.get('docs/a.md')).toBe('1 base+theirs');
    expect(read).toHaveBeenCalledTimes(1);
    expect(saver.status).toBe('saved');
  });
});
