import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { remoteChanges } from './remoteChanges';
import type { DeltaOp } from './remoteChanges';
import { textChanges } from './textChanges';

/** The changes the editor gets when `write` changes the shared text. */
function changesOf(before: string, write: (text: Y.Text) => void) {
  const text = new Y.Doc().getText('content');
  text.insert(0, before);
  let delta: DeltaOp[] = [];
  text.observe((event) => { delta = event.delta; });
  text.doc!.transact(() => write(text));
  return remoteChanges(before.replaceAll('\r\n', '\n'), text.toString().replaceAll('\r\n', '\n'), delta);
}
const touches = (changes: { from: number; to: number }[], at: number) => changes.some((c) => c.from <= at && c.to >= at);

test('one replacement spanning two edits leaves the line between them alone', () => {
  const before = 'um\ndigitando\ntrês\n';
  const changes = changesOf(before, (text) => { text.delete(0, before.length); text.insert(0, 'um no disco\ndigitando\ntrês no disco\n'); });
  expect(changes).toHaveLength(2);
  expect(touches(changes, before.indexOf('digitando') + 4)).toBe(false);
});

test('two small edits in one line keep their own places', () => {
  const before = 'começo digitando fim';
  const changes = changesOf(before, (text) => { text.insert(before.length, '!'); text.insert(0, '> '); });
  expect(changes).toEqual([{ from: 0, to: 0, insert: '> ' }, { from: before.length, to: before.length, insert: '!' }]);
});

test('a text with \\r\\n still lands', () => {
  const changes = changesOf('a\r\nb\r\nc', (text) => text.insert(7, 'x'));
  expect(changes).toEqual([{ from: 5, to: 5, insert: 'x' }]);
});

test('an emoji is never cut in half', () => {
  expect(textChanges('a \u{1F600} b', 'a \u{1F603} b')).toEqual([{ from: 2, to: 4, insert: '\u{1F603}' }]);
});

test('a \\r\\n text adds no line to an editor', () => {
  expect(textChanges('um\ndois', 'um\r\ndois!\r\n')).toEqual([{ from: 7, to: 7, insert: '!\n' }]);
});
