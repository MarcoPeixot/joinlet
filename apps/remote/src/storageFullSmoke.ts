import assert from 'node:assert/strict';
import { createRemoteApp } from './app';

// A full workspace says the limit, what is in use and what takes the room.
const remote = createRemoteApp({ deploymentMode: 'cloud', publicUrl: 'http://127.0.0.1', encryptionKey: '6'.repeat(64), databasePath: ':memory:' });
try {
  const owner = remote.auth.accounts.register('full@example.test', 'synthetic')!;
  const adapter = remote.hosted.store.adapter(remote.hosted.store.workspaceFor(owner.id));
  const big = 'x'.repeat(999_000);
  let message = '';
  for (let i = 0; i < 30 && !message; i++) await adapter.write(`docs/big-${i}.md`, big).catch(error => { message = String(error.message); });
  assert.match(message, /Workspace storage limit reached: 2\d\.\d MB of 25\.0 MB in use\. Largest: docs\/big-\d+\.md \(976 KB\)/);
  await assert.rejects(() => adapter.batch!([{ path: 'docs/more.md', text: big, expected: null }]), /of 25\.0 MB in use/);
  // A batch that only frees room is never refused.
  await adapter.batch!([{ path: 'docs/big-0.md', text: null, expected: big }]);
  // The trash has its own room: copying into a full workspace works, saving never takes anything out of it, and only a
  // new deletion that passes its quota drops the oldest.
  await adapter.write('docs/more.md', 'x'.repeat(500_000));
  const trashed = () => adapter.trashFiles!();
  const put = async (id: string, ago: number) => {
    await adapter.write(`.joinlet-trash/${id}/docs/a.md`, big);
    await adapter.write(`.joinlet-trash/${id}/item.json`, JSON.stringify({ deletedAt: new Date(Date.now() - ago).toISOString() }));
  };
  for (let i = 0; i < 28; i++) await put(`t${i}`, 28_000 - i * 1000);
  assert.ok((await trashed()).length < 56 && !(await trashed()).some(path => path.startsWith('.joinlet-trash/t0/')), 'the oldest copy leaves first');
  assert.ok((await trashed()).some(path => path.startsWith('.joinlet-trash/t27/')));
  assert.ok(!(await adapter.list()).some(path => path.includes('trash')), 'never listed with the files');
  const before = await trashed();
  await adapter.batch!([{ path: 'docs/more.md', text: 'y'.repeat(600_000), expected: 'x'.repeat(500_000) }]);
  assert.deepEqual(await trashed(), before, 'a save takes nothing out of the trash');
  await put('gone', 31 * 86_400_000);
  remote.hosted.store.expireTrash();
  assert.ok(!(await trashed()).some(path => path.startsWith('.joinlet-trash/gone/')), 'thirty days and it goes');
  // Whoever deletes the workspace, an older server included, takes its trash: the database does it.
  remote.auth.database.query('DELETE FROM hosted_workspaces').run();
  assert.equal((remote.auth.database.query('SELECT COUNT(*) AS n FROM hosted_trash').get() as { n: number }).n, 0);
  console.log('Joinlet storage full smoke passed');
} finally { remote.auth.close(); }
