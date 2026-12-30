import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newWorkspace, workspaceFiles } from '@strukt/workspace';
import { createRemoteApp } from './app';

// A synthetic GitHub with just enough git data, counting every request it receives.
const sha = (text: string) => createHash('sha1').update(text).digest('hex');
const blobs = new Map<string, string>(), trees = new Map<string, Map<string, string>>(), commits = new Map<string, string>(), refs = new Map<string, string>();
const blob = (text: string) => { const id = sha(text); blobs.set(id, text); return id; };
const commit = (files: Map<string, string>) => {
  const tree = sha(JSON.stringify([...files])), id = sha('commit' + tree);
  trees.set(tree, new Map(files)); commits.set(id, tree); return id;
};
const note = '.arch/docs/note.md';
const files = new Map(Object.entries({ ...workspaceFiles(newWorkspace('repo')), 'docs/note.md': 'first', 'comments/doc-note.json': '[]', 'versions/a/1.json': '{}' }).map(([path, text]) => [`.arch/${path}`, blob(text)]));
refs.set('main', commit(files));
let hits = 0, down = false;
const entry = (path: string, id: string) => ({ path, type: 'blob', mode: '100644', sha: id, size: Buffer.byteLength(blobs.get(id)!) });
const github = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input)), path = decodeURIComponent(url.pathname), method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  const json = (value: unknown, status = 200) => Response.json(value, { status });
  if (url.hostname === 'github.com') return json({ access_token: 'synthetic', expires_in: 3600 });
  if (down) return json({ message: 'unavailable' }, 500);
  hits++;
  if (path === '/user') return json({ id: 4242, login: 'octo-synthetic' });
  if (path === '/repos/org/repo') return json({ id: 1, default_branch: 'main', permissions: { push: true } });
  if (path === '/repos/org/repo/pulls') return method === 'GET' ? json([]) : json({ html_url: 'https://github.com/org/repo/pull/1' });
  let match = path.match(/\/git\/ref\/heads\/(.+)$/);
  if (match) return refs.has(match[1]!) ? json({ object: { sha: refs.get(match[1]!) } }) : json({}, 404);
  if (path.endsWith('/git/refs') && method === 'POST') { refs.set(body.ref.replace('refs/heads/', ''), body.sha); return json({}); }
  match = path.match(/\/git\/refs\/heads\/(.+)$/);
  if (match) { refs.set(match[1]!, body.sha); return json({}); }
  match = path.match(/\/git\/commits\/(.+)$/);
  if (match) return json({ tree: { sha: commits.get(match[1]!) }, parents: [] });
  match = path.match(/\/git\/trees\/(.+)$/);
  if (match) {
    const [id, sub] = match[1]!.split(':'), all = trees.get(id!)!;
    if (url.searchParams.has('recursive')) return json({ tree: [...all].filter(([p]) => p.startsWith(`${sub}/`)).map(([p, b]) => entry(p.slice(sub!.length + 1), b)) });
    return json({ tree: [{ path: '.arch', type: 'tree', mode: '040000', sha: `${id}:.arch` }] });
  }
  match = path.match(/\/git\/blobs\/(.+)$/);
  if (match) return json({ encoding: 'base64', content: Buffer.from(blobs.get(match[1]!)!).toString('base64') });
  if (path.endsWith('/git/blobs')) return json({ sha: blob(Buffer.from(body.content, 'base64').toString('utf8')) });
  if (path.endsWith('/git/trees')) {
    const next = new Map(trees.get(body.base_tree));
    for (const change of body.tree) { if (change.sha === null) next.delete(change.path); else next.set(change.path, change.sha ?? blob(change.content)); }
    const id = sha(JSON.stringify([...next])); trees.set(id, next); return json({ sha: id });
  }
  if (path.endsWith('/git/commits')) { const id = sha(JSON.stringify(body)); commits.set(id, body.tree); return json({ sha: id }); }
  return json({ message: `Unexpected ${method} ${path}` }, 404);
}) as typeof fetch;

