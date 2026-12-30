import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('logs failures, save conflicts, slow requests and broken live connections, without anything from the user', () => {
  expect(execFileSync('bun', [new URL('./requestLogSmoke.ts', import.meta.url).pathname], { encoding: 'utf8', timeout: 45_000 })).toContain('Joinlet request log smoke passed');
}, 50_000);
