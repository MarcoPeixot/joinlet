import { rm } from 'node:fs/promises';
import { publishRepo } from '@strukt/git/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { argsOf, cleanupDirs, fakeIo, fakeRunner, tempDir } from '../testing';
import { runPrComment } from './pr-comment';
import { runPublish } from './publish';

const dirs: string[] = [];
afterEach(async () => {
  await cleanupDirs();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });

/** A real project with a real remote (only `gh` is simulated), with something to publish. */
function project() {
  const repo = publishRepo({ '.arch/strukt.json': '{"version":1,"name":"Loja","diagrams":[],"docs":[],"sketches":[]}' });
  repo.write('.arch/docs/nota.md', '# Nota\n');
  dirs.push(repo.home);
  return repo;
}

describe('runPublish', { timeout: 30_000 }, () => {
  it('publishes and prints the PR URL', async () => {
    const repo = project();
    const out = fakeIo();
    expect(await runPublish(argsOf('publish', '--dir', repo.dir, '--title', 'Fila', '--body-file', '/dev/null'), out, repo.runner)).toBe(0);
    expect(out.outText).toContain('PR aberto: https://github.com/x/y/pull/1');
  });

  it('reports a missing body file as a usage error', async () => {
    const dir = await tempDir();
    const out = fakeIo();
    expect(await runPublish(argsOf('publish', '--dir', dir, '--title', 'Fila', '--body-file', '/nao/existe.md'), out, fakeRunner())).toBe(2);
    expect(out.errText).toContain('Não foi possível ler /nao/existe.md');
  });
});

describe('runPrComment', () => {
  it('comments the diff on the PR', async () => {
    const dir = await tempDir();
    const out = fakeIo();
    const runner = fakeRunner({
      files: { main: { 'strukt.json': '{"version":1,"name":"Loja","diagrams":[],"docs":[],"sketches":[]}' } },
      responses: [
        { when: (cmd: string, args: readonly string[]) => cmd === 'gh' && args[0] === 'repo', result: ok('x/y\n') },
        { when: (cmd: string, args: readonly string[]) => cmd === 'gh' && args[0] === 'api', result: ok('\n') },
      ],
    });
    expect(await runPrComment(argsOf('pr-comment', '--dir', dir, '--base', 'main', '--head', 'main', '--pr', '7'), out, runner)).toBe(0);
    expect(out.outText).toContain('Comentário do diff criado: https://github.com/x/y/pull/7');
  });
});
