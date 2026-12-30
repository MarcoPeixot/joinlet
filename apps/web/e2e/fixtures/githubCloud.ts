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
  // Some minutes go by: the worker looks at the repository again.
  if (action === 'later') { offset += 6 * 60_000; }
  const branch = github.pulls.at(-1)?.head.ref;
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
