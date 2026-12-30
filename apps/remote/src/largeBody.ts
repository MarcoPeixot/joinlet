import type { Request, RequestHandler } from 'express';
import { AsyncResource } from 'node:async_hooks';

/** Bodies up to this go through the ordinary parser, for everyone. */
export const SMALL_BODY = 1024 * 1024;
// A parsed JSON value costs memory per object, array and member, not per byte: "[[],[],…]" grows about 28 times.
// Text inside strings does not, so what a real workspace needs is far below this.
export const MAX_JSON_NODES = 200_000;

/** How many values the JSON holds, counted on the bytes, before anything is built from them. */
export function tooManyNodes(body: Buffer, max = MAX_JSON_NODES): boolean {
  let nodes = 0;
  for (let i = 0; i < body.length; i++) {
    const byte = body[i];
    if (byte === 0x22) {
      // Skip the string: its closing quote is the first one after an even run of backslashes.
      let end = i;
      for (;;) {
        end = body.indexOf(0x22, end + 1);
        if (end < 0) return false;
        let back = end - 1;
        while (body[back] === 0x5c) back--;
        if ((end - 1 - back) % 2 === 0) break;
      }
      i = end;
    } else if ((byte === 0x5b || byte === 0x7b || byte === 0x2c || byte === 0x3a) && ++nodes > max) return true;
  }
  return false;
}

const SLOW = 'O envio demorou demais. Nada foi alterado: tente de novo numa conexão mais rápida. / The upload took too long. Nothing was changed: try again on a faster connection.';
const TOO_MANY = 'O pedido tem itens demais para ser lido de uma vez. / The request holds too many items to be read at once.';

/** The same bound for the ordinary parser (`verify` runs before it parses): 1 MB of "[[],[],…]" is 28 MB once built. */
export function refuseTooManyNodes(_req: unknown, _res: unknown, body: Buffer): void {
  if (tooManyNodes(body)) throw Object.assign(new Error(TOO_MANY), { status: 413 });
}

export interface LargeBodyOptions {
  /** Bytes of large bodies held at once, over every account. */
  budget?: number;
  perAccount?: number;
  /** How long the whole body may take to arrive. */
  timeoutMs?: number;
  /** An upload that brings less than 1 MB in this long loses its place when someone else needs the room. */
  stallMs?: number;
}

const BUSY = 'O servidor está ocupado com outros envios grandes. Nada foi alterado: espere um minuto e tente de novo. / The server is busy with other large uploads. Nothing was changed: wait a minute and try again.';

/**
 * JSON bodies above 1 MB, only for a caller `account` recognizes (anyone else falls to the ordinary parser and its
 * limit). What is held is counted as it arrives, so someone sending slowly reserves nothing they have not sent.
 */
export function largeBodies({ budget = 96 * 1024 * 1024, perAccount = 2, timeoutMs = 180_000, stallMs = 10_000 }: LargeBodyOptions = {}) {
  let held = 0;
  const active = new Map<string, number>();
  const arriving = new Set<{ since: number; drop(): void }>();
  return (limit: number, account: (req: Request) => string | null): RequestHandler => (req, res, next) => {
    const declared = Number(req.headers['content-length']);
    if (req.method !== 'POST' || (declared >= 0 && declared <= SMALL_BODY) || !req.is('application/json')) return next();
    const key = account(req);
    if (!key) return next();
    const refuse = (status: number, error: string) => {
      if (res.headersSent) return;
      if (status === 429 || status === 503) res.set('Retry-After', '60');
      res.status(status).json({ error });
      // The rest of the upload is read and thrown away: closing now would cut the answer off.
      req.resume();
    };
    const encoding = req.headers['content-encoding'] ?? 'identity';
    if (encoding !== 'identity' || !/^[^;]+(;\s*charset="?utf-8"?)?\s*$/i.test(req.headers['content-type']!)) return refuse(415, 'Send this request as uncompressed UTF-8 JSON.');
    if (declared > limit) return refuse(413, 'Request body is too large.');
    if ((active.get(key) ?? 0) >= perAccount) return refuse(429, 'Outro envio grande desta conta ainda está em andamento. Espere terminar e tente de novo. / Another large upload from this account is still in progress. Wait for it to finish and try again.');
    active.set(key, (active.get(key) ?? 0) + 1);
    let chunks: Buffer[] = [], size = 0, released = false;
    const release = () => {
      if (released) return;
      released = true;
      arriving.delete(upload);
      clearTimeout(timer);
      // What a big one left behind is collected now, not whenever the engine gets to it.
      if (size > 8 * 1024 * 1024) (globalThis as { Bun?: { gc(force: boolean): void } }).Bun?.gc(true);
      held -= size;
      chunks = [];
      const left = active.get(key)! - 1;
      if (left) active.set(key, left); else active.delete(key);
    };
    // `since` moves only when another whole megabyte has arrived.
    let mark = 0;
    const upload = { since: Date.now(), drop: () => stop(408, SLOW) };
    arriving.add(upload);
    const stop = (status: number, error: string) => { req.off('data', onData).off('end', ended); release(); refuse(status, error); };
    const onData = (chunk: Buffer) => {
      if (size + chunk.length > limit) return stop(413, 'Request body is too large.');
      if (held + chunk.length > budget) for (const other of arriving) if (other !== upload && Date.now() - other.since >= stallMs) other.drop();
      if (held + chunk.length > budget) return stop(503, BUSY);
      size += chunk.length;
      held += chunk.length;
      chunks.push(chunk);
      if (size - mark >= SMALL_BODY) { mark = size; upload.since = Date.now(); }
    };
    const onEnd = () => {
      arriving.delete(upload);
      clearTimeout(timer);
      const body = Buffer.concat(chunks);
      chunks = [];
      if (tooManyNodes(body)) return stop(413, TOO_MANY);
      try {
        req.body = JSON.parse(body.toString('utf8'));
      } catch {
        return stop(400, 'Invalid JSON body.');
      }
      // Tells the ordinary parser this one is read.
      (req as Request & { _body?: boolean })._body = true;
      next();
    };
    // Bound: `end` fires outside the request's async context, and the handlers after `next` need it.
    const ended = AsyncResource.bind(onEnd);
    const timer = setTimeout(() => stop(408, SLOW), timeoutMs);
    // Held until the answer is sent (or the connection is gone): the handler still has the body in memory until then.
    res.once('close', release);
    req.on('data', onData).on('end', ended);
  };
}
