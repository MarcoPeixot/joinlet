/**
 * The real Cloud server over a workspace whose generated context passes the 1 MB file limit: one diagram with long
 * descriptions and one document. Started again on the same database it keeps everything, like a restart.
 */
import { emptyModel } from '@strukt/core';
import { MANIFEST_PATH, addItem, newWorkspace, printManifest, serializeDiagram } from '@strukt/workspace';
import { createRemoteApp } from '../../../remote/src/app';
import { createRemoteCollaboration } from '../../../remote/src/collaboration';

const options = { deploymentMode: 'cloud' as const, publicUrl: process.env.TEST_ORIGIN!, databasePath: process.env.TEST_DATABASE!, encryptionKey: '7'.repeat(64) };
const remote = createRemoteApp(options), collaboration = createRemoteCollaboration(options, remote.auth, remote.hosted);

let token = process.env.TEST_TOKEN;
if (!token) {
  const account = remote.auth.accounts.register('contexto@example.test', 'synthetic');
  token = remote.auth.createWebSession(account.id).token;
  const storage = remote.hosted!.store.adapter(remote.hosted!.store.workspaceFor(account.id));
  const model = emptyModel();
  for (let index = 0; index < 300; index++) {
    model.elements[`n${index}`] = { kind: 'node', id: `n${index}`, description: 'x'.repeat(2000) };
    model.order.push(`n${index}`);
  }
  const snapshot = { model, layout: { nodes: {}, edges: {} } };
  const withDiagram = addItem(newWorkspace('contexto'), 'diagram', 'Grande', snapshot).data;
  const { manifest } = addItem(withDiagram, 'doc', 'Nota', 'inicio\n').data;
  const files = serializeDiagram(snapshot);
  await storage.write('diagrams/grande.strukt.json', files.json);
  await storage.write('diagrams/grande.layout.json', files.layout);
  await storage.write('docs/nota.md', 'inicio\n');
  await storage.write(MANIFEST_PATH, printManifest(manifest));
}

const server = remote.app.listen(Number(new URL(options.publicUrl).port), '127.0.0.1', () => console.log(JSON.stringify({ token })));
server.on('upgrade', (request, socket, head) => void collaboration.upgrade(request, socket, head));
process.once('SIGTERM', () => void collaboration.shutdown().finally(() => process.exit(0)));
