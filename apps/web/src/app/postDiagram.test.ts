import { afterEach, describe, expect, it, vi } from 'vitest';
import github from '../../public/posts/como-funciona-o-github.json?raw';
import { readPost } from './postDiagram';

const MISSING = /não existe ou está com defeito|does not exist or is damaged/, OFFLINE = /não foi possível baixar|could not be downloaded/i;
const answer = (body: string, status = 200) => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(body, { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
afterEach(() => vi.unstubAllGlobals());

describe('the diagram of a post', () => {
  it('comes from our own address, with every element placed and the title its file brings', async () => {
    const fetch = answer(github);
    const { title, snapshot } = await readPost('como-funciona-o-github');
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/posts/como-funciona-o-github.json', expect.objectContaining({ redirect: 'error' }));
    expect(title).toBe('Como funciona o GitHub');
    expect(snapshot.model.order).toHaveLength(8);
    expect(Object.keys(snapshot.layout.nodes).sort()).toEqual([...snapshot.model.order].sort());
  });

  it.each(['', 'GitHub', 'café', 'a_b', 'a.b', 'a b', 'a/b', '../remote', '..%2fremote', '//evil.test/x', 'https://evil.test/x', 'a\n', 'a'.repeat(51)])('never asks the server for the name %j', async (name) => {
    const fetch = answer(github);
    await expect(readPost(name)).rejects.toThrow(MISSING);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('accepts the longest name, whose link still has fewer than 80 characters', async () => {
    answer(github);
    const name = 'a1-'.repeat(17).slice(0, 50);
    expect((await readPost(name)).snapshot.model.order).toHaveLength(8);
    expect(`https://app.joinlet.co/?post=${name}`.length).toBeLessThan(80);
  });

  it.each([
    ['Como o Nubank faz deploy: canário & reversão', 'Como o Nubank faz deploy: canário & reversão'],
    ['  iFood  ', 'iFood'],
    ['é'.repeat(120), 'é'.repeat(120)],
    [undefined, 'Como funciona o pix'],
    ['', 'Como funciona o pix'],
    [' \n ', 'Como funciona o pix'],
    ['a'.repeat(121), 'Como funciona o pix'],
    ['Pix <img src=x onerror=alert(1)>', 'Como funciona o pix'],
    ['Pix\nem duas linhas', 'Como funciona o pix'],
    ['Pix \u202exip', 'Como funciona o pix'],
    [42, 'Como funciona o pix'],
    [{ toString: 'Pix' }, 'Como funciona o pix'],
  ])('with the title %j is called %j', async (title, shown) => {
    answer(JSON.stringify({ title, version: 1, nodes: [{ id: 'a' }] }));
    const post = await readPost('como-funciona-o-pix');
    expect(post.title).toBe(shown);
    expect(post.snapshot.model.order).toEqual(['a']);
  });

  it.each([
    ['a page instead of the file', '<!doctype html><title>Joinlet</title>'],
    ['cut JSON', github.slice(0, 400)],
    ['a property the code panel refuses', JSON.stringify({ version: 1, nodes: [{ id: 'a', onclick: 'x' }] })],
    ['the same property in a file with a title', JSON.stringify({ title: 'Pix', version: 1, nodes: [{ id: 'a', onclick: 'x' }] })],
    ['another property beside the title', JSON.stringify({ title: 'Pix', onclick: 'x', version: 1, nodes: [{ id: 'a' }] })],
    ['a title inside an element', JSON.stringify({ version: 1, nodes: [{ id: 'a', title: 'Pix' }] })],
    ['a title and no diagram', JSON.stringify({ title: 'Pix' })],
    ['nothing in JSON', 'null'],
    ['a list', '[]'],
    ['only text', '"Pix"'],
    ['nothing to show', JSON.stringify({ version: 1, style: { direction: 'down' }, nodes: [] })],
  ])('refuses %s', async (_case, body) => {
    answer(body);
    await expect(readPost('post')).rejects.toThrow(MISSING);
  });

  it('tells a file that does not exist from a server that cannot answer', async () => {
    answer('Not found', 404);
    await expect(readPost('post')).rejects.toThrow(MISSING);
    answer('{"error":"Joinlet is restarting."}', 503);
    await expect(readPost('post')).rejects.toThrow(OFFLINE);
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    await expect(readPost('post')).rejects.toThrow(OFFLINE);
  });
});
