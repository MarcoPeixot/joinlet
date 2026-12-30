import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { command } from '@strukt/workspace/repository-reader';

export function openInBrowser(url: string): void {
  // For tests and machines without a desktop: the URL is already printed.
  if (process.env.JOINLET_BROWSER === 'none') return;
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  void command(cmd, [url], process.cwd());
}

const page = (text: string) => `<!doctype html><meta charset="utf-8"><title>Joinlet</title><body style="font:16px system-ui;padding:40px"><p>${text}</p>`;

/**
 * Authorizes this computer in the browser, without copying codes. The consent page can only send the one-time code to
 * 127.0.0.1 on this machine, and claiming it needs the verifier that never leaves this process (PKCE): a link sent by
 * someone else cannot give them the connection.
 */
export async function authorizeInBrowser(
  origin: string,
  folder: { name: string; locale: string; remote?: string | null },
  io: { out(text: string): void },
  open: (url: string) => void = openInBrowser,
  timeoutMs = 600_000,
): Promise<{ code: string; verifier: string }> {
  const verifier = randomBytes(32).toString('base64url'), state = randomBytes(24).toString('base64url');
  let finish!: (code: string) => void;
  const received = new Promise<string>((done) => { finish = done; });
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const code = url.searchParams.get('code') ?? '';
    const valid = url.pathname === '/callback' && url.searchParams.get('state') === state && /^[A-F0-9]{24}$/.test(code);
    response.writeHead(valid ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
    response.end(page(valid ? 'Computador autorizado. Pode fechar esta aba e voltar ao terminal.' : 'Endereço inválido.'));
    if (valid) finish(code);
  });
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
  const { port } = server.address() as { port: number };
  const query = new URLSearchParams({
    port: String(port), state, challenge: createHash('sha256').update(verifier).digest('hex'),
    name: folder.name.slice(0, 120), locale: folder.locale,
    ...(folder.remote ? { remote: folder.remote } : {}),
  });
  const url = `${origin}/connect?${query}`;
  io.out(`Autorize este computador no navegador:\n${url}`);
  open(url);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const code = await Promise.race([
      received,
      new Promise<never>((_done, fail) => { timer = setTimeout(() => fail(Error('A autorização expirou. Rode joinlet connect de novo.')), timeoutMs); }),
    ]);
    return { code, verifier };
  } finally {
    clearTimeout(timer);
    server.close();
  }
}
