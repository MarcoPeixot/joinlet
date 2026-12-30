import { expect, it } from 'vitest';
import { renamedOut, type ArchScan, type Sent } from './connectorScan';

// Linux hands the inode of a deleted file to the next one created: that file says nothing about the deleted one.
it('does not keep a deleted document because a new file got its inode', async () => {
  const scan = (identity: string): ArchScan => ({ texts: new Map(), leftOut: new Map([['docs/new.md', 'large']]), isLeftOut: (path) => path === 'docs/new.md', inodes: new Map([['docs/new.md', identity]]) });
  const run = (identity: string) => renamedOut('/nowhere', scan(identity), ['docs/old.md'], new Map<string, Sent>([['docs/old.md', ['7:100', 'digest']]]));
  expect(await run('7:200')).toEqual([]);
  expect(await run('7:100')).toEqual(['docs/old.md']);
});
