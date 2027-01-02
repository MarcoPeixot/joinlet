import { autoLayout, unplaced } from '@strukt/layout';
import { afterEach, describe, expect, it, vi } from 'vitest';
import github from '../../public/posts/como-funciona-o-github.json?raw';
import placed from '../../public/posts/como-funciona-o-github.layout.json?raw';
import { readPost } from './postDiagram';
import { askForPost } from './postVisit';

const MISSING = /não existe ou está com defeito|does not exist or is damaged/, OFFLINE = /não foi possível baixar|could not be downloaded/i;
/** `positions`: the answer for `<name>.layout.json`, which most posts do not have. */
const answer = (body: string, status = 200, positions: () => Response | Promise<Response> = () => new Response('Not found', { status: 404 })) => {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => url.endsWith('.layout.json') ? positions() : new Response(body, { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
vi.mock('@strukt/layout', async (original) => {
  const layout = await original<typeof import('@strukt/layout')>();
  return { ...layout, autoLayout: vi.fn(layout.autoLayout) };
});

describe('the diagram of a post', () => {
  it('comes from our own address, with every element placed and the title its file brings', async () => {
    const fetch = answer(github);
    const { title, snapshot } = await readPost('como-funciona-o-github');
    const ours = expect.objectContaining({ redirect: 'error' });
    expect(fetch.mock.calls).toEqual([['/posts/como-funciona-o-github.json', ours], ['/posts/como-funciona-o-github.layout.json', ours]]);
    expect(title).toBe('Como funciona o GitHub');
    expect(snapshot.model.order).toHaveLength(8);
    expect(Object.keys(snapshot.layout.nodes).sort()).toEqual([...snapshot.model.order].sort());
  });

  it('opens exactly where the file beside it says, and the one that comes with the app fits its diagram', async () => {
    const { nodes } = JSON.parse(placed) as { nodes: Record<string, { x: number; y: number }> };
    // Nowhere the layout would put it: these positions were read, not computed.
    for (const box of Object.values(nodes)) box.x += 12_000;
    answer(github, 200, () => new Response(JSON.stringify({ version: 1, nodes })));
    expect((await readPost('como-funciona-o-github')).snapshot.layout.nodes).toEqual(nodes);
  });

  it('needs no position for a group that has something inside', async () => {
    const nodes = { Fila: { x: 7, y: 9 } };
    answer(JSON.stringify({ version: 1, nodes: [{ id: 'Nuvem', type: 'group', children: [{ id: 'Fila' }] }] }), 200, () => new Response(JSON.stringify({ nodes })));
    expect((await readPost('post')).snapshot.layout.nodes).toEqual(nodes);
  });

  const box = { x: -2000, y: -2000, w: 204, h: 88 }, { voce: _voce, ...others } = (JSON.parse(placed) as { nodes: Record<string, object> }).nodes;
  it.each<[string, () => Response | Promise<Response>]>([
    ['are not there', () => new Response('Not found', { status: 404 })],
    ['cannot be answered', () => new Response('{"error":"Joinlet is restarting."}', { status: 503 })],
    ['do not download', () => { throw new TypeError('Failed to fetch'); }],
    ['never come', () => new Promise(() => {})],
    ['are a page', () => new Response('<!doctype html><title>Joinlet</title>')],
    ['are cut', () => new Response(placed.slice(0, 300))],
    ['are nothing in JSON', () => new Response('null')],
    ['miss an element', () => new Response(JSON.stringify({ nodes: { ...others, git: box } }))],
    ['have a broken one', () => new Response(JSON.stringify({ nodes: { ...others, git: box, voce: { x: '419', y: null } } }))],
    ['are of another version of the diagram', () => new Response(JSON.stringify({ nodes: { ...others, git: box, voce: box, redis: box } }))],
    ['leave a phone with nothing to see across', () => new Response(JSON.stringify({ nodes: { ...others, git: box, voce: { ...box, x: 6000 } } }))],
    ['leave a phone with nothing to see down', () => new Response(JSON.stringify({ nodes: { ...others, git: box, voce: { ...box, y: 9000 } } }))],
    ['make one huge', () => new Response(JSON.stringify({ nodes: { ...others, git: box, voce: { ...box, w: 1e300 } } }))],
    ['give one no size', () => new Response(JSON.stringify({ nodes: { ...others, git: box, voce: { ...box, w: 0 } } }))],
    ...[{ x: 1e9 }, { y: -1e9 }].map((far): [string, () => Response] => [`put the whole drawing too far away (${JSON.stringify(far)})`, () => new Response(JSON.stringify({ nodes: Object.fromEntries(Object.entries({ ...others, git: box, voce: box }).map(([id, at]) => [id, { ...at, ...far }])) }))]),
    ['name what every object has', () => new Response(JSON.stringify({ nodes: { ...others, git: box, voce: box, constructor: box } }))],
  ])('is laid out as always when its positions %s', async (_case, positions) => {
    answer(github, 200, positions);
    expect((await readPost('como-funciona-o-github')).snapshot.layout.nodes).toEqual((JSON.parse(placed) as { nodes: object }).nodes);
  });

  it('opens with the simple positions when it has none and the layout engine never comes', async () => {
    vi.useFakeTimers();
    vi.mocked(autoLayout).mockReturnValueOnce(new Promise(() => {}));
    answer(github);
    const opening = readPost('como-funciona-o-github');
    await vi.advanceTimersByTimeAsync(15_000);
    const { model, layout } = (await opening).snapshot;
    expect(unplaced(model, layout)).toEqual([]);
    expect(layout.nodes).not.toEqual((JSON.parse(placed) as { nodes: object }).nodes);
  });

  it('opens with the simple positions when it has none and the layout engine cannot be had', async () => {
    vi.mocked(autoLayout).mockRejectedValueOnce(new Error('Failed to fetch'));
    answer(github);
    const { model, layout } = (await readPost('como-funciona-o-github')).snapshot;
    expect(unplaced(model, layout)).toEqual([]);
  });

  it('takes what the app asked for as it started, and asks again the next time', async () => {
    const fetch = answer(github, 200, () => new Response(placed));
    askForPost('como-funciona-o-github');
    expect(fetch).toHaveBeenCalledTimes(2);
    await readPost('como-funciona-o-github');
    expect(fetch).toHaveBeenCalledTimes(2);
    await readPost('como-funciona-o-github');
    expect(fetch).toHaveBeenCalledTimes(4);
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
