import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { run } from '../main';

const temps: string[] = [];
afterEach(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true });
});

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) }, out, err };
}

describe('joinlet init', () => {
  it('initializes .arch/ and .arch/context/ cleanly and stays idempotent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'joinlet-cli-init-'));
    temps.push(dir);
    const first = capture();
    expect(await run(['init', '--dir', dir, '--title', 'Acme', '--json'], first.io)).toBe(0);
    expect(JSON.parse(first.out.join(''))).toMatchObject({ ok: true, name: 'Acme', initialized: true });
    expect(await readFile(join(dir, '.arch', 'strukt.json'), 'utf8')).toContain('"Acme"');
    expect(await readFile(join(dir, '.arch', 'context', 'ARCHITECTURE.md'), 'utf8')).toContain('Acme');

    const second = capture();
    expect(await run(['init', '--dir', dir, '--empty', '--json'], second.io)).toBe(0);
    expect(JSON.parse(second.out.join(''))).toMatchObject({ ok: true, initialized: false });
  });
});
