import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const ask = async (socket: Socket) => {
  if (socket.readableEnded) return 'closed';
  socket.write('GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
  const [data] = await Promise.race([once(socket, 'data'), once(socket, 'close').then(() => ['closed'])]);
  return String(data).split('\r\n')[0];
};

// The real server under Bun, as in production: Node and Bun time idle connections differently.
it('keeps an idle proxy connection past the default 5 s and still stops at once', async () => {
  // Outside the range the system hands out: a port opened, closed and reused can be taken in between.
  const port = 20_000 + Math.floor(Math.random() * 10_000);
  const dir = await mkdtemp(join(tmpdir(), 'keep-alive-'));
  const server = spawn('bun', [fileURLToPath(new URL('./main.ts', import.meta.url))], {
    env: { PATH: process.env.PATH, PORT: String(port), STRUKT_PUBLIC_URL: `http://127.0.0.1:${port}`, STRUKT_REMOTE_DB: join(dir, 'remote.sqlite'), STRUKT_REMOTE_ENCRYPTION_KEY: '0'.repeat(64) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(server, 'exit');
  try {
    await once(server.stdout!, 'data');
    const socket = connect(port, '127.0.0.1');
    await once(socket, 'connect');
    expect(await ask(socket)).toBe('HTTP/1.1 200 OK');
    await new Promise((done) => setTimeout(done, 8_000));
    expect(await ask(socket)).toBe('HTTP/1.1 200 OK');
    const asked = Date.now();
    server.kill('SIGTERM');
    const [code] = await exited;
    expect(code).toBe(0);
    expect(Date.now() - asked).toBeLessThan(3_000);
    socket.destroy();
  } finally {
    server.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
