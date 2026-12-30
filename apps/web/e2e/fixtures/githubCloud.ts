/** A Joinlet Cloud with its repository worker and a fake GitHub behind it, driven through a small control port. */
import { createServer } from 'node:http';
import { createServer as probeServer } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRemoteApp } from '../../../remote/src/app';
import { createRemoteCollaboration } from '../../../remote/src/collaboration';
import { createFakeGithub } from '../../../remote/src/fakeGithub';

const probe = probeServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const port = (probe.address() as { port: number }).port;
await new Promise<void>((done) => probe.close(() => done()));
const dir = await mkdtemp(join(tmpdir(), 'joinlet-github-cloud-'));
const origin = `http://127.0.0.1:${port}`;
const github = createFakeGithub();
github.refs.set(`feature/${'a-very-long-branch-name-that-does-not-fit-'.repeat(3)}end`, github.refs.get('main')!);
let offset = 0;
const options = {
  deploymentMode: 'cloud' as const, optionalLogin: true, publicUrl: origin, encryptionKey: 'd'.repeat(64),
  databasePath: join(dir, 'remote.sqlite'), githubClientId: 'synthetic', githubClientSecret: 'synthetic',
  fetch: github.fetch, now: () => Date.now() + offset, repositoryWorker: true,
};
const remote = createRemoteApp(options), collaboration = createRemoteCollaboration(options, remote.auth, remote.hosted);
const server = remote.app.listen(port, '127.0.0.1');
server.on('upgrade', (request, socket, head) => void collaboration.upgrade(request, socket, head));
const control = createServer((request, response) => {
  const action = request.url?.slice(1);
  if (action === 'archive' || action === 'unarchive') github.repo.archived = action === 'archive';
  if (action === 'merge') github.finish(1, 'merge');
  // A colleague adds a document on GitHub, listed in the manifest.
  const added = /^colleague\/(\w+)$/.exec(action ?? '')?.[1];
  if (added) {
    const work = github.pulls.at(-1)!.head.ref, manifest = JSON.parse(github.text(work, '.arch/strukt.json')!);
    manifest.docs.push({ slug: added.toLowerCase(), title: added });
    github.push(work, { '.arch/strukt.json': JSON.stringify(manifest, null, 2) + '\n', [`.arch/docs/${added.toLowerCase()}.md`]: `# ${added}\n` });
    // The base branch moves too, which is what makes the server look again by itself.
    github.push('main', { [`src/${added.toLowerCase()}.ts`]: 'export const added = true;\n' });
    offset += 6 * 60_000;
  }
  // The colleague deletes or rewrites a document on the work branch only: the next edit in Joinlet finds it.
  const [, what, name] = /^(drop|rewrite)\/(\w+)$/.exec(action ?? '') ?? [];
  if (name) {
    const work = github.pulls.at(-1)!.head.ref, slug = name.toLowerCase(), manifest = JSON.parse(github.text(work, '.arch/strukt.json')!);
    if (what === 'drop') manifest.docs = manifest.docs.filter((doc: { slug: string }) => doc.slug !== slug);
    github.push(work, { '.arch/strukt.json': JSON.stringify(manifest, null, 2) + '\n', [`.arch/docs/${slug}.md`]: what === 'drop' ? null : `# ${name}\n\nRewritten on GitHub.\n` });
  }
  // Some minutes go by: the worker looks at the repository again.
  if (action === 'later') { offset += 6 * 60_000; }
  const branch = github.pulls.at(-1)?.head.ref;
  // One document as GitHub (the pull request) and as the cloud have it.
  const doc = /^doc\/(\w+)$/.exec(action ?? '')?.[1];
  if (doc) {
    const slug = doc.toLowerCase(), cloud = remote.hosted.store.adapter(remote.repositories.queue.list()[0]!.workspace);
    const side = (text: string | null | undefined, manifest: string | null | undefined) => ({ text: text ?? null, listed: !!manifest && JSON.parse(manifest).docs.some((entry: { slug: string }) => entry.slug === slug) });
    void Promise.all([cloud.read(`docs/${slug}.md`), cloud.read('strukt.json')]).then(([text, manifest]) =>
      response.end(JSON.stringify({ github: side(github.text(branch!, `.arch/docs/${slug}.md`), github.text(branch!, '.arch/strukt.json')), cloud: side(text, manifest) })));
    return;
  }
  response.end(JSON.stringify({ published: branch ? github.text(branch, '.arch/strukt.json') : '', pulls: github.pulls.map((pull) => ({ number: pull.number, title: pull.title, state: pull.state })) }));
}).listen(0, '127.0.0.1', () => console.log(`${origin} http://127.0.0.1:${(control.address() as { port: number }).port}`));
process.once('SIGTERM', async () => {
  remote.drain();
  await collaboration.shutdown();
  server.closeAllConnections();
  control.close();
  await new Promise<void>((done) => server.close(() => done()));
  remote.auth.close();
  await rm(dir, { recursive: true, force: true });
  process.exit(0);
});
