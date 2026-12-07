import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { addItem, loadWorkspace, newWorkspace, workspaceFiles } from '@strukt/workspace';
import { writeWorkspace } from '@strukt/workspace/fs';
import { createRemoteApp } from '../../../remote/src/app';
import { createRemoteCollaboration } from '../../../remote/src/collaboration';

// The real hosted service with a synthetic GitHub (in-memory git data for org/repo), for the browser e2e.
const sha = (s: string) => createHash('sha1').update(s).digest('hex');
type Entry = { path: string; type: string; sha: string; size?: number; mode: string };
const blobs = new Map<string, string>(), trees = new Map<string, Entry[]>(), flatTrees = new Map<string, Map<string, string>>();
const commits = new Map<string, { tree: { sha: string }; parents: string[] }>(), refs = new Map<string, string>();
const pulls: unknown[] = [];
const blob = (text: string) => { const id = sha(text); blobs.set(id, text); return id; };
function tree(files: Map<string, string>): string {
  const children = new Map<string, Map<string, string>>(), entries: Entry[] = [];
  for (const [path, id] of files) {
    const i = path.indexOf('/');
    if (i < 0) entries.push({ path, type: 'blob', sha: id, size: Buffer.byteLength(blobs.get(id)!), mode: '100644' });
    else { const dir = path.slice(0, i); if (!children.has(dir)) children.set(dir, new Map()); children.get(dir)!.set(path.slice(i + 1), id); }
  }
  for (const [name, nested] of children) entries.push({ path: name, type: 'tree', sha: tree(nested), mode: '040000' });
  entries.sort((a, b) => a.path.localeCompare(b.path));
  const id = sha(JSON.stringify(entries)); trees.set(id, entries); flatTrees.set(id, new Map(files)); return id;
}
const commit = (files: Map<string, string>, parents: string[] = []) => { const id = sha(JSON.stringify([...files]) + parents.join('')); commits.set(id, { tree: { sha: tree(files) }, parents }); return id; };
refs.set('main', commit(new Map(Object.entries(workspaceFiles(newWorkspace('apontech'))).map(([path, text]) => [`.arch/${path}`, blob(text)]))));

const github = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input)), path = decodeURIComponent(url.pathname), method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  const json = (value: unknown, status = 200) => Response.json(value, { status });
  if (url.hostname === 'github.com' && path === '/login/oauth/access_token') return json({ access_token: 'synthetic', expires_in: 3600 });
  if (path === '/user') return json({ id: 4242, login: 'octo-synthetic' });
  if (path === '/repos/org/repo') return json({ id: 1, default_branch: 'main', permissions: { push: true } });
  if (path === '/repos/org/repo/pulls') return method === 'GET' ? json(pulls) : json({ html_url: 'https://github.com/org/repo/pull/1' });
  const ref = path.match(/^\/repos\/org\/repo\/git\/ref\/heads\/(.+)$/);
  if (ref) return refs.has(ref[1]!) ? json({ object: { sha: refs.get(ref[1]!) } }) : json({}, 404);
  if (path === '/repos/org/repo/git/refs' && method === 'POST') { refs.set(body.ref.replace('refs/heads/', ''), body.sha); return json({}); }
  const patch = path.match(/^\/repos\/org\/repo\/git\/refs\/heads\/(.+)$/);
  if (patch) { refs.set(patch[1]!, body.sha); return json({}); }
  const getCommit = path.match(/^\/repos\/org\/repo\/git\/commits\/(.+)$/); if (getCommit) return json(commits.get(getCommit[1]!));
  const getTree = path.match(/^\/repos\/org\/repo\/git\/trees\/(.+)$/);
  if (getTree) return json({ tree: url.searchParams.has('recursive') ? [...flatTrees.get(getTree[1]!)!].map(([p, id]) => ({ path: p, type: 'blob', sha: id, size: Buffer.byteLength(blobs.get(id)!), mode: '100644' })) : trees.get(getTree[1]!) });
  const getBlob = path.match(/^\/repos\/org\/repo\/git\/blobs\/(.+)$/); if (getBlob) return json({ encoding: 'base64', content: Buffer.from(blobs.get(getBlob[1]!)!).toString('base64') });
  if (path === '/repos/org/repo/git/blobs' && method === 'POST') return json({ sha: blob(Buffer.from(body.content, 'base64').toString('utf8')) });
  if (path === '/repos/org/repo/git/trees' && method === 'POST') { const files = new Map(flatTrees.get(body.base_tree)); for (const change of body.tree) { if (change.sha === null) files.delete(change.path); else files.set(change.path, change.sha); } return json({ sha: tree(files) }); }
  if (path === '/repos/org/repo/git/commits' && method === 'POST') { const id = sha(JSON.stringify(body)); commits.set(id, { tree: { sha: body.tree }, parents: body.parents }); return json({ sha: id }); }
  console.error(`Unexpected synthetic GitHub request ${method} ${url.pathname}`);
  return json({ message: 'Not Found' }, 404);
}) as typeof fetch;

