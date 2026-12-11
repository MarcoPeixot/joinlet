// `joinlet connect` with no code: the real CLI process, the real consent page and loopback callback, real SQLite.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRemoteApp } from './app';

const root = await mkdtemp(join(tmpdir(), 'joinlet-browser-project-')), config = await mkdtemp(join(tmpdir(), 'joinlet-browser-config-'));
await mkdir(join(root, '.git'));
await mkdir(join(root, 'src'));
await writeFile(join(root, 'package.json'), '{"name":"browser-project"}');
await writeFile(join(root, 'src', 'api.ts'), 'export const api=true;\n');
const options = { publicUrl: 'http://127.0.0.1', databasePath: join(config, 'remote.sqlite'), encryptionKey: '3'.repeat(64) };
const remote = createRemoteApp(options);
const owner = remote.auth.accounts.register('browser@example.test', 'synthetic')!, session = remote.auth.createWebSession(owner.id);
const server = remote.app.listen(0, '127.0.0.1');
await new Promise<void>((done) => server.once('listening', done));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const cookie = `joinlet_session=${session.token}`;
const main = new URL('../../cli/src/main.ts', import.meta.url).pathname;
const env = { ...process.env, NODE_ENV: 'test', STRUKT_CONFIG_DIR: config, JOINLET_BROWSER: 'none', JOINLET_CLOUD_URL: origin };
const wait = async <T>(check: () => Promise<T | undefined | false>) => {
  const end = Date.now() + 20_000;
  while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise((done) => setTimeout(done, 150)); }
  throw Error(`Browser connect smoke timed out:\n${output}`);
};
let output = '';
let child: ReturnType<typeof spawn> | undefined;
const start = () => {
  output = '';
  // No --dir and no --cloud-url: the project is the current folder.
  child = spawn('bun', [main, 'connect'], { cwd: join(root, 'src'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout!.on('data', (data) => { output += data; });
  child.stderr!.on('data', (data) => { output += data; });
};
const stop = async () => {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise<void>((done) => { const timer = setTimeout(() => { child?.kill('SIGKILL'); done(); }, 3000); child!.once('exit', () => { clearTimeout(timer); done(); }); });
};
const status = () => new Promise<{ code: number | null; text: string }>((done) => {
  const run = spawn('bun', [main, 'status'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  run.stdout!.on('data', (data) => { text += data; });
  run.on('exit', (code) => done({ code, text }));
});
try {
  assert.match((await status()).text, /Não conectada/);
  // A server released before the page existed: fail at once with the way out.
  const old = createServer((_request, response) => { response.statusCode = 404; response.end(); });
  await new Promise<void>((done) => old.listen(0, '127.0.0.1', done));
  env.JOINLET_CLOUD_URL = `http://127.0.0.1:${(old.address() as { port: number }).port}`;
  start();
  await wait(async () => child!.exitCode !== null);
  assert.match(output, /ainda não autoriza pelo navegador/);
  old.close();
  env.JOINLET_CLOUD_URL = origin;
  start();
  const url = new URL(await wait(async () => output.match(/http:\/\/127\.0\.0\.1:\d+\/connect\?\S+/)?.[0]));
  // Signed out: asks to sign in and creates nothing.
  assert.match(await (await fetch(url)).text(), /Já entrei, continuar/);
  const form = await (await fetch(url, { headers: { cookie } })).text();
  assert(form.includes(`Novo workspace “${basename(root)}”`));
  const fields = { ...Object.fromEntries(url.searchParams), csrf: session.csrf, workspace: 'new' };
  const post = (body: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(`${origin}/connect`, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body) });
  assert.equal((await post({ ...fields, csrf: 'forged' })).status, 403);
  assert.equal((await post(fields, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post({ ...fields, port: '80' })).status, 403);
  assert.equal((await post({ ...fields, workspace: 'cloud:someone-else' })).status, 400);
  assert.equal(remote.hosted.store.listWorkspaces(owner.id, false).length, 0);
  const done = await (await post(fields)).text();
  const callback = done.match(/url=(http:\/\/127\.0\.0\.1:[^"]+)"/)![1]!.replaceAll('&amp;', '&');
  assert.equal((await fetch(callback)).status, 200);
  const workspace = (await wait(async () => remote.hosted.store.listWorkspaces(owner.id, false)[0]));
  await wait(async () => (await remote.hosted.store.adapter(workspace.id).read('diagrams/repository.strukt.json'))?.includes('browser-project'));
  assert.match(output, new RegExp(`conectado a "${basename(root)}"`));
  const running = await wait(async () => { const result = await status(); return result.code === 0 && /Última sincronização/.test(result.text) && result; });
  assert(running.text.includes(`workspace "${basename(root)}"`));
  await stop();
  assert.equal((await status()).code, 1);
  // Second run: the saved connection is enough, no authorization.
  start();
  await wait(async () => /Joinlet conectado/.test(output));
  assert(!output.includes('/connect?'));
  await stop();
  // A code issued for a challenge is refused with another verifier.
  const other = remote.hosted.store.createWorkspace(owner.id, 'Outro');
  const issued = await (await post({ ...fields, workspace: other, challenge: createHash('sha256').update('right').digest('hex') })).text();
  const code = issued.match(/code=([A-F0-9]{24})/)![1]!;
  const claim = (verifier?: string) => fetch(`${origin}/api/repository-connector/claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, verifier }) });
  assert.notEqual((await claim('wrong')).status, 200);
  assert.notEqual((await claim('right')).status, 200, 'a failed attempt burns the code');
  console.log('Joinlet browser connect smoke passed');
} finally {
  await stop();
  remote.drain();
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
  remote.auth.close();
  await rm(root, { recursive: true, force: true });
  await rm(config, { recursive: true, force: true });
}
process.exit(0);