const dir = await mkdtemp(join(tmpdir(), 'joinlet-reads-'));
const remote = createRemoteApp({ deploymentMode: 'cloud', publicUrl: 'http://127.0.0.1', databasePath: join(dir, 'remote.sqlite'), encryptionKey: '5'.repeat(64), githubClientId: 'synthetic', githubClientSecret: 'synthetic', fetch: github });
const server = remote.app.listen(0, '127.0.0.1');
await new Promise<void>((done) => server.once('listening', done));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
type Snapshot = { files: string[]; contents: Record<string, string> };
try {
  // Cloud: everything a load needs in one answer, only for the session's own workspace.
  const account = remote.auth.accounts.register('reads@example.test', 'synthetic')!, session = remote.auth.createWebSession(account.id);
  const workspace = remote.hosted.store.workspaceFor(account.id);
  await remote.hosted.store.adapter(workspace).write('docs/note.md', 'cloud');
  await remote.hosted.store.adapter(workspace).write('versions/a/1.json', '{}');
  const cloud = (repo: string) => fetch(`${base}/api/remote/workspace?repo=${encodeURIComponent(repo)}&all=1`, { headers: { cookie: `joinlet_session=${session.token}` } });
  const answer = await (await cloud(workspace)).json() as Snapshot;
  assert.equal(answer.contents['docs/note.md'], 'cloud');
  assert.ok(answer.files.includes('versions/a/1.json'));
  assert.equal(answer.contents['versions/a/1.json'], undefined);
  const stranger = remote.auth.accounts.register('other@example.test', 'synthetic')!;
  assert.equal((await cloud(remote.hosted.store.workspaceFor(stranger.id))).status, 403);

  // GitHub repository: opening costs several requests, so single reads reuse one opening.
  const owner = remote.auth.accounts.register('github@example.test', 'synthetic')!, web = remote.auth.createWebSession(owner.id);
  const flow = remote.auth.startWebLogin(web.token);
  const linked = await remote.auth.finishWebLogin('synthetic', new URL(flow.url).searchParams.get('state')!, flow.verifier, web.token);
  assert.ok(remote.auth.selectWebRepo(web.token, linked.githubSession!, null, 'org/repo'));
  const headers = { cookie: `joinlet_session=${web.token}` };
  const { csrf } = await (await fetch(`${base}/api/remote/session`, { headers })).json() as { csrf: string };
  const get = async (query: string) => { const before = hits; const response = await fetch(`${base}/api/remote/workspace?repo=org%2Frepo${query}`, { headers }); const body = await response.json() as Snapshot & { text?: string }; assert.equal(response.status, 200, JSON.stringify(body)); return { body, calls: hits - before }; };
  const save = (text: string, expected: string) => fetch(`${base}/api/remote/workspace`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'x-strukt-csrf': csrf }, body: JSON.stringify({ repo: 'org/repo', path: 'docs/note.md', text, expected }) });

  const whole = await get('&all=1');
  assert.equal(whole.body.contents['docs/note.md'], 'first');
  assert.equal(whole.body.contents['comments/doc-note.json'], undefined);
  assert.ok(whole.body.files.includes('versions/a/1.json'));
  assert.equal((await get('&path=docs/note.md')).calls, 0, 'a file already read costs nothing');
  assert.equal((await get('&path=comments/doc-note.json')).calls, 1, 'a new file costs its own blob');
  assert.equal((await get('&path=nothing.json')).calls, 0);

  // A refused write means the branch moved: the next read must look again, or the app retries against stale text.
  assert.equal((await save('mine', 'not what is there')).status, 409);
  assert.ok((await get('&path=docs/note.md')).calls > 3);
  assert.equal((await save('saved', 'first')).status, 200);
  assert.equal((await get('&path=docs/note.md')).body.text, 'saved');

  // Someone else moves the branch: the revision check drops the old copy.
  const branch = [...refs.keys()].find((name) => name !== 'main')!;
  const moved = new Map(trees.get(commits.get(refs.get(branch)!)!)); moved.set(note, blob('theirs')); refs.set(branch, commit(moved));
  assert.equal((await get('&path=docs/note.md')).body.text, 'saved');
  assert.equal((await fetch(`${base}/api/remote/revision?repo=org%2Frepo`, { headers })).status, 200);
  assert.equal((await get('&path=docs/note.md')).body.text, 'theirs');
  // GitHub down: every route that answers 502 leaves a line that says where it failed.
  const lines: string[] = [], print = console.log;
  console.log = (line: string) => { lines.push(line); };
  down = true;
  const post = (path: string) => fetch(`${base}${path}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'x-strukt-csrf': csrf }, body: JSON.stringify({ repo: 'org/repo', path: 'docs/note.md', text: 'x' }) });
  const failing = [
    () => fetch(`${base}/api/remote/revision?repo=org%2Frepo`, { headers }),
    () => fetch(`${base}/api/remote/pr?repo=org%2Frepo`, { headers }),
    () => fetch(`${base}/api/remote/workspace?repo=org%2Frepo&all=1`, { headers }),
    () => post('/api/remote/init'),
    () => post('/api/remote/workspace'),
  ];
  for (const call of failing) assert.equal((await call()).status, 502);
  await new Promise((done) => setTimeout(done, 100));
  console.log = print;
  const logged = lines.map((line) => JSON.parse(line)).filter((entry) => entry.status === 502);
  assert.equal(logged.length, failing.length);
  for (const entry of logged) assert.match(String(entry.errorOrigin), /^apps\/remote\//, JSON.stringify(entry));
  down = false;
  remote.drain();
  console.log('Joinlet workspace reads smoke passed');
} finally {
  server.close(); remote.auth.close(); await rm(dir, { recursive: true, force: true });
}
