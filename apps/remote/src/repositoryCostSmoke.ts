// An upload costs no more than its size, however many writes are waiting for the computer.
// `bun apps/remote/src/repositoryCostSmoke.ts`
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeBatch } from '@strukt/workspace/repository-transaction';
import { createRemoteApp } from './app';

const config = await mkdtemp(join(tmpdir(), 'joinlet-cost-'));
const remote = createRemoteApp({ publicUrl: 'http://127.0.0.1', databasePath: join(config, 'remote.sqlite'), encryptionKey: '4'.repeat(64) });
const owner = remote.auth.accounts.register('cost@example.test', 'synthetic')!, session = remote.auth.createWebSession(owner.id), workspace = remote.hosted.store.workspaceFor(owner.id);
const server = remote.app.listen(0, '127.0.0.1');
await new Promise<void>((done) => server.once('listening', done));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const post = async <T>(path: string, body: unknown, headers: Record<string, string>) => {
  const response = await fetch(origin + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.ok(response.ok, `${path} ${response.status}`);
  return (await response.json()) as T;
};
try {
  const { code } = await post<{ code: string }>('/api/connectors/pairing', {}, { cookie: `joinlet_session=${session.token}`, 'x-strukt-csrf': session.csrf });
  const { token } = await post<{ token: string }>('/api/repository-connector/claim', { code }, {});
  const files = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`docs/d${i}.md`, `# ${i}\n${'text\n'.repeat(4000)}`]));
  const upload = async () => {
    const started = performance.now();
    await post('/api/repository-connector/update', { status: { phase: 'ready' }, files }, { authorization: `Bearer ${token}` });
    return performance.now() - started;
  };
  await upload();
  const storage = remote.hosted.store.adapter(workspace);
  await writeBatch(storage, Object.entries(files).map(([path, text]) => ({ path, text: text + 'cloud\n', expected: text })));
  // The first queues 600 writes, the second finds them all waiting. Seconds each when every file read them all.
  for (const took of [await upload(), await upload()]) assert.ok(took < 4000, `upload took ${Math.round(took)} ms`);
  console.log('Joinlet upload cost smoke passed.');
} finally {
  remote.drain(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); remote.auth.close();
  await rm(config, { recursive: true, force: true });
}
process.exit(0);
