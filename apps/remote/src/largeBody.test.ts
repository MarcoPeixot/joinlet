import express from 'express';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { largeBodies, refuseTooManyNodes, tooManyNodes } from './largeBody';

const MB = 1024 * 1024;
let close = () => {};
afterEach(() => close());
async function serve(options: Parameters<typeof largeBodies>[0] = {}) {
  const app = express();
  app.use(largeBodies(options)(8 * MB, (req) => (req.header('x-who') ? req.header('x-who')! : null)));
  app.use(express.json({ limit: '1mb', inflate: false, verify: refuseTooManyNodes }));
  app.post('/', (req, res) => res.json({ length: req.body.x.length }));
  app.use((error: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => void res.status(error.status ?? 500).json({}));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  close = () => { server.closeAllConnections(); server.close(); };
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}
const big = JSON.stringify({ x: 'a'.repeat(2 * MB) });
const post = (url: string, body: string, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }).then(async (response) => ({ status: response.status, body: await response.json() as { length?: number; error?: string } }));
/** Sends the headers and part of a body, and leaves it open. */
function slow(url: string, who: string, sent: number) {
  const req = request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': String(4 * MB), 'x-who': who } });
  const status = new Promise<number>((done) => req.on('response', (res) => { res.resume(); done(res.statusCode!); }));
  req.on('error', () => {});
  req.write('{"x":"'.padEnd(sent, 'a'));
  return { status, cancel: () => req.destroy() };
}
const settle = () => new Promise((done) => setTimeout(done, 150));

describe('large bodies', () => {
  it('counts values, not what is inside strings', () => {
    expect(tooManyNodes(Buffer.from(JSON.stringify({ a: '[,{:'.repeat(100), b: '\\"[[[[' })), 10)).toBe(false);
    expect(tooManyNodes(Buffer.from(`[${'[],'.repeat(100)}[]]`), 100)).toBe(true);
    expect(tooManyNodes(Buffer.from('{"a":"\\\\",' + '"b":[1,2,3,4,5,6]}'), 5)).toBe(true);
  });
  it('reads above 1 MB only for a known caller, uncompressed, with a bounded number of values', async () => {
    const url = await serve();
    expect((await post(url, big, { 'x-who': 'a' })).body).toEqual({ length: 2 * MB });
    expect((await post(url, big)).status).toBe(413);
    expect((await post(url, big, { 'x-who': 'a', 'content-encoding': 'gzip' })).status).toBe(415);
    const many = `{"x":[${'[],'.repeat(400_000)}[]]}`;
    expect((await post(url, many, { 'x-who': 'a' })).status).toBe(413);
    expect((await post(url, `{"x":[${'[],'.repeat(250_000)}[]]}`)).status).toBe(413);
  });
  it('holds only what has arrived, so a slow sender does not keep others out, and says so when full', async () => {
    const url = await serve({ budget: 3 * MB, perAccount: 1 });
    const trickle = slow(url, 'slow', 100);
    await settle();
    expect((await post(url, big, { 'x-who': 'b' })).status).toBe(200);
    expect((await post(url, big, { 'x-who': 'slow' })).status).toBe(429);
    const hoard = slow(url, 'c', 2 * MB);
    await settle();
    const refused = await post(url, big, { 'x-who': 'd' });
    expect(refused.status).toBe(503);
    expect(refused.body.error).toContain('try again');
    hoard.cancel();
    await settle();
    expect((await post(url, big, { 'x-who': 'd' })).status).toBe(200);
    trickle.cancel();
  });
  it('takes the place of an upload that stalled when another one needs it', async () => {
    const url = await serve({ budget: 3 * MB, stallMs: 200 });
    const stalled = slow(url, 'a', 2 * MB);
    await new Promise((done) => setTimeout(done, 400));
    expect((await post(url, big, { 'x-who': 'b' })).status).toBe(200);
    expect(await stalled.status).toBe(408);
  });
  it('gives up on an upload that takes too long', async () => {
    const url = await serve({ timeoutMs: 100 });
    expect(await slow(url, 'a', 100).status).toBe(408);
  });
});
