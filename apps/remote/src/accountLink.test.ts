import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('links a GitHub identity to the signed-in account instead of creating another one', () => {
  expect(execFileSync('bun', [new URL('./accountLinkSmoke.ts', import.meta.url).pathname], { encoding: 'utf8', timeout: 20_000 })).toContain('Joinlet account link smoke passed');
}, 25_000);
