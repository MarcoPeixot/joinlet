import { expect, it, vi } from 'vitest';

it('does not translate one word of a sentence through a counter pattern', async () => {
  vi.stubGlobal('location', { search: '?lang=en' });
  vi.resetModules();
  const { systemMessage } = await import('./index');
  expect(systemMessage('O arquivo x não serve.')).toBe('O arquivo x não serve.');
  vi.unstubAllGlobals();
});