const origin = process.env.TEST_ORIGIN!;
const options = { deploymentMode: 'cloud' as const, publicUrl: origin, databasePath: process.env.TEST_DATABASE!, encryptionKey: '7'.repeat(64), githubClientId: 'synthetic', githubClientSecret: 'synthetic', fetch: github };
const remote = createRemoteApp(options), collab = createRemoteCollaboration(options, remote.auth, remote.hosted);

// Account A edits its Cloud workspace "loja"; account B is on GitHub repository org/repo and owns two Cloud workspaces.
const a = remote.auth.accounts.register('cloud-agent@example.test', 'synthetic')!, sessionA = remote.auth.createWebSession(a.id);
const loja = remote.hosted.store.workspaceFor(a.id), storage = remote.hosted.store.adapter(loja);
const manifest = JSON.parse((await storage.read('strukt.json'))!); manifest.name = 'loja'; await storage.write('strukt.json', JSON.stringify(manifest));
// A diagram with content (an empty one shows the start card over the canvas) and the edit link the Share dialog offers.
await writeWorkspace(storage, addItem((await loadWorkspace(storage))!.data, 'diagram', 'Arquitetura').data);
await storage.write('diagrams/arquitetura.strukt.json', JSON.stringify({ nodes: [{ id: 'Web' }, { id: 'API' }], connections: [{ from: 'Web', to: 'API' }] }));
await storage.write('diagrams/arquitetura.layout.json', JSON.stringify({ nodes: { Web: { x: 60, y: 80 }, API: { x: 320, y: 120 } } }));
remote.hosted.store.createInvite(remote.hosted.store.access(sessionA), { name: 'Link de colaboração', role: 'edit', ttl: 'never' });
const b = remote.auth.accounts.register('github-mode@example.test', 'synthetic')!, sessionB = remote.auth.createWebSession(b.id);
remote.hosted.store.createWorkspace(b.id, 'Projeto Cloud'); remote.hosted.store.createWorkspace(b.id, 'Outro projeto');
const flow = remote.auth.startWebLogin(sessionB.token);
const linked = await remote.auth.finishWebLogin('synthetic', new URL(flow.url).searchParams.get('state')!, flow.verifier, sessionB.token);
if (!remote.auth.selectWebRepo(sessionB.token, linked.githubSession!, null, 'org/repo')) throw Error('GitHub mode was not selected.');

// Production sits behind Caddy, which adds its own CSP and referrer policy to every response: browsers enforce both.
const PROXY_HEADERS = { 'content-security-policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'", 'referrer-policy': 'no-referrer' };
const server = createServer((req, res) => {
  const writeHead = res.writeHead.bind(res);
  res.writeHead = ((...args: Parameters<typeof res.writeHead>) => {
    for (const [name, value] of Object.entries(PROXY_HEADERS)) { const own = res.getHeader(name); res.setHeader(name, own === undefined ? value : [value, ...[own].flat().map(String)]); }
    return writeHead(...args);
  }) as typeof res.writeHead;
  remote.app(req, res);
}).listen(Number(new URL(origin).port), '127.0.0.1', () => console.log(JSON.stringify({ tokenA: sessionA.token, loja, tokenB: sessionB.token })));
server.on('upgrade', (req, socket, head) => void collab.upgrade(req, socket, head));
process.once('SIGTERM', () => process.exit(0));
