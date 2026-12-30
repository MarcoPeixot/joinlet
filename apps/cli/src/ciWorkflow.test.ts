import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Job { needs?: string[]; if?: string; strategy?: { matrix: { shard: number[] } }; steps: { run?: string }[] }
const ci = parse(readFileSync(resolve(__dirname, '../../../.github/workflows/ci.yml'), 'utf8')) as { jobs: Record<string, Job> };
const script = (name: string) => ci.jobs[name]!.steps.map((step) => step.run ?? '').join('\n');

describe('CI workflow', () => {
  it('runs the whole end-to-end folder in shards, with no hand-written list of specs', () => {
    expect(script('e2e')).toContain('playwright test --shard=');
    expect(script('e2e')).not.toContain('.spec.ts');
    expect(ci.jobs.e2e!.strategy!.matrix.shard).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('refuses a forgotten `test.only`, which would turn every other test off', () => {
    for (const name of ['playwright.config.ts', 'playwright.production.config.ts']) {
      expect(readFileSync(resolve(__dirname, '../../web', name), 'utf8')).toMatch(/forbidOnly:\s*!!process\.env\.CI/);
    }
  });

  it('keeps `verify` green only when every other part passed (performance is required on its own)', () => {
    const verify = ci.jobs.verify!;
    expect(verify.needs).toEqual(Object.keys(ci.jobs).filter((name) => name !== 'verify' && name !== 'performance'));
    // Without always() a failed part would skip this job, and a skipped required check passes.
    expect(verify.if).toBe('always()');
    expect(script('verify')).toContain('all(.[]; .result == "success")');
  });
});
