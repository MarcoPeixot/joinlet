import { expect, test } from 'vitest';
import { agentReturn } from './agentReturn';

test('only a pending request id leads back to the authorization page', () => {
  const state = 'a'.repeat(43);
  expect(agentReturn(`?account=login&agent=${state}`)?.consent).toBe(`/mcp/consent?state=${state}`);
  for (const value of ['', 'short', `${state}&x`.replace('&', '%26'), 'https://evil.example', '//evil.example', '../..'.padEnd(43, 'a')]) {
    expect(agentReturn(`?agent=${value}`)).toBeNull();
  }
});
