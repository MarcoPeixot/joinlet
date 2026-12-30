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
