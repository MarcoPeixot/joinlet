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
