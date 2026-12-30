import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { addItem, loadWorkspace } from '@strukt/workspace';
import { writeWorkspace } from '@strukt/workspace/fs';
import { createRemoteApp } from '../../../remote/src/app';
import { createRemoteCollaboration } from '../../../remote/src/collaboration';

// The real hosted service over one SQLite file that survives restarts, shut down on SIGTERM as main.ts does it.
const origin = process.env.TEST_ORIGIN!, database = process.env.TEST_DATABASE!, seed = `${database}.json`;
const first = !existsSync(seed);
const options = { deploymentMode: 'cloud' as const, publicUrl: origin, databasePath: database, encryptionKey: '7'.repeat(64), githubClientId: 'synthetic', githubClientSecret: 'synthetic' };
const remote = createRemoteApp(options), collaboration = createRemoteCollaboration(options, remote.auth, remote.hosted);

if (first) {
  const user = remote.auth.accounts.register('unsent@example.test', await Bun.password.hash('senha-do-teste!'))!;
  const workspace = remote.hosted.store.workspaceFor(user.id), storage = remote.hosted.store.adapter(workspace);
  let data = (await loadWorkspace(storage))!.data;
  data = addItem(data, 'doc', 'Plano').data;
  data = addItem(data, 'diagram', 'Mapa').data;
  await writeWorkspace(storage, data);
  await storage.write('docs/plano.md', 'base\n');
  await storage.write('diagrams/mapa.strukt.json', JSON.stringify({ nodes: [{ id: 'Web' }, { id: 'API' }], connections: [{ from: 'Web', to: 'API' }] }));
  await storage.write('diagrams/mapa.layout.json', JSON.stringify({ nodes: { Web: { x: 60, y: 80 }, API: { x: 360, y: 120 } } }));
  const outsider = remote.auth.accounts.register('outsider@example.test', 'synthetic')!;
  await writeFile(seed, JSON.stringify({ token: remote.auth.createWebSession(user.id).token, workspace, outsider: remote.auth.createWebSession(outsider.id).token }));
}

const server = remote.app.listen(Number(new URL(origin).port), '127.0.0.1', async () => console.log(await readFile(seed, 'utf8')));
server.on('upgrade', (request, socket, head) => void collaboration.upgrade(request, socket, head));
process.once('SIGTERM', async () => {
  remote.drain();
  server.close();
  await collaboration.shutdown().catch(() => {});
  remote.auth.close();
  process.exit(0);
});
