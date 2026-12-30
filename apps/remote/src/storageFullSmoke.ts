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
  // Nearly full: a copy into the trash is never refused, so deleting always works, and the trash gives way to saves.
  const files = async () => (await adapter.list()).filter(path => path.startsWith('trash/')).sort();
  for (const [id, day] of [['old', 1], ['new', 2]] as const) {
    await adapter.write(`trash/${id}/docs/a.md`, big);
    await adapter.write(`trash/${id}/item.json`, JSON.stringify({ deletedAt: new Date(Date.now() - (3 - day) * 1000).toISOString() }));
  }
  assert.equal((await files()).length, 4);
  await adapter.batch!([{ path: 'docs/more.md', text: 'x'.repeat(500_000), expected: null }]);
  assert.ok(!(await files()).some(path => path.startsWith('trash/old/')), 'the oldest copy leaves first');
  await adapter.write('trash/gone/item.json', JSON.stringify({ deletedAt: new Date(Date.now() - 31 * 86_400_000).toISOString() }));
  remote.hosted.store.expireTrash();
  assert.ok(!(await files()).some(path => path.startsWith('trash/gone/')), 'thirty days and it goes');
  console.log('Joinlet storage full smoke passed');
} finally { remote.auth.close(); }
