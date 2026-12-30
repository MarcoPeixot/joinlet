import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/** The installer the connect screen tells people to run, against a release served from this machine. */
const script = resolve(__dirname, '../../web/public/install.sh');
const os = process.platform === 'darwin' ? 'darwin' : 'linux';
const asset = `joinlet-${os}-${process.arch === 'arm64' ? 'arm64' : 'x64'}.tar.gz`;
const root = mkdtempSync(join(tmpdir(), 'joinlet-install-'));
const files = new Map<string, Buffer | string>();
/** Paths that send the first bytes and then nothing. */
const stuck = new Set<string>();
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
    if (stuck.has(req.url ?? '')) { res.writeHead(200, { 'content-length': '100000' }).write('x'); return; }
    const body = req.url === '/releases.atom'
      ? tags.map((tag) => `<link href="https://github.com/o/r/releases/tag/${tag}"/>`).join('\n')
      : files.get(req.url ?? '');
    res.writeHead(body === undefined ? 404 : 200).end(body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}/releases`;
});
afterAll(() => { server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true }); });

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

  it.each(['John Smith', "O'Brien", 'a "b" $c', 'back\\slash'])('works from a home folder called %s', async (name) => {
    const home = join(mkdtempSync(join(root, 'odd-')), name);
    mkdirSync(home);
    publish('v5.0.0');
    const result = await install(home);
    expect(result.out).toContain('installed');
    expect(result.code).toBe(0);
    expect(run(home)).toBe('v5.0.0');
    expect(newTerminal(home)).toBe('v5.0.0');
  });

  it.skipIf(process.getuid?.() === 0)('counts as installed, without claiming the short name, when the PATH cannot be written', async () => {
    const home = newHome();
    for (const file of ['.bashrc', '.profile']) writeFileSync(join(home, file), '', { mode: 0o444 });
    publish('v6.0.0');
    const result = await install(home);
    expect(result.code).toBe(0);
    expect(result.out).toContain('A new terminal still does not find');
    expect(result.out).toContain(`'${join(home, '.local/bin/joinlet')}' connect`);
    expect(result.out).not.toContain('Permission denied');
    expect(result.out).not.toContain('Open a new terminal');
  });

  /** The settings a new bash reads here: macOS opens login shells, Linux interactive ones. */
  const startup = process.platform === 'darwin' ? '.profile' : '.bashrc';

  it.each([
    ['wait forever', 'sleep 60'],
    ['replace the shell, like exec tmux', 'exec true'],
    ['leave when there is no terminal', '[ -t 0 ] || exit 0'],
  ])('installs and says it could not check when the shell settings %s', async (_, line) => {
    const home = newHome();
    writeFileSync(join(home, startup), `${line}\n`);
    publish('v6.1.0');
    const started = Date.now();
    const result = await install(home);
    expect(Date.now() - started).toBeLessThan(12_000);
    expect(result.code).toBe(0);
    expect(result.out).toContain('Checking that a new terminal');
    expect(result.out).toContain('Could not check');
    expect(result.out).toContain(`'${join(home, '.local/bin/joinlet')}' connect`);
    // The PATH line was written before the check.
    expect(readFileSync(join(home, startup), 'utf8')).toContain('joinlet-installer');
    expect(run(home)).toBe('v6.1.0');
  }, 30_000);

  it('does not wait for a process the shell settings leave running', async () => {
    const home = newHome();
    writeFileSync(join(home, startup), 'sleep 20 &\n');
    publish('v6.2.0');
    const started = Date.now();
    const result = await install(home);
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(result.out).toContain('Open a new terminal');
  }, 30_000);

  it('puts joinlet on the PATH of fish, and shows the command when it cannot check', async () => {
    const home = newHome(), fish = join(mkdtempSync(join(root, 'fish-')), 'fish');
    writeFileSync(fish, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    publish('v6.3.0');
    const result = await install(home, { SHELL: fish });
    const bin = join(home, '.local/bin');
    expect(result.code).toBe(0);
    expect(result.out).toContain(`fish_add_path '${bin}'`);
    expect(readFileSync(join(home, '.config/fish/conf.d/joinlet.fish'), 'utf8')).toBe(`# joinlet-installer\ncontains -- '${bin}' $PATH; or set -gx PATH '${bin}' $PATH\n`);
  });

  /** Runs the installer in a real terminal, then asks that terminal whether it still echoes what is typed. */
  const inTerminal = (home: string, interrupt: boolean) => new Promise<string>((done, reject) => {
    const driver = `
import os, pty, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp('sh', ['sh', '-c', 'trap : INT; sh "$1"; echo exit=$?; stty -a | tr " " "\\n" | grep -x -e echo -e -echo', 'sh', sys.argv[1]])
out, sent = b'', False
while True:
    try: data = os.read(fd, 4096)
    except OSError: break
    if not data: break
    out += data
    if sys.argv[2] == 'interrupt' and not sent and os.path.exists(os.environ['HOME'] + '/echo-off'):
        os.write(fd, b'\\x03'); sent = True
sys.stdout.write(out.decode(errors='replace'))
`;
    execFile('python3', ['-I', '-c', driver, script, interrupt ? 'interrupt' : 'wait'], { env: { HOME: home, PATH: '/usr/local/bin:/usr/bin:/bin', SHELL: '/bin/bash', LANG: 'en_US.UTF-8', JOINLET_RELEASES_URL: url }, timeout: 25_000 },
      (error, stdout) => error ? reject(error) : done(stdout.replace(/\r/g, '')));
  });

  it.each([['the check times out', false, 'exit=0'], ['the person presses Ctrl-C', true, 'exit=130']] as const)(
    'gives the terminal its echo back when %s', async (_, interrupt, exit) => {
      const home = newHome();
      // Like a password question: echo off, then waiting. The mark tells the test the moment to interrupt.
      writeFileSync(join(home, startup), 'stty -echo </dev/tty; : >"$HOME/echo-off"; sleep 60\n');
      publish('v6.4.0');
      const out = await inTerminal(home, interrupt);
      expect(existsSync(join(home, 'echo-off'))).toBe(true);
      expect(out).toContain(exit);
      expect(out.trim().split('\n').at(-1)).toBe('echo');
    }, 30_000);

  it('leaves no shell running when the terminal is closed during the check', async () => {
    const home = newHome();
    writeFileSync(join(home, startup), 'echo $$ >"$HOME/shell-pid"; sleep 60\n');
    publish('v6.4.1');
    const driver = `
import os, pty, select, sys, time
pid, fd = pty.fork()
if pid == 0:
    os.execvp('sh', ['sh', sys.argv[1]])
mark = os.environ['HOME'] + '/shell-pid'
while not (os.path.exists(mark) and os.path.getsize(mark)):
    if select.select([fd], [], [], 0.05)[0]: os.read(fd, 4096)
os.close(fd)
os.waitpid(pid, 0)
`;
    // Not the sync form: this process serves the release the installer downloads.
    await new Promise<void>((done, reject) => execFile('python3', ['-I', '-c', driver, script], { env: { HOME: home, PATH: '/usr/local/bin:/usr/bin:/bin', SHELL: '/bin/bash', LANG: 'en_US.UTF-8', JOINLET_RELEASES_URL: url }, timeout: 25_000 },
      (error) => error ? reject(error) : done()));
    const shell = Number(readFileSync(join(home, 'shell-pid'), 'utf8'));
    expect(() => process.kill(shell, 0)).toThrow('ESRCH');
  }, 30_000);

  it('finishes cleaning up when the hangup comes twice', async () => {
    const home = newHome(), fake = mkdtempSync(join(root, 'rm-'));
    writeFileSync(join(home, startup), 'echo $$ >"$HOME/shell-pid"; sleep 60\n');
    // A slow removal of the download folder: the second signal arrives while it runs.
    writeFileSync(join(fake, 'rm'), '#!/bin/sh\ncase $* in *.download.*) : >"$HOME/removing"; sleep 1 ;; esac\nexec /bin/rm "$@"\n', { mode: 0o755 });
    publish('v6.4.2');
    const child = spawn('sh', [script], { detached: true, stdio: 'ignore', env: { HOME: home, PATH: `${fake}:/usr/local/bin:/usr/bin:/bin`, SHELL: '/bin/bash', JOINLET_RELEASES_URL: url } });
    const ended = new Promise((done) => child.once('exit', done));
    for (const mark of ['shell-pid', 'removing']) {
      await vi.waitFor(() => expect(existsSync(join(home, mark))).toBe(true), { timeout: 15_000 });
      process.kill(-child.pid!, 'SIGHUP');
    }
    await ended;
    expect(readdirSync(join(home, '.local/share/joinlet')).filter((name) => name.startsWith('.download.'))).toEqual([]);
  }, 30_000);

  it.each(['releases.atom', 'sha256', 'package'])('gives up with a clear message when the %s download stands still', async (which) => {
    publish('v6.5.0');
    publish('v6.5.1');
    const path = which === 'releases.atom' ? '/releases.atom' : `/releases/download/v6.5.1/${asset}${which === 'sha256' ? '.sha256' : ''}`;
    stuck.add(path);
    const home = newHome();
    try {
      const result = await install(home, { JOINLET_STALL_SECONDS: '1' });
      expect(result.code).toBe(1);
      expect(result.out).toContain('The download stopped moving');
      // Never a silent fall back to the version before.
      expect(existsSync(join(home, '.local/bin/joinlet'))).toBe(false);
    } finally { stuck.delete(path); }
  }, 30_000);

  it('waits for a version that is still being published', async () => {
    const home = newHome();
    // The release does not exist yet when the installer first asks for it.
    setTimeout(() => publish('v8.0.0'), 1500);
    const result = await install(home, { JOINLET_VERSION: 'v8.0.0' });
    expect(result.out).toContain('The version is being published');
    expect(result.code).toBe(0);
    expect(run(home)).toBe('v8.0.0');
  }, 30_000);

  it('gives up after the wait when the version never appears', async () => {
    const result = await install(newHome(), { JOINLET_VERSION: 'v9.9.9', JOINLET_WAIT_SECONDS: '5' });
    expect(result.code).toBe(1);
    expect(result.out).toContain('The version is being published');
    expect(result.out).toContain('in version v9.9.9');
  }, 30_000);

  it('installs a chosen version', async () => {
    const home = newHome();
    publish('v7.0.0');
    publish('v7.0.1');
    expect((await install(home, { JOINLET_VERSION: 'v7.0.0' })).code).toBe(0);
    expect(run(home)).toBe('v7.0.0');
    expect((await install(home, { JOINLET_VERSION: '../x' })).code).toBe(1);
    expect((await install(home, { JOINLET_VERSION: 'v0.0.0', JOINLET_WAIT_SECONDS: '0' })).out).toContain('in version v0.0.0');
  });
});
