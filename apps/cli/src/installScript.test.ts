import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** The installer the connect screen tells people to run, against a release served from this machine. */
const script = resolve(__dirname, '../../web/public/install.sh');
const os = process.platform === 'darwin' ? 'darwin' : 'linux';
const asset = `joinlet-${os}-${process.arch === 'arm64' ? 'arm64' : 'x64'}.tar.gz`;
const root = mkdtempSync(join(tmpdir(), 'joinlet-install-'));
const files = new Map<string, Buffer | string>();
let tags: string[] = [], url = '', server: Server;

/** A release whose "program" only prints its version. */
function publish(tag: string, checksum?: string) {
  const dir = join(root, tag, `bun-${os}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'joinlet'), `#!/bin/sh\necho ${tag}\n`, { mode: 0o755 });
  execFileSync('tar', ['-czf', join(root, tag, asset), '-C', join(root, tag), `bun-${os}`], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const archive = readFileSync(join(root, tag, asset));
  files.set(`/releases/download/${tag}/${asset}`, archive);
  files.set(`/releases/download/${tag}/${asset}.sha256`, `${checksum ?? createHash('sha256').update(archive).digest('hex')}  ${asset}\n`);
  tags = [tag, ...tags];
}
const install = (home: string, env: Record<string, string> = {}) => new Promise<{ code: number; out: string }>((done) => {
  execFile('sh', [script], { env: { HOME: home, PATH: '/usr/local/bin:/usr/bin:/bin', SHELL: '/bin/bash', LANG: 'en_US.UTF-8', JOINLET_RELEASES_URL: url, ...env } },
    (error, stdout, stderr) => done({ code: error ? 1 : 0, out: stdout + stderr }));
});
const run = (home: string) => execFileSync(join(home, '.local/bin/joinlet'), { encoding: 'utf8' }).trim();
const newHome = () => mkdtempSync(join(root, 'home-'));
const rc = (home: string) => readFileSync(join(home, '.bashrc'), 'utf8');
/** What a terminal opened afterwards finds. */
const newTerminal = (home: string) => execFileSync('/bin/bash', [process.platform === 'darwin' ? '-lic' : '-ic', 'joinlet'],
  { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').at(-1);

beforeAll(async () => {
  server = createServer((req, res) => {
    const body = req.url === '/releases.atom'
      ? tags.map((tag) => `<link href="https://github.com/o/r/releases/tag/${tag}"/>`).join('\n')
      : files.get(req.url ?? '');
    res.writeHead(body === undefined ? 404 : 200).end(body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}/releases`;
});
afterAll(() => { server.close(); rmSync(root, { recursive: true, force: true }); });

describe.skipIf(process.platform === 'win32')('install.sh', () => {
  it('installs on an empty home, updates when run again and keeps one previous version', async () => {
    const home = newHome();
    publish('v1.0.0-beta.1');
    const first = await install(home);
    expect(first.out).toContain('Joinlet v1.0.0-beta.1 installed');
    expect(run(home)).toBe('v1.0.0-beta.1');
    publish('v1.0.0-beta.2');
    tags = ['v9.0.0-without-packages', ...tags];
    await install(home);
    publish('v1.0.0-beta.3');
    expect((await install(home)).code).toBe(0);
    await install(home);
    expect(run(home)).toBe('v1.0.0-beta.3');
    expect(readdirSync(join(home, '.local/share/joinlet')).map((name) => name.replace(/-\w{12}$/, '')).sort()).toEqual(['v1.0.0-beta.2', 'v1.0.0-beta.3']);
    // The PATH line is written once, however many times it runs.
    expect(rc(home).match(/joinlet-installer/g)).toHaveLength(1);
  });

  it('refuses a download that fails the checksum and leaves the installed version alone', async () => {
    const home = newHome();
    publish('v2.0.0');
    await install(home);
    publish('v2.0.1', 'a'.repeat(64));
    const result = await install(home, { LANG: 'pt_BR.UTF-8' });
    expect(result.code).toBe(1);
    expect(result.out).toContain('não confere com a verificação de integridade');
    expect(run(home)).toBe('v2.0.0');
  });

  it('does not overwrite a joinlet it did not create', async () => {
    const home = newHome();
    mkdirSync(join(home, '.local/bin'), { recursive: true });
    writeFileSync(join(home, '.local/bin/joinlet'), 'mine');
    publish('v3.0.0');
    expect((await install(home)).code).toBe(1);
    expect(readFileSync(join(home, '.local/bin/joinlet'), 'utf8')).toBe('mine');
    expect(existsSync(join(home, '.bashrc'))).toBe(false);
  });

  it('only removes folders it created, even when JOINLET_HOME already has things in it', async () => {
    const home = newHome(), shared = join(home, 'shared');
    mkdirSync(join(shared, 'videos'), { recursive: true });
    writeFileSync(join(shared, 'videos/a'), 'mine');
    writeFileSync(join(shared, 'vault.txt'), 'mine');
    for (const tag of ['v4.0.0', 'v4.0.1', 'v4.0.2']) { publish(tag); expect((await install(home, { JOINLET_HOME: shared })).code).toBe(0); }
    expect(readFileSync(join(shared, 'videos/a'), 'utf8')).toBe('mine');
    expect(readFileSync(join(shared, 'vault.txt'), 'utf8')).toBe('mine');
    expect(readdirSync(shared).filter((name) => name.startsWith('v4')).map((name) => name.slice(0, 6)).sort()).toEqual(['v4.0.1', 'v4.0.2']);
  });

  it.each(['John Smith', "O'Brien", 'a "b" $c'])('works from a home folder called %s', async (name) => {
    const home = join(mkdtempSync(join(root, 'odd-')), name);
    mkdirSync(home);
    publish('v5.0.0');
    const result = await install(home);
    expect(result.out).toContain('installed');
    expect(result.code).toBe(0);
    expect(run(home)).toBe('v5.0.0');
    expect(newTerminal(home)).toBe('v5.0.0');
  });

  it.skipIf(process.getuid?.() === 0)('does not claim success when a new terminal cannot find the command', async () => {
    const home = newHome();
    for (const file of ['.bashrc', '.profile']) writeFileSync(join(home, file), '', { mode: 0o444 });
    publish('v6.0.0');
    const result = await install(home);
    expect(result.code).toBe(1);
    expect(result.out).toContain('a new terminal still does not find');
    expect(result.out).not.toContain('Permission denied');
    expect(result.out).not.toContain('Open a new terminal');
  });

  it('installs a chosen version', async () => {
    const home = newHome();
    publish('v7.0.0');
    publish('v7.0.1');
    expect((await install(home, { JOINLET_VERSION: 'v7.0.0' })).code).toBe(0);
    expect(run(home)).toBe('v7.0.0');
    expect((await install(home, { JOINLET_VERSION: '../x' })).code).toBe(1);
    expect((await install(home, { JOINLET_VERSION: 'v0.0.0' })).out).toContain('in version v0.0.0');
  });
});
