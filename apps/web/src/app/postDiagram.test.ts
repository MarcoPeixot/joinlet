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
  it('comes from our own address, with every element placed and the name as its title', async () => {
    const fetch = answer(github);
    const { title, snapshot } = await readPost('como-funciona-o-github');
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/posts/como-funciona-o-github.json', expect.objectContaining({ redirect: 'error' }));
    expect(title).toBe('Como funciona o github');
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
    ['a page instead of the file', '<!doctype html><title>Joinlet</title>'],
    ['cut JSON', github.slice(0, 400)],
    ['a property the code panel refuses', JSON.stringify({ version: 1, nodes: [{ id: 'a', onclick: 'x' }] })],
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
