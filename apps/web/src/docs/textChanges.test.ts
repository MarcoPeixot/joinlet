import { expect, test } from 'vitest';
import { textChanges } from './textChanges';

const apply = (old: string, next: string) => textChanges(old, next).reduceRight((text, c) => text.slice(0, c.from) + c.insert + text.slice(c.to), old);

test.each([
  ['', 'a'], ['a', ''], ['a\nb\nc\n', 'a\nB\nc\n'], ['a\nb', 'x\na\nb\ny'], ['um\ndois\ntrês\n', 'um no disco\ndois\ntrês no disco\n'], ['a\na\na', 'a\na'],
])('turns %j into %j', (old, next) => expect(apply(old, next)).toBe(next));

test('changes above and below the cursor leave the line in the middle alone', () => {
  const old = 'um\ndigitando\ntrês\n', next = 'um no disco\ndigitando\ntrês no disco\n';
  const cursor = old.indexOf('digitando') + 4;
  expect(textChanges(old, next).some((c) => c.from <= cursor && c.to > cursor - 1)).toBe(false);
});
