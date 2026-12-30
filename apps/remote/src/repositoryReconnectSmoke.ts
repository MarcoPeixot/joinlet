// Reconnecting a folder that is behind the Joinlet (older commit, a new diagram source) must end synchronized or
// waiting for the person on screen, never silently stuck. `bun apps/remote/src/repositoryReconnectSmoke.ts [runs]`
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRemoteApp } from './app';

const runs = Number(process.argv[2] ?? 1), cli = new URL('../../cli/src/main.ts', import.meta.url).pathname;

async function once(run: number) {
  const root = await mkdtemp(join(tmpdir(), 'joinlet-behind-')), config = await mkdtemp(join(tmpdir(), 'joinlet-behind-config-'));
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'package.json'), '{"name":"behind-project"}');
  await writeFile(join(root, 'src', 'api.ts'), 'export const api=true;\n');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  const remote = createRemoteApp({ publicUrl: 'http://127.0.0.1', databasePath: join(config, 'remote.sqlite'), encryptionKey: '2'.repeat(64) });
  const owner = remote.auth.accounts.register('behind@example.test', 'synthetic')!, session = remote.auth.createWebSession(owner.id), workspace = remote.hosted.store.workspaceFor(owner.id);
  const server = remote.app.listen(0, '127.0.0.1');
  await new Promise<void>((done) => server.once('listening', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const request = (path: string, body?: unknown) => fetch(origin + path, { method: body === undefined ? 'GET' : 'POST', headers: { cookie: `joinlet_session=${session.token}`, 'x-strukt-csrf': session.csrf, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const storage = remote.hosted.store.adapter(workspace);
  const save = async (path: string, text: string) => assert.equal((await request('/api/remote/workspace', { repo: workspace, path, text, expected: await storage.read(path) })).status, 200, path);
  type State = { id: string; phase: string; pendingWrites: number; conflicts: string[]; error?: string };
  const state = async () => ((await (await request('/api/repositories')).json()) as { connections: State[] }).connections[0];
  let child: ReturnType<typeof spawn> | undefined, output = '';
  const second = `${root}-second`;
  const start = (pair?: string, dir = root, settings = config) => {
    child = spawn('bun', [cli, 'connect', '--dir', dir, '--cloud-url', origin, ...(pair ? ['--pair', pair] : [])], { env: { ...process.env, NODE_ENV: 'test', LANG: 'pt_BR.UTF-8', LC_ALL: '', STRUKT_CONFIG_DIR: settings }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [child.stdout!, child.stderr!]) stream.on('data', (chunk) => { output += String(chunk); });
  };
  const stop = async () => { if (!child || child.exitCode !== null) return; const exited = new Promise((done) => child!.once('exit', done)); child.kill('SIGTERM'); await exited; };
  const wait = async (what: string, check: () => Promise<boolean>, ms = 30_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await check()) return; await new Promise((done) => setTimeout(done, 200)); }
    throw Error(`run ${run}: ${what}. State: ${JSON.stringify(await state())}\n${output.slice(-1500)}`);
  };
  const synced = async () => { const s = await state(); return !!s && s.pendingWrites === 0 && s.phase === 'paused'; };
  /** Every item is listed and has its file, both in the Joinlet and in the folder. */
  const allListed = async (when: string, slugs: string[]) => {
    const fileOf = (slug: string) => slug.startsWith('doc-') ? `docs/${slug}.md` : `diagrams/${slug}.strukt.json`;
    const listed = (text: string | null) => { const m = JSON.parse(text ?? '{}') as { docs?: { slug: string }[]; diagrams?: { slug: string }[] }; return [...(m.docs ?? []), ...(m.diagrams ?? [])].map((e) => e.slug); };
    const disk = (path: string) => readFile(join(root, '.arch', path), 'utf8').catch(() => null);
    const missing = async () => {
      const cloud = listed(await storage.read('strukt.json')), folder = listed(await disk('strukt.json')), out: string[] = [];
      for (const slug of slugs) {
        if (!cloud.includes(slug)) out.push(`${slug} not listed in the Joinlet`);
        if (!folder.includes(slug)) out.push(`${slug} not listed in the folder`);
        if ((await storage.read(fileOf(slug))) === null) out.push(`${slug} has no file in the Joinlet`);
        // A file waiting for a choice stays as the folder has it until then.
        if ((await disk(fileOf(slug))) === null && !(await state())!.conflicts.includes(fileOf(slug))) out.push(`${slug} has no file in the folder`);
      }
      return out;
    };
    const end = Date.now() + 30_000;
    let left = await missing();
    while (left.length && Date.now() < end) { await new Promise((done) => setTimeout(done, 300)); left = await missing(); }
    assert.deepEqual(left, [], `run ${run}, ${when}`);
  };
  try {
    start(((await (await request('/api/connectors/pairing', {})).json()) as { code: string }).code);
    await wait('first synchronization', synced);
    git('add', '-A'); git('commit', '-qm', 'first');
    const manifest = JSON.parse((await storage.read('strukt.json'))!);
    for (let n = 1; n <= 6; n++) { manifest.docs.push({ slug: `doc-${n}`, title: `Doc ${n}` }); await save(`docs/doc-${n}.md`, `# Doc ${n}\n`); }
    for (let n = 1; n <= 7; n++) {
      manifest.diagrams.push({ slug: `agent-${n}`, title: `Agent ${n}` });
      await save(`diagrams/agent-${n}.strukt.json`, JSON.stringify({ version: 1, nodes: [{ id: `n${n}` }] }, null, 2) + '\n');
    }
    await save('strukt.json', JSON.stringify(manifest, null, 2) + '\n');
    await wait('cloud content on disk', async () => (await synced()) && !!(await readFile(join(root, '.arch', 'diagrams', 'agent-7.strukt.json'), 'utf8').catch(() => '')));
    await stop();
    await save('docs/doc-1.md', '# Doc 1\n\nEdited in the Joinlet.\n');
    git('add', '-A'); git('commit', '-qm', 'second'); git('checkout', '-q', 'HEAD~1');
    await writeFile(join(root, 'flow.mmd'), 'flowchart LR\n  A[Pedido] --> B[Fila]\n');
    start();
    const settled = async () => { const s = await state(); return !!s && (s.conflicts.length > 0 || (s.pendingWrites === 0 && s.phase !== 'conflict' && s.phase !== 'error')); };
    await wait('not settled after reconnecting', settled, 45_000);
    await new Promise((done) => setTimeout(done, 3000));
    await wait('unsettled again', settled, 45_000);
    const everything = [...[1, 2, 3, 4, 5, 6].map((n) => `doc-${n}`), ...[1, 2, 3, 4, 5, 6, 7].map((n) => `agent-${n}`)];
    await allListed('after the older checkout', everything);
    assert.match((await storage.read('docs/doc-1.md'))!, /Edited in the Joinlet/);
    const final = (await state())!;
    // The choice the screen offers ends the matter: the edit reaches the folder.
    for (const path of final.conflicts) {
      const seen = (await (await request(`/api/repositories/${final.id}/conflicts?path=${encodeURIComponent(path)}`)).json()) as { version: string };
      assert.equal((await request(`/api/repositories/${final.id}/conflicts`, { path, choice: 'cloud', version: seen.version })).status, 200);
    }
    await wait('synchronized after the choice', async () => { const s = (await state())!; return s.pendingWrites === 0 && !s.conflicts.length; });
    assert.match(await readFile(join(root, '.arch', 'docs', 'doc-1.md'), 'utf8'), /Edited in the Joinlet/);
    // The other direction: items created while the connector is off, then `git checkout --force` back to the newer commit.
    await allListed('after the choice', everything);
    git('checkout', '-q', '-b', 'work'); git('add', '-A'); git('commit', '-qm', 'all items');
    await stop();
    const list = JSON.parse((await storage.read('strukt.json'))!) as { docs: { slug: string; title: string }[] };
    for (const n of [7, 8]) { list.docs.push({ slug: `doc-${n}`, title: `Doc ${n}` }); await save(`docs/doc-${n}.md`, `# Doc ${n}\n`); }
    await save('strukt.json', JSON.stringify(list, null, 2) + '\n');
    git('checkout', '-q', '--force', '-b', 'old', 'HEAD~1');
    start();
    await allListed('older commit again', [...everything, 'doc-7', 'doc-8']);
    await stop();
    git('checkout', '-q', '--force', 'work');
    start();
    await allListed('after git checkout --force', [...everything, 'doc-7', 'doc-8']);
    await wait('synchronized', async () => { const s = (await state())!; return s.pendingWrites === 0 && !s.conflicts.length; });
    // Switching branches with the connector running: the Joinlet follows the folder, and switching back restores it.
    git('add', '-A'); git('commit', '-qm', 'third', '--allow-empty');
    git('checkout', '-q', '-b', 'other');
    await writeFile(join(root, '.arch', 'docs', 'only-here.md'), '# Only on this branch\n');
    git('add', '-A'); git('commit', '-qm', 'branch doc');
    await wait('branch file in the Joinlet', async () => !!(await storage.read('docs/only-here.md')) && (await synced()));
    git('checkout', '-q', 'work');
    await wait('branch file gone with the branch', async () => !(await storage.read('docs/only-here.md')) && (await synced()));
    assert.match((await storage.read('docs/doc-1.md'))!, /Edited in the Joinlet/);
    git('checkout', '-q', 'other');
    await wait('branch file back with the branch', async () => !!(await storage.read('docs/only-here.md')) && (await synced()));
    // A second computer cannot take a workspace that one is connected to.
    assert.equal((await request('/api/connectors/pairing', {})).status, 400);
    // After the first disconnects, the second joins the same workspace with its own copy, and nothing leaves the Joinlet.
    await request(`/api/repositories/${final.id}/disconnect`, {});
    await stop();
    const first = await storage.list();
    execFileSync('git', ['clone', '-q', '--branch', 'work', root, second]);
    await rm(join(second, '.arch'), { recursive: true, force: true });
    start(((await (await request('/api/connectors/pairing', {})).json()) as { code: string }).code, second, join(config, 'second'));
    await wait('second computer synchronized', async () => (await synced()) && !!(await readFile(join(second, '.arch', 'docs', 'doc-1.md'), 'utf8').catch(() => '')));
    for (const path of first) assert(await storage.read(path) !== null, `run ${run}: ${path} left the Joinlet when the second computer joined`);
    console.log(`run ${run}: ok (${final.conflicts.length ? 'waiting for a choice: ' + final.conflicts.join(', ') : 'synchronized'})`);
    return true;
  } finally {
    await stop(); remote.drain(); server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    remote.auth.close();
    await rm(second, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); await rm(config, { recursive: true, force: true });
  }
}

let passed = 0;
for (let run = 1; run <= runs; run++) if (await once(run).catch((error) => { console.log(String(error.message ?? error)); return false; })) passed++;
console.log(`${passed} of ${runs} runs passed`);
process.exit(passed === runs ? 0 : 1);
