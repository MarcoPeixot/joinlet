// The real Claude Code CLI with its own HOME and config folder: the machine's ~/.claude and keychain are never touched.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, log } from './helpers';

export function claudeHome(name: string) {
  const home = join(ROOT, 'e2e-data/cc', name);
  rmSync(home, { recursive: true, force: true });
  mkdirSync(join(home, '.claude'), { recursive: true });
  const env = { PATH: process.env.PATH!, TERM: 'xterm', HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), BROWSER: join(home, 'bin/open') };
  // A stand-in for the person's browser: it only records the address Claude Code asked to open.
  mkdirSync(join(home, 'bin'));
  writeFileSync(join(home, 'bin/open'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${join(home, 'opened')}'\n`, { mode: 0o755 });
  env.PATH = `${join(home, 'bin')}:${env.PATH}`;
  // Claude Code keeps the OAuth client in the keychain: give this HOME its own throwaway one (the search list it
  // changes is read from $HOME/Library/Preferences, so the machine's keychain settings are untouched).
  const keychain = join(home, 'Library/Keychains/login.keychain-db');
  mkdirSync(join(home, 'Library/Keychains'), { recursive: true });
  mkdirSync(join(home, 'Library/Preferences'), { recursive: true });
  for (const args of [['create-keychain', '-p', 'x', keychain], ['list-keychains', '-d', 'user', '-s', keychain], ['default-keychain', '-d', 'user', '-s', keychain], ['set-keychain-settings', keychain]]) execFileSync('security', args, { env });
  const run = (...args: string[]) => {
    let out: string;
    try { out = execFileSync('claude', args, { env, cwd: home, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { out = `${(e as { stdout?: string }).stdout ?? ''}${(e as { stderr?: string }).stderr ?? ''}`; }
    log(`$ claude ${args.join(' ')}\n${out}`);
    return out;
  };
  /** `claude mcp login` as the screen says, in a pseudo-terminal. */
  const login = async (visit: (url: string) => Promise<string | void>) => {
    const child = spawn('python3', ['-I', '-c', 'import pty,sys; pty.spawn(sys.argv[1:])', 'claude', 'mcp', 'login', 'joinlet'], { env, cwd: home });
    let out = '';
    child.stdout.on('data', d => { out += String(d); });
    const done = new Promise<void>(resolve => child.once('exit', () => resolve()));
    const clean = () => out.replace(/\u001b\[[0-9;?]*[a-zA-Z]|\u001b\][^\u0007]*\u0007/g, '');
    let url: string | undefined;
    for (let i = 0; i < 150 && !url; i++) { await new Promise(r => setTimeout(r, 200)); url = existsSync(join(home, 'opened')) ? readFileSync(join(home, 'opened'), 'utf8').split('\n').find(l => l.startsWith('http')) : undefined; }
    rmSync(join(home, 'opened'), { force: true });
    if (!url) { child.kill(); throw new Error(`no authorization URL: ${clean()}`); }
    const paste = await visit(url);
    if (paste) child.stdin.write(`${paste}\r`);
    const timer = setTimeout(() => child.kill(), 30_000);
    await done; clearTimeout(timer);
    log('$ claude mcp login joinlet\n' + clean().replace(/(code|state|code_challenge)=[\w.-]+/g, '$1=…'));
    return clean();
  };
  const item = () => {
    try {
      const dump = execFileSync('security', ['dump-keychain', keychain], { env, encoding: 'utf8' });
      const service = /"svce"<blob>="(Claude Code[^"]*credentials[^"]*)"/.exec(dump)?.[1];
      const acct = /"acct"<blob>="([^"]*)"/.exec(dump)?.[1];
      if (!service || !acct) return null;
      const raw = execFileSync('security', ['find-generic-password', '-s', service, '-a', acct, '-w', keychain], { env, encoding: 'utf8' }).trim();
      return { service, acct, all: JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'hex').toString('utf8')) };
    } catch { return null; }
  };
  const tokens = () => Object.values((item()?.all.mcpOAuth ?? {}) as Record<string, { accessToken: string; refreshToken: string; clientId: string; expiresAt: number }>)[0] ?? null;
  const saveTokens = (patch: (t: { expiresAt: number }) => void) => {
    const { service, acct, all } = item()!;
    patch(Object.values(all.mcpOAuth)[0] as { expiresAt: number });
    execFileSync('security', ['add-generic-password', '-U', '-s', service, '-a', acct, '-X', Buffer.from(JSON.stringify(all)).toString('hex'), keychain], { env });
  };
  return { home, run, login, tokens, saveTokens };
}
