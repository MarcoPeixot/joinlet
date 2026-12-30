import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createProcessRunner } from './run';
import type { CommandResult, CommandRunner } from './run';

export interface FakeCall {
  cmd: string;
  args: readonly string[];
}

export interface FakeRunnerOptions {
  /** Scripted responses, checked in order before the ref trees. */
  responses?: { when: (cmd: string, args: readonly string[]) => boolean; result: CommandResult }[];
  /** `files[ref]` is the `.arch/` tree of that ref (for `ls-tree`/`show`). */
  files?: Record<string, Record<string, string>>;
  calls?: FakeCall[];
}

const code0 = (stdout = ''): CommandResult => ({ code: 0, stdout, stderr: '' });

/** A git/gh stand-in: records every call and answers from the script or the ref trees. */
export function fakeRunner({ responses = [], files = {}, calls = [] }: FakeRunnerOptions = {}): CommandRunner {
  return async (cmd, args) => {
    calls.push({ cmd, args: [...args] });
    for (const response of responses) if (response.when(cmd, args)) return response.result;
    if (cmd === 'git' && args[0] === 'ls-tree') {
      const tree = files[args[3]!];
      if (!tree) return { code: 128, stdout: '', stderr: 'unknown ref' };
      return code0(`${Object.keys(tree).map((path) => `.arch/${path}`).join('\n')}\n`);
    }
    if (cmd === 'git' && args[0] === 'show') {
      const [ref, path] = args[1]!.split(':') as [string, string];
      const text = files[ref]?.[path.replace(/^\.arch\//, '')];
      return text === undefined ? { code: 128, stdout: '', stderr: 'missing' } : code0(text);
    }
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
}

export const when = (cmd: string, first: string) => (actualCmd: string, args: readonly string[]) => actualCmd === cmd && args[0] === first;

export interface FakePr {
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  head: string;
  base: string;
  title: string;
  body: string;
  mergeable: string;
}

/**
 * A real repository with a real "GitHub": a bare repository on disk as `origin`. Only `gh` is simulated, keeping
 * the pull requests in memory. `fail` makes the next matching command fail with that message.
 */
export function publishRepo(files: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'strukt-publish-'));
  const dir = join(home, 'project');
  const origin = join(home, 'origin.git');
  const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (path: string, text: string, root = dir) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  for (const [key, value] of [['user.name', 'Pessoa de Exemplo'], ['user.email', 'exemplo@example.test'], ['commit.gpgsign', 'false'], ['core.hooksPath', join(dir, '.git', 'hooks')]]) sh(dir, 'config', key!, value!);
  for (const [path, text] of Object.entries({ 'README.md': '# Loja\n', ...files })) write(path, text);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'início');
  sh(dir, 'remote', 'add', 'origin', origin);
  sh(dir, 'push', '-q', '-u', 'origin', 'main');

  const prs: FakePr[] = [];
  const failures: { match: string; stderr: string }[] = [];
  const real = createProcessRunner();
  const reply = (stdout: string): CommandResult => ({ code: 0, stdout, stderr: '' });
  const runner: CommandRunner = async (cmd, args, options) => {
    const line = `${cmd} ${args.join(' ')}`;
    const at = failures.findIndex((failure) => line.startsWith(failure.match));
    if (at >= 0) return { code: 1, stdout: '', stderr: failures.splice(at, 1)[0]!.stderr };
    if (cmd !== 'gh') return real(cmd, args, options);
    const flag = (name: string) => args[args.indexOf(name) + 1]!;
    if (args[0] === 'auth') return reply('ok');
    if (args[0] === 'repo') return reply('main\n');
    if (args[1] === 'list') return reply(JSON.stringify(prs.filter((pr) => pr.head === flag('--head'))));
    if (args[1] === 'create') {
      const pr: FakePr = { url: `https://github.com/x/y/pull/${prs.length + 1}`, state: 'OPEN', head: flag('--head'), base: flag('--base'), title: flag('--title'), body: flag('--body'), mergeable: 'MERGEABLE' };
      prs.push(pr);
      return reply(`${pr.url}\n`);
    }
    const pr = prs.find((entry) => entry.url === args[2] || entry.head === args[2]);
    if (!pr) return { code: 1, stdout: '', stderr: 'no pull requests found' };
    if (args[1] === 'edit') { pr.body = flag('--body'); return reply(''); }
    return reply(JSON.stringify({ url: pr.url, state: pr.state, isDraft: false, reviewDecision: null, mergeable: pr.mergeable }));
  };
  return { home, dir, origin, runner, prs, write, sh, git: (...args: string[]) => sh(dir, ...args), fail: (match: string, stderr: string) => void failures.push({ match, stderr }) };
}
