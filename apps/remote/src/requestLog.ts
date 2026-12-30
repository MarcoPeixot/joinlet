// One JSON line per failed, conflicting or slow request. Nothing a user typed or owns may reach it: the route is
// rebuilt from a fixed vocabulary, errors give only their type and the place in this repository, never the message.
import { randomUUID } from 'node:crypto';
import type { Response, RequestHandler } from 'express';

const WORDS = new Set(('.well-known access ai analyze api app apps archive assets audit auth authorization-server authorize ' +
  'branches callback change-password chat claim collaboration config connect connectors consent delete-account diagram disconnect doc docs ' +
  'events github health init internal accounts invites join login logout mcp me models oauth-authorization-server ' +
  'oauth-protected-resource pairing pick plan poll pr prepare profile proposals providers ready register remote reply repos ' +
  'repositories repository-connector revision revoke richdoc robots.txt select session settings setup share start stop sync ' +
  'test token update webhook workspace workspaces index.html').split(' '));

export const routeTemplate = (url: string) =>
  `/${url.split('?')[0]!.split('/').filter(Boolean).slice(0, 6).map((part) => (WORDS.has(part) ? part : ':id')).join('/')}`;

export function errorInfo(error: unknown) {
  if (!(error instanceof Error)) return { errorType: typeof error };
  const { code } = error as Error & { code?: unknown };
  // The message may quote user content, even something that looks like a stack frame: drop it before looking.
  const stack = String(error.stack ?? '');
  const frames = error.message ? stack.slice(stack.indexOf(error.message) + error.message.length) : stack;
  const origin = /[\\/]((?:apps|packages)[\\/][\w./\\-]+\.(?:ts|tsx|js|mjs)):(\d+)/.exec(frames);
  return {
    // `name` is more telling (SQLiteError) but is writable: only a plain class-like word gets through.
    errorType: [error.name, error.constructor.name].find((name) => /^[A-Z][A-Za-z]{0,40}Error$/.test(name)) ?? 'Error',
    ...(typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? { errorCode: code } : {}),
    ...(origin ? { errorOrigin: `${origin[1]}:${origin[2]}` } : {}),
  };
}

/**
 * A repeating line must not fill the disk: a few per kind and a ceiling per minute, then only a count. Failures of the
 * server (`failure`) have their own, much higher ceiling, so nothing a client can provoke at will hides them.
 */
export function createLog(write: (line: string) => void = (line) => console.log(line), now = Date.now) {
  let since = now();
  const budget = (ceiling: number) => ({ ceiling, total: 0, dropped: 0, kinds: new Map<string, number>() });
  let ordinary = budget(120), failures = budget(600);
  return (kind: string, entry: Record<string, unknown>, failure = false) => {
    const time = now();
    if (time - since >= 60_000) {
      // shortcut: the count of dropped lines is written with the next event, add a timer if silence must report it.
      if (ordinary.dropped || failures.dropped) write(JSON.stringify({ time: new Date(time).toISOString(), event: 'log_dropped', lines: ordinary.dropped + failures.dropped, failures: failures.dropped }));
      since = time; ordinary = budget(120); failures = budget(600);
    }
    const use = failure ? failures : ordinary, seen = use.kinds.get(kind) ?? 0;
    if (seen >= 10 || use.total >= use.ceiling) { use.dropped++; return; }
    use.kinds.set(kind, seen + 1); use.total++;
    write(JSON.stringify({ time: new Date(time).toISOString(), ...entry }));
  };
}
export const logEvent = createLog();

/** A route that catches its own failure hands it over here, so the request's line can say where it came from. */
export const noteError = (res: Response, error: unknown) => { res.locals.failure = error; };

export const requestLog: RequestHandler = (req, res, next) => {
  const started = performance.now(), requestId = randomUUID(), route = routeTemplate(req.originalUrl);
  res.set('X-Request-Id', requestId);
  res.once('close', () => {
    const durationMs = Math.round(performance.now() - started), status = res.statusCode;
    const conflict = status === 409 && req.method !== 'GET';
    const slow = durationMs > 1000 && !String(res.getHeader('content-type') ?? '').startsWith('text/event-stream');
    if (status < 500 && !conflict && !slow) return;
    const info = status >= 500 && res.locals.failure !== undefined ? errorInfo(res.locals.failure) : {};
    // A failure is told apart by where it happened, not by the route: one bug reached through many is one kind.
    const kind = status >= 500 ? `${status} ${Object.values(info).join(' ')}` : `${req.method} ${route} ${status}`;
    logEvent(kind, { event: 'request', method: req.method, route, status, durationMs, requestId, ...(res.writableFinished ? {} : { aborted: true }), ...info }, status >= 500);
  });
  next();
};
