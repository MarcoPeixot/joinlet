import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('deletes an account with everything linked to it, in every table, and leaves other accounts alone', () => {
  expect(execFileSync('bun', [new URL('./accountDeletionSmoke.ts', import.meta.url).pathname], { encoding: 'utf8', timeout: 60_000 })).toContain('Joinlet account deletion smoke passed');
}, 70_000);
