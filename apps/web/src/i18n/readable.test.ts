import { expect, it, vi } from 'vitest';

const ENGLISH = ['Ask the owner of github.com/acme to add you.', 'See joinlet.com.', 'Not found', 'Request failed with status code 500'];

it.each(['pt', 'en'])('reads the language past addresses and missing full stops (%s)', async (lang) => {
  vi.stubGlobal('location', { search: `?lang=${lang === 'pt' ? 'pt-BR' : 'en'}` });
  vi.resetModules();
  const { serverText } = await import('./fromServer');
  const { DETAIL } = await import('./errors');
  const shown = (text: string) => !serverText(text).includes(DETAIL);
  // "See joinlet.com." has no word of either language: shown as it is.
  expect(ENGLISH.map(shown)).toEqual(lang === 'pt' ? [false, true, false, false] : [true, true, true, true]);
  vi.unstubAllGlobals();
});
