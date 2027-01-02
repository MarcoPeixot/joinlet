import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { IconGlyph } from './IconGlyph';
import { loadIcon } from './registry';

it('always draws something where an element has an icon, and says which name is unknown', async () => {
  for (const name of ['rails', 'no-such-icon', ' ']) {
    await loadIcon(name);
    expect(renderToStaticMarkup(<IconGlyph name={name} size={20} />), name).toMatch(/<svg [^>]*width="20".*<(path|circle|rect)\b/);
  }
  expect(renderToStaticMarkup(<IconGlyph name="no-such-icon" size={20} />)).toContain('title="Ícone desconhecido: no-such-icon"');
  expect(renderToStaticMarkup(<IconGlyph name="rails" size={20} />)).not.toContain('title=');
});
