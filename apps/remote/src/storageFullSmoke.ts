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
  console.log('Joinlet storage full smoke passed');
} finally { remote.auth.close(); }
