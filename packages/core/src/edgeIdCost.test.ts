import { expect, it } from 'vitest';
import { applyOps } from './applyOps';
import { emptyModel } from './model';
import type { DiagramOp } from './model';

// Searching for each free number from `#2` again took over a minute here.
it('numbers 22k edges between the same two elements quickly', () => {
  const ops: DiagramOp[] = [
    { op: 'add_node', id: 'a' },
    { op: 'add_node', id: 'b' },
    ...Array.from({ length: 22_000 }, (): DiagramOp => ({ op: 'connect', from: 'a', to: 'b' })),
  ];
  const started = performance.now();
  const result = applyOps(emptyModel(), ops);
  expect(performance.now() - started).toBeLessThan(5_000);
  expect(result.ok && result.model.edges.at(-1)!.id).toBe('a→b#22000');
});
