import { expect, it } from 'vitest';
import { parseDiagramJson } from './parse';

// Counting lines from the start of the text for each warning took over ten seconds here.
it('places tens of thousands of warnings quickly', () => {
  const text = `{"version":1,"nodes":[\n${Array(60_000).fill('{"id":"a"}').join(',\n')}]}`;
  const started = performance.now();
  const { diagnostics } = parseDiagramJson(text);
  expect(performance.now() - started).toBeLessThan(5_000);
  expect(diagnostics.at(-1)).toMatchObject({ line: 60_001, column: 7 });
});
