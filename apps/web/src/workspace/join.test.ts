import { describe, expect, it } from 'vitest';
import { join } from './join';

const diagram = (ids: string[], connections: [string, string][] = []) =>
  JSON.stringify({ version: 1, nodes: ids.map((id) => ({ id })), connections: connections.map(([from, to]) => ({ from, to })) }, null, 2) + '\n';

describe('join', () => {
  it('never merges a sketch by lines', () => {
    expect(join('sketches/a.excalidraw', '{\n1,\n\n2\n}', '{\n9,\n\n2\n}', '{\n1,\n\n8\n}', 'folder')).toEqual({ text: '{\n1,\n\n8\n}', conflict: true, whole: true });
  });
  it('drops from a diagram only what clashes with what is stored', () => {
    const base = diagram(['API', 'Fila']);
    const merged = join('diagrams/a.strukt.json', base, diagram(['API', 'Minha']), diagram(['API', 'Fila', 'Um', 'Dois'], [['API', 'Fila']]), 'folder');
    expect(merged.conflict).toBe(true);
    for (const kept of ['Fila', 'Minha', 'Um', 'Dois', '"from"']) expect(merged.text).toContain(kept);
  });
});

const base = 'Intro\n\nOne two three four five.\n';
const merge = (mine: string, stored: string, path = 'docs/a.md') => join(path, base, base.replace(/One.*\./, mine), base.replace(/One.*\./, stored), 'cloud');
const line = (text: string) => ({ text: `Intro\n\n${text}\n`, conflict: false });

describe('join on one paragraph of a document', () => {
  it('merges words changed apart', () => {
    expect(merge('One two three four five. Typed.', 'ONE two three four five.')).toEqual(line('ONE two three four five. Typed.'));
    expect(merge('One two three four six.', 'One 2 three four five.')).toEqual(line('One 2 three four six.'));
  });

  it('keeps both when both only added at the same place', () => {
    expect(merge('One two three four five. Mine.', 'One two three four five. Theirs.')).toEqual(line('One two three four five. Theirs. Mine.'));
  });

  it('still asks when both changed or removed the same words', () => {
    expect(merge('One 2 three four five.', 'One dois three four five.').conflict).toBe(true);
    expect(merge('One four five.', 'One two THREE four five.').conflict).toBe(true);
  });

  it('leaves other files to the line merge', () => {
    expect(merge('One two three four five. Typed.', 'ONE two three four five.', 'sketches/a.txt').conflict).toBe(true);
  });
});
