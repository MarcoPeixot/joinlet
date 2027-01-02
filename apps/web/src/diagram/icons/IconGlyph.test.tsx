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

it('puts a plate behind a logo the card would swallow, without changing its color or its size', async () => {
  for (const name of ['mysql', 'github', 'server']) await loadIcon(name);
  const draw = (name: string, legibleOn: 'light' | 'dark') => renderToStaticMarkup(<IconGlyph name={name} size={20} legibleOn={legibleOn} />);
  expect(draw('mysql', 'dark')).toMatch(/^<svg width="20" height="20" [^>]*fill="#4479A1"[^>]*style="flex:none;background:#ffffff;border-radius:3px;box-shadow:0 0 0 var\(--logo-edge, 3px\) #ffffff"/);
  expect(draw('mysql', 'light')).toMatch(/^<svg width="20" height="20" [^>]*fill="#4479A1"[^>]*style="flex:none"/);
  // Only a logo in its own colors asks the card to drop the tint behind it.
  expect(['mysql', 'github', 'server'].map((name) => draw(name, 'dark').includes('data-logo'))).toEqual([true, false, false]);
});
