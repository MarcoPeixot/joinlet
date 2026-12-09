import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('serves a whole workspace in one answer and reuses an opened GitHub repository for single reads', () => {
  expect(execFileSync('bun', [new URL('./workspaceReadsSmoke.ts', import.meta.url).pathname], { encoding: 'utf8', timeout: 45_000 })).toContain('Joinlet workspace reads smoke passed');
}, 50_000);
