import { describe, expect, it } from 'vitest';
import { addItem, newWorkspace } from '@strukt/workspace';
import { linkedItem, openFragment } from './openLink';

const data = addItem(addItem(newWorkspace('Nora'), 'diagram', 'Arquitetura').data, 'doc', 'Notas').data;

describe('openLink: a shared link opens the item the person was on', () => {
  it('writes a fragment for diagrams, docs and sketches, none for the Overview', () => {
    expect(openFragment('diagram', 'arquitetura')).toBe('#open=diagram/arquitetura');
    expect(openFragment('doc', 'a b')).toBe('#open=doc/a%20b');
    expect(openFragment('board', 'x')).toBe('');
    expect(openFragment('diagram', null)).toBe('');
  });

  it('reads it back only for an item this workspace has', () => {
    expect(linkedItem(openFragment('diagram', 'arquitetura'), data)).toEqual({ kind: 'diagram', slug: 'arquitetura' });
    expect(linkedItem('#open=doc/notas', data)).toEqual({ kind: 'doc', slug: 'notas' });
    expect(linkedItem('#open=diagram/outro', data)).toBeNull();
    expect(linkedItem('#open=board/x', data)).toBeNull();
    for (const hostile of ['#open=diagram/__proto__', '#open=diagram/constructor', '#open=diagram/%E0%A4%A', '#open=diagram/a/b', '', '#cite/a/b'])
      expect(linkedItem(hostile, data)).toBeNull();
  });
});
