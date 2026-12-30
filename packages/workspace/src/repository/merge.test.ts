import { describe, expect, it } from 'vitest';
import { mergeFile } from './merge';

const diagram = (...ids: string[]) => JSON.stringify({ version: 1, nodes: ids.map((id) => ({ id })) }, null, 2) + '\n';
const names = (text: string | null) => (JSON.parse(text!) as { nodes: { id: string; label?: string }[] }).nodes.map((n) => n.id);

describe('mergeFile', () => {
  it('keeps the nodes each side added to the same diagram', () => {
    const merged = mergeFile('diagrams/a.strukt.json', diagram('A'), diagram('A', 'Cloud'), diagram('A', 'Disk'), 'cloud');
    expect(merged.conflict).toBe(false);
    expect(names(merged.text)).toEqual(['A', 'Cloud', 'Disk']);
  });

  it('asks when both changed the same place, and keeps the other changes whichever side wins', () => {
    const node = (label: string, extra = '') => JSON.stringify({ version: 1, nodes: [{ id: 'A', label }, ...(extra ? [{ id: extra }] : [])] });
    for (const prefer of ['cloud', 'folder'] as const) {
      const merged = mergeFile('diagrams/a.strukt.json', node('x'), node('nuvem', 'Cloud'), node('pasta', 'Disk'), prefer);
      expect(merged.conflict).toBe(true);
      expect(names(merged.text)).toEqual(['A', 'Cloud', 'Disk']);
      expect(merged.text).toContain(prefer === 'cloud' ? 'nuvem' : 'pasta');
    }
  });

  it('merges a document by lines', () => {
    expect(mergeFile('docs/a.md', 'um\ndois\ntrês\n', 'UM\ndois\ntrês\n', 'um\ndois\nTRÊS\n', 'cloud')).toEqual({ text: 'UM\ndois\nTRÊS\n', conflict: false });
    expect(mergeFile('docs/a.md', 'um\n', 'nuvem\n', 'pasta\n', 'folder')).toEqual({ text: 'pasta\n', conflict: true });
  });

  it('never removes a changed file in silence', () => {
    expect(mergeFile('docs/a.md', 'um\n', null, 'dois\n', 'folder')).toEqual({ text: 'dois\n', conflict: true });
  });

  it('settles positions without asking', () => {
    const at = (x: number) => JSON.stringify({ nodes: { A: { x } } });
    expect(mergeFile('diagrams/a.layout.json', at(0), at(1), at(2), 'folder').conflict).toBe(false);
  });
});

describe('mergeFile never loses something without saying so', () => {
  const diagram = (nodes: unknown[], connections: unknown[] = []) => JSON.stringify({ version: 1, nodes, connections }, null, 2) + '\n';

  it('asks when one side removes a node and the other connects to it', () => {
    const base = diagram([{ id: 'a' }, { id: 'b' }]);
    const result = mergeFile('diagrams/x.strukt.json', base, diagram([{ id: 'a' }]), diagram([{ id: 'a' }, { id: 'b' }], [{ from: 'a', to: 'b' }]), 'cloud');
    expect(result).toMatchObject({ conflict: true, whole: true });
  });

  it('asks, keeping each version whole, when both move the same node into different groups', () => {
    const base = diagram([{ id: 'n' }, { id: 'g', nodes: [] }, { id: 'h', nodes: [] }]);
    const result = mergeFile('diagrams/x.strukt.json', base,
      diagram([{ id: 'g', nodes: [{ id: 'n' }] }, { id: 'h', nodes: [] }]),
      diagram([{ id: 'g', nodes: [] }, { id: 'h', nodes: [{ id: 'n' }] }, { id: 'only-on-disk' }]), 'cloud');
    expect(result).toMatchObject({ conflict: true, whole: true });
  });

  it.each([
    ['evidence.json', (refs: unknown[]) => ({ d: { n: refs } }), [{ path: 'a.ts' }, { path: 'b.ts' }, { path: 'c.ts' }]],
    ['strukt.json', (names: unknown[]) => ({ version: 1, folders: { docs: names } }), ['a', 'b', 'c']],
  ])('joins what both sides only added to %s', (path, wrap, [a, b, c]) => {
    const text = (...items: unknown[]) => JSON.stringify(wrap(items), null, 2) + '\n';
    expect(mergeFile(path, text(a), text(a, b), text(a, c), 'cloud')).toEqual({ text: text(a, b, c), conflict: false });
  });

  it('never merges a sketch by lines: both sides changing it is a conflict that keeps one whole', () => {
    const sketch = (a: number, b: number) => `{\n"a": ${a},\n"x": 0,\n"y": 0,\n"b": ${b}\n}\n`;
    expect(mergeFile('sketches/a.excalidraw', sketch(1, 1), sketch(2, 1), sketch(1, 2), 'folder')).toEqual({ text: sketch(1, 2), conflict: true, whole: true });
    expect(mergeFile('sketches/a.excalidraw', sketch(1, 1), sketch(1, 1), sketch(1, 2), 'cloud')).toEqual({ text: sketch(1, 2), conflict: false });
  });
});

describe('mergeFile and lists without identity', () => {
  const file = (size?: number[]) => JSON.stringify(size ? { size } : {}, null, 2) + '\n';
  it.each([
    ['both create the list', undefined, [10, 20], [10, 30]],
    ['both only add to it', [10], [10, 20], [10, 30]],
  ])('asks when %s', (_name, base, cloud, folder) => {
    expect(mergeFile('diagrams/x.layout-values.json', file(base), file(cloud), file(folder), 'cloud')).toEqual({ text: file(cloud), conflict: true });
  });
});
