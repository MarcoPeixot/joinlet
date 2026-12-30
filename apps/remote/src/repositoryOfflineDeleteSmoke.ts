// What is deleted on the computer while the connector is off stays deleted when it comes back; a checkout of an
// older commit deletes nothing, and a listed item with no file never stops the rest.
// `bun apps/remote/src/repositoryOfflineDeleteSmoke.ts`
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, cp, rename, chmod, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createRemoteApp } from './app';

const cli = new URL('../../cli/src/main.ts', import.meta.url).pathname;

async function scenario(withGit: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'joinlet-off-')), config = await mkdtemp(join(tmpdir(), 'joinlet-off-config-'));
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'package.json'), '{"name":"off-project"}');
  await writeFile(join(root, 'src', 'api.ts'), 'export const api=true;\n');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, stdio: 'ignore' });
  if (withGit) { git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'code'); }
  const remote = createRemoteApp({ publicUrl: 'http://127.0.0.1', databasePath: join(config, 'remote.sqlite'), encryptionKey: '3'.repeat(64) });
  const owner = remote.auth.accounts.register('off@example.test', 'synthetic')!, session = remote.auth.createWebSession(owner.id), workspace = remote.hosted.store.workspaceFor(owner.id);
  /** While `failing`, uploads get a 503, as with the network out or the server restarting. */
  let failing = false, refused = 0;
  const server = createServer((req, res) => {
    if (failing && req.url === '/api/repository-connector/update') { refused++; req.resume(); res.statusCode = 503; res.end(); } else remote.app(req, res);
  }).listen(0, '127.0.0.1');
  await new Promise<void>((done) => server.once('listening', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const request = (path: string, body?: unknown) => fetch(origin + path, { method: body === undefined ? 'GET' : 'POST', headers: { cookie: `joinlet_session=${session.token}`, 'x-strukt-csrf': session.csrf, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const storage = remote.hosted.store.adapter(workspace);
  const save = async (path: string, text: string) => assert.equal((await request('/api/remote/workspace', { repo: workspace, path, text, expected: await storage.read(path) })).status, 200, path);
  type State = { id: string; phase: string; pendingWrites: number; conflicts: string[]; error?: string; pending: string[] };
  const state = async () => ((await (await request('/api/repositories')).json()) as { connections: State[] }).connections[0];
  let child: ReturnType<typeof spawn> | undefined, output = '';
  const start = (pair?: string) => {
    child = spawn('bun', [cli, 'connect', '--dir', root, '--cloud-url', origin, ...(pair ? ['--pair', pair] : [])], { env: { ...process.env, GIT_TRACE: join(config, 'git.trace'), NODE_ENV: 'test', LANG: 'pt_BR.UTF-8', LC_ALL: '', STRUKT_CONFIG_DIR: config }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [child.stdout!, child.stderr!]) stream.on('data', (chunk) => { output += String(chunk); });
  };
  const stop = async () => { if (!child || child.exitCode !== null) return; const exited = new Promise((done) => child!.once('exit', done)); child.kill('SIGTERM'); await exited; };
  const disk = (path: string) => readFile(join(root, '.arch', path), 'utf8').catch(() => null);
  const slugs = (text: string | null) => ((JSON.parse(text ?? '{}') as { docs?: { slug: string }[] }).docs ?? []).map((entry) => entry.slug);
  const wait = async (what: string, check: () => Promise<boolean>) => {
    const end = Date.now() + 30_000;
    while (Date.now() < end) { if (await check()) return; await new Promise((done) => setTimeout(done, 200)); }
    throw Error(`${withGit ? 'git' : 'no git'}: ${what}. State: ${JSON.stringify(await state())}\nCloud: ${await storage.read('strukt.json')}\n${output.slice(-1500)}`);
  };
  const settled = async () => { const s = await state(); return !!s && s.pendingWrites === 0 && (s.phase === 'paused' || s.phase === 'review'); };
  /** Listed and with its file on both sides, or neither. */
  const is = async (slug: string, there: boolean) => {
    const path = `docs/${slug}.md`;
    return slugs(await storage.read('strukt.json')).includes(slug) === there && slugs(await disk('strukt.json')).includes(slug) === there
      && ((await storage.read(path)) !== null) === there && ((await disk(path)) !== null) === there;
  };
  const delist = async (slug: string) => {
    const manifest = JSON.parse((await disk('strukt.json'))!) as { docs: { slug: string }[] };
    manifest.docs = manifest.docs.filter((entry) => entry.slug !== slug);
    await writeFile(join(root, '.arch', 'strukt.json'), JSON.stringify(manifest, null, 2) + '\n');
  };
  const erase = async (slug: string) => { await delist(slug); await rm(join(root, '.arch', `docs/${slug}.md`)); };
  /** Stops, lets `change` happen, reconnects and gives the exchange time to finish. */
  const reconnect = async (what: string, change: () => Promise<void>, check: () => Promise<boolean>) => {
    await stop(); await change(); start();
    await wait(what, check);
    await new Promise((done) => setTimeout(done, 3000));
    await wait(`${what}, and it stays`, check);
  };
  const add = async (...added: string[]) => {
    const manifest = JSON.parse((await storage.read('strukt.json'))!);
    for (const slug of added) { manifest.docs.push({ slug, title: slug }); await save(`docs/${slug}.md`, `# ${slug}\n`); }
    await save('strukt.json', JSON.stringify(manifest, null, 2) + '\n');
    await wait(`${added.join()} on disk`, async () => (await settled()) && (await is(added.at(-1)!, true)));
  };
  try {
    start(((await (await request('/api/connectors/pairing', {})).json()) as { code: string }).code);
    await wait('first synchronization', settled);
    await add('same', 'file-only', 'edited', 'pulled', 'kept', 'late');

    // Idle, it runs no Git.
    await new Promise((done) => setTimeout(done, 3000));
    const traced = async () => (await readFile(join(config, 'git.trace'), 'utf8').catch(() => '')).length;
    const before = await traced();
    await new Promise((done) => setTimeout(done, 3000));
    assert.equal(await traced(), before, 'git runs while idle');

    // Same commit, or a folder without Git: what is missing was deleted.
    await reconnect('deleted while off', () => erase('same'), () => is('same', false));
    await reconnect('file deleted, entry left', () => rm(join(root, '.arch', 'docs/file-only.md')), () => is('file-only', false));

    // Edited in the Joinlet while it was deleted here: the person chooses.
    await reconnect('conflict', async () => { await erase('edited'); await save('docs/edited.md', '# edited in the Joinlet\n'); },
      async () => !!(await state())?.conflicts.includes('docs/edited.md'));
    assert.equal(await storage.read('docs/edited.md'), '# edited in the Joinlet\n');
    assert.equal(await disk('docs/edited.md'), null);

    if (withGit) {
      git('add', '-A'); git('commit', '-qm', 'architecture');
      await new Promise((done) => setTimeout(done, 3000));
      // A colleague's deletion, pulled while off.
      await reconnect('deleted by a newer commit', async () => { await erase('pulled'); git('add', '-A'); git('commit', '-qm', 'colleague'); }, () => is('pulled', false));
      // An older commit: nothing is deleted.
      await add('newer');
      git('add', '-A'); git('commit', '-qm', 'newer');
      await new Promise((done) => setTimeout(done, 3000));
      await reconnect('older checkout', async () => { git('checkout', '-qf', 'HEAD~1'); assert.equal(await disk('docs/newer.md'), null); }, async () => (await is('newer', true)) && (await is('kept', true)));
    }

    // Updating from a connector that kept no memory: as before, the file comes back.
    await reconnect('no memory', async () => {
      const folder = join(config, 'connectors');
      for (const name of await readdir(folder)) if (name.endsWith('.sent')) await rm(join(folder, name));
      await erase('late');
    }, () => is('late', true));

    // `.arch` created again (cloned over, restored): what the new one lacks was not deleted.
    await add('recopied');
    await reconnect('.arch created again', async () => {
      const arch = join(root, '.arch'), copy = join(root, '.arch-copy');
      await cp(arch, copy, { recursive: true }); await rm(join(copy, 'docs/recopied.md'));
      await rm(arch, { recursive: true }); await rename(copy, arch);
    }, () => is('recopied', true));

    // `.arch` removed, the first upload of the new one fails and the connector restarts: nothing is deleted.
    await stop(); await rm(join(root, '.arch'), { recursive: true });
    failing = true; start();
    await wait('upload refused', async () => refused > 0 && (await disk('strukt.json')) !== null);
    await stop(); failing = false;
    await reconnect('.arch removed, upload failed', async () => {}, async () => (await is('recopied', true)) && (await is('kept', true)) && (await is('late', true)));

    // Entry removed first, file seconds later, connector running: it leaves the list and nothing stops.
    await delist('kept');
    await wait('entry back', async () => slugs(await disk('strukt.json')).includes('kept'));
    await rm(join(root, '.arch', 'docs/kept.md'));
    await wait('removed in two steps', async () => (await settled()) && (await is('kept', false)));

    // A listed item that never had a file waits; the rest keeps synchronizing.
    const manifest = JSON.parse((await disk('strukt.json'))!);
    manifest.docs.push({ slug: 'ghost', title: 'Ghost' });
    await writeFile(join(root, '.arch', 'strukt.json'), JSON.stringify(manifest, null, 2) + '\n');
    await wait('ghost listed', async () => slugs(await storage.read('strukt.json')).includes('ghost'));
    await writeFile(join(root, 'src', 'worker.ts'), 'export const worker=true;\n');
    await writeFile(join(root, '.arch', 'docs', 'late.md'), '# late\n\nStill arriving.\n');
    await wait('the rest still arrives', async () => (await storage.read('docs/late.md'))?.includes('Still arriving') === true && (await settled()));
    await new Promise((done) => setTimeout(done, 3000));
    assert.notEqual((await state())!.phase, 'error');
    assert.equal(await storage.read('docs/ghost.md'), null);
    assert.equal(await disk('docs/ghost.md'), null);
    if (withGit) return;

    // A bad file never stops the others, is never read as deleted, and is named: on screen and once in the terminal.
    await add('locked', 'large', 'linked');
    const arch = join(root, '.arch'), names = ['docs/Anotação.md', 'docs/minha nota.md', 'docs/🚀.md'];
    const bad = ['docs/locked.md', 'docs/large.md', 'docs/linked.md', 'sketches/closed', ...names];
    const cloud = async () => Promise.all(['locked', 'large', 'linked'].map((slug) => storage.read(`docs/${slug}.md`)));
    const listed = async () => (await state())!.pending.filter((line) => line.startsWith('Left out'));
    const mark = output.length, said = (path: string) => output.slice(mark).split(`Ficou de fora: .arch/${path} (`).length - 1;
    for (const path of names) await writeFile(join(arch, path), '# note\n');
    for (const path of ['.DS_Store', 'docs/.DS_Store', 'docs/late.md~']) await writeFile(join(arch, path), 'junk');
    await mkdir(join(arch, 'sketches', 'closed'), { recursive: true }); await mkdir(join(arch, 'docs', '.hidden'));
    await chmod(join(arch, 'sketches', 'closed'), 0); await chmod(join(arch, 'docs', '.hidden'), 0);
    await chmod(join(arch, 'docs/locked.md'), 0);
    await writeFile(join(arch, 'docs/large.md'), 'x'.repeat(1_500_000));
    await rm(join(arch, 'docs/linked.md')); await writeFile(join(root, 'elsewhere.md'), '# elsewhere\n'); await symlink(join(root, 'elsewhere.md'), join(arch, 'docs/linked.md'));
    await writeFile(join(arch, 'docs/late.md'), '# late\n\nArrives past the bad ones.\n');
    const unharmed = async () => {
      await wait('every bad file is listed', async () => (await listed()).length === bad.length);
      for (const path of bad) assert.equal((await listed()).filter((line) => line.endsWith(`: ${path}`)).length, 1, path);
      assert.deepEqual(await cloud(), ['# locked\n', '# large\n', '# linked\n']);
      assert.notEqual((await state())!.phase, 'error', (await state())!.error);
    };
    await wait('the others arrive', async () => (await storage.read('docs/late.md'))?.includes('past the bad ones') === true);
    await unharmed();
    await new Promise((done) => setTimeout(done, 3000));
    for (const path of bad) assert.equal(said(path), 1, `said once: ${path}\n${output.slice(mark)}`);
    await stop(); start();
    await new Promise((done) => setTimeout(done, 5000));
    await unharmed();
    // Edited in the Joinlet while it stays out: the file is not written over; it gets the edit once it can.
    await save('docs/locked.md', '# edited in the Joinlet\n');
    await new Promise((done) => setTimeout(done, 3000));
    await chmod(join(arch, 'docs/locked.md'), 0o644);
    assert.equal(await disk('docs/locked.md'), '# locked\n');
    await wait('permission back', async () => (await disk('docs/locked.md')) === '# edited in the Joinlet\n' && !(await listed()).some((line) => line.endsWith('locked.md')));

    // Each leaves the list and goes up as soon as it is put right.
    await chmod(join(arch, 'sketches', 'closed'), 0o755);
    await writeFile(join(arch, 'docs/large.md'), '# large\n\nSmall again.\n');
    await rm(join(arch, 'docs/linked.md')); await writeFile(join(arch, 'docs/linked.md'), '# linked\n\nA copy.\n');
    await rename(join(arch, 'docs/minha nota.md'), join(arch, 'docs/minha-nota.md'));
    await rm(join(arch, 'docs/Anotação.md')); await rm(join(arch, 'docs/🚀.md'));
    await wait('all put right', async () => (await listed()).length === 0 && (await storage.read('docs/large.md'))?.includes('Small again') === true
      && (await storage.read('docs/linked.md'))?.includes('A copy') === true && (await storage.read('docs/minha-nota.md')) !== null);

    // Renamed to a name that stays out, or too large and renamed: not a deletion, before and after reconnecting.
    await add('minutes', 'growing');
    const kept = async (slug: string) => {
      await wait(`${slug} kept`, async () => (await state())!.pending.includes(`Kept in Joinlet, renamed to a file left out: docs/${slug}.md`));
      await new Promise((done) => setTimeout(done, 3000));
      assert.equal(await storage.read(`docs/${slug}.md`), `# ${slug}\n`);
    };
    await rename(join(arch, 'docs/minutes.md'), join(arch, 'docs/Anotação.md'));
    await kept('minutes');
    await writeFile(join(arch, 'docs/growing.md'), 'x'.repeat(1_500_000));
    await wait('too large', async () => (await listed()).some((line) => line.endsWith('docs/growing.md')));
    await rename(join(arch, 'docs/growing.md'), join(arch, 'docs/grown.md'));
    await kept('growing');
    // Saved as vim, JetBrains or an agent do, over the new name: another file, another text, still not a deletion.
    const resave = async (name: string, text: string) => { await writeFile(join(arch, 'docs', 'save.tmp'), text); await rename(join(arch, 'docs', 'save.tmp'), join(arch, 'docs', name)); };
    await resave('Anotação.md', '# rewritten\n'); await resave('grown.md', 'y'.repeat(1_500_000));
    await new Promise((done) => setTimeout(done, 3000));
    await kept('minutes'); await kept('growing');
    await stop(); await resave('Anotação.md', '# rewritten while off\n'); await resave('grown.md', 'z'.repeat(1_500_000)); start();
    await new Promise((done) => setTimeout(done, 3000));
    await kept('minutes'); await kept('growing');
    assert.equal(await disk('docs/minutes.md'), null);
    await rm(join(arch, 'docs/Anotação.md')); await rm(join(arch, 'docs/grown.md'));
    await wait('settled by deleting', async () => (await storage.read('docs/minutes.md')) === null && (await storage.read('docs/growing.md')) === null);

    // Renamed to an accepted name, as in the Finder: the document stays, with its text, until the file is deleted.
    await add('ata');
    const renamed = async (text = '# ata\n') => {
      await wait('ata kept', async () => (await state())!.pending.includes('Kept in Joinlet, the file seems to have been renamed: docs/ata.md'));
      await new Promise((done) => setTimeout(done, 3000));
      assert.equal(await storage.read('docs/ata.md'), text);
      assert.equal((await state())!.pendingWrites, 0, 'nothing queued for the old name');
      assert.ok(slugs(await storage.read('strukt.json')).includes('ata'));
    };
    await rename(join(arch, 'docs/ata.md'), join(arch, 'docs/ata-2.md'));
    await renamed();
    await resave('ata-2.md', '# saved over\n');
    await renamed();
    await stop(); start();
    await renamed();
    await rm(join(arch, 'docs/ata-2.md'));
    await wait('deleted by deleting the new file', async () => (await storage.read('docs/ata.md')) === null && !slugs(await storage.read('strukt.json')).includes('ata'));
    // A sketch too, and the analysis that runs meanwhile does not write an empty one under the old name.
    const listing = JSON.parse((await disk('strukt.json'))!);
    listing.sketches.push({ slug: 'draw', title: 'Draw' });
    await mkdir(join(arch, 'sketches'), { recursive: true });
    await writeFile(join(arch, 'sketches/draw.excalidraw'), '{"type":"excalidraw","version":2,"elements":[{"id":"MARK"}],"appState":{},"files":{}}\n');
    await writeFile(join(arch, 'strukt.json'), JSON.stringify(listing, null, 2) + '\n');
    await wait('sketch in cloud', async () => !!(await storage.read('sketches/draw.excalidraw'))?.includes('MARK') && (await settled()));
    await new Promise((done) => setTimeout(done, 3000));
    await rename(join(arch, 'sketches/draw.excalidraw'), join(arch, 'sketches/draw-2.excalidraw'));
    await wait('sketch kept', async () => (await state())!.pending.includes('Kept in Joinlet, the file seems to have been renamed: sketches/draw.excalidraw'));
    await writeFile(join(root, 'src', 'later.ts'), 'export const later=true;\n');
    await new Promise((done) => setTimeout(done, 8000));
    assert.equal(await disk('sketches/draw.excalidraw'), null);
    assert.ok((await storage.read('sketches/draw.excalidraw'))?.includes('MARK'));
    await rm(join(arch, 'sketches/draw-2.excalidraw'));
    await wait('sketch settled', async () => (await storage.read('sketches/draw.excalidraw')) === null);
    // Renamed and saved over, both while off.
    await add('notes');
    await stop(); await rename(join(arch, 'docs/notes.md'), join(arch, 'docs/notes-2.md')); await resave('notes-2.md', '# other\n'); start();
    await wait('notes kept', async () => (await state())!.pending.includes('Kept in Joinlet, the file seems to have been renamed: docs/notes.md'));
    await new Promise((done) => setTimeout(done, 3000));
    assert.equal(await storage.read('docs/notes.md'), '# notes\n');
    await rm(join(arch, 'docs/notes-2.md'));
    await wait('notes settled', async () => (await storage.read('docs/notes.md')) === null);

    // A main file the analysis cannot read stops the analysis, never the other files, also right after reconnecting.
    await chmod(join(arch, 'board.json'), 0);
    await writeFile(join(arch, 'docs/past-board.md'), '# past\n');
    await wait('arrives past board.json', async () => (await storage.read('docs/past-board.md')) !== null);
    await stop(); await writeFile(join(arch, 'docs/past-restart.md'), '# past\n'); start();
    await wait('arrives after reconnecting', async () => (await storage.read('docs/past-restart.md')) !== null);
    await wait('said in words', async () => (await state())!.error === 'A file left out of .arch stopped the diagram update.');
    assert.ok(await storage.read('board.json'));
    await chmod(join(arch, 'board.json'), 0o644);
    await wait('recovered', settled);
    await wait('the error leaves the screen', async () => !(await state())!.error);

    // The whole .arch without permission: said once, in words.
    const sofar = output.length;
    await chmod(arch, 0);
    await wait('the folder is named', async () => (await state())!.pending.includes('Left out, no permission to read it: .arch'));
    await new Promise((done) => setTimeout(done, 5000));
    await chmod(arch, 0o755);
    assert.equal(output.slice(sofar).split('Ficou de fora: .arch/ (').length - 1, 1, output.slice(sofar));
    assert.doesNotMatch(output.slice(sofar), /EACCES/);
    assert.ok(await storage.read('docs/past-board.md'));
    await wait('recovered again', async () => (await settled()) && (await listed()).length === 0);

    // Thousands of them still fit in the status the Joinlet stores.
    await Promise.all(Array.from({ length: 3000 }, (_, index) => writeFile(join(arch, 'docs', `nota número ${index} ${'x'.repeat(150)}.md`), '# n\n')));
    await wait('the list is bounded', async () => (await listed()).includes('Left out, more files not listed here: 2900'));
    assert.ok(JSON.stringify(await state()).length < 200_000);
    await chmod(join(arch, 'docs', '.hidden'), 0o755);
  } finally {
    await stop(); remote.drain(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); remote.auth.close();
    // A failed step may leave a folder without permission: that must not hide the failure.
    await rm(root, { recursive: true, force: true }).catch(() => {}); await rm(config, { recursive: true, force: true });
  }
}

await Promise.all([scenario(true), scenario(false)]);
console.log('Joinlet offline deletion smoke passed.');
process.exit(0);
