import { createRepositoryHub } from './repositoryHub';
import { withAccessPlan, setRequestPlans } from '@strukt/workspace/access-context';
import { BetaLimitError } from '@strukt/workspace';
import express from 'express';
import type { Response } from 'express';
import { readFileSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createStruktServer } from '@strukt/mcp';
import type { McpWorkspace } from '@strukt/mcp';
import { loadWorkspace, newWorkspace, snapshotFiles, workspaceFiles } from '@strukt/workspace';
import type { StorageAdapter } from '@strukt/workspace';
import { createReaderCache } from './readerCache';
import { writeWorkspace } from '@strukt/workspace/fs';
import { createRemoteAuth } from './auth';
import type { RemoteAuthOptions } from './auth';
import { GithubHttpError, githubApi, openAgentPull, openGithubWorkspace } from './githubWorkspace';
import { createHostedBackend } from './hosted';
import { buildFiles, webHosting } from './webHosting';
import { largeBodies, refuseTooManyNodes } from './largeBody';
import { accountDirectory } from './accountDirectory';
import { noteError, requestLog } from './requestLog';

const html = (text: string) => text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const cookie = (header: string | undefined, name: string) => header?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;

/** A read-only agent cannot create the workspace, so its tools have to say what is missing. */
const NO_ARCHITECTURE = 'Este repositório ainda não tem arquitetura no Joinlet. Abra o repositório no Joinlet ou autorize o agente com permissão de ler e escrever para criá-la. / This repository has no architecture in Joinlet yet. Open the repository in Joinlet or authorize the agent to read and write to create it.';

/** The workspace as a read-only agent gets it: whatever tries to save fails, whichever tool asked. */
function refusingWrites<T extends StorageAdapter>(adapter: T): T {
  const refuse = async (): Promise<never> => { throw new Error('Este agente só tem acesso de leitura. / This agent has read-only access.'); };
  return { ...adapter, readOnly: true, write: refuse, remove: refuse, batch: refuse, writeBatch: refuse };
}

export function createRemoteApp(options: RemoteAuthOptions) {
  const hosting = webHosting(options.publicUrl, options.siteUrl, options.analyticsPath, options.optionalLogin);
  const auth = createRemoteAuth(options);
  const app = express();
  const dist = fileURLToPath(new URL('../../web/dist/', import.meta.url));
  let draining = false;
  app.disable('x-powered-by');
  app.use(requestLog);
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Frame-Options', 'DENY');
    if (auth.publicUrl.startsWith('https:')) res.set('Strict-Transport-Security', 'max-age=31536000');
    if (['/api/', '/mcp', '/github/', '/auth/', '/join/'].some(path => req.path.startsWith(path))) res.set('Cache-Control', 'no-store');
    if (draining && !['/health', '/ready'].includes(req.path)) return res.status(503).json({ error: 'Joinlet is restarting. Try again shortly.' });
    next();
  });
  app.use(hosting.gate);
  app.use((_req, _res, next) => withAccessPlan(auth.accessPlan, next));
  app.set('trust proxy', options.trustProxyHops ?? 1);
  // Nothing is inflated: no version of the app or the connector compresses, and a few KB must not become megabytes.
  app.use('/api/repositories/webhook', express.raw({ type: 'application/json', limit: '1mb', inflate: false }));
  // Above 1 MB only for who is already known: a whole workspace (25 MB, plus the text it replaces) from someone signed
  // in, a folder snapshot from a connected connector. `repositories` exists by the first request.
  const large = largeBodies();
  app.use(['/api/remote/import', '/api/remote/workspace'], large(64 * 1024 * 1024, (req) => {
    const token = cookie(req.headers.cookie, 'joinlet_session'), session = token ? auth.webSession(token) : null;
    return session ? `account:${session.userId}` : null;
  }));
  app.use('/api/repository-connector', large(64 * 1024 * 1024, (req) => repositories.connectorAccount(req)));
  app.use(express.json({ limit: '1mb', inflate: false, verify: refuseTooManyNodes }));
  app.use(express.urlencoded({ extended: false, limit: '16kb', inflate: false }));
  app.get('/health', (_req, res) => res.json({ ok: true, mode: 'remote' }));
  app.get('/ready', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    if (draining) return res.status(503).json({ ok: false });
    try {
      auth.healthy();
      await Promise.all(['index.html', 'app/index.html', 'docs/en/index.html'].map(path => access(`${dist}/${path}`)));
      return res.json({ ok: true });
    } catch (error) { noteError(res, error); return res.status(503).json({ ok: false }); }
  });

  const hosted = createHostedBackend(options, auth);
  const githubChangeListeners = new Set<(repo: string, path: string) => void>();
  const onGithubChanged = (listener: (repo: string, path: string) => void) => {
    githubChangeListeners.add(listener);
    return () => { githubChangeListeners.delete(listener); };
  };
  const notifyGithubChanged = (repo: string, paths: Iterable<string>) => {
    for (const path of paths) for (const listener of githubChangeListeners) listener(repo, path);
  };
  app.use(accountDirectory(auth, options.accountDirectoryToken));
  const repositories = createRepositoryHub(options, auth, hosted);
  hosted.onChanged(repositories.changed);
  app.use(repositories.router);
  app.use(hosted.middleware);

  const issuerUrl = new URL(`${auth.publicUrl}/`);
  const resourceServerUrl = new URL(auth.resource);
  const oauth = { provider: auth.provider, issuerUrl, resourceServerUrl, scopesSupported: ['strukt'], resourceName: 'Joinlet', clientRegistrationOptions: { clientSecretExpirySeconds: 0 } };
  app.use(mcpAuthRouter(oauth));

  // Agent authorization pages (consent for a Cloud workspace, GitHub repository choice) wear the app's own stylesheet
  // (tokens, Sora, utilities), linked from the built app's index; the classes are the ones ui/Button, the sign-in
  // fields and the boot screen use, so they exist in that CSS.
  let appStyles: string | undefined;
  const styles = () => appStyles ??= (() => {
    try { return [...readFileSync(`${dist}/app/index.html`, 'utf8').matchAll(/href="(\/assets\/[\w.-]+\.css)"/g)].map(([, href]) => `<link rel="stylesheet" href="${href}">`).join(''); }
    catch { return ''; }
  })();
  const BUTTON = 'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-control font-medium h-8 px-3 text-body';
  const PRIMARY = `${BUTTON} bg-accent-strong text-accent-ink hover:brightness-110`;
  const SECONDARY = `${BUTTON} bg-panel-2 text-ink hover:bg-panel-3`;
  const TEXT = 'text-body leading-relaxed text-muted';
  const FIELD = 'w-full rounded-control border border-line bg-bg px-3 py-2 text-body text-ink outline-none focus:border-accent';
  const LOGO = '<svg width="58" height="40" viewBox="0 0 42 29" aria-hidden="true"><rect x="1" y="2" width="19" height="25" rx="6.5" fill="var(--sk-logo-dark, #111827)"/><rect x="23" y="2" width="18" height="25" rx="6.5" fill="#a3ff3d"/><circle cx="21.5" cy="14.5" r="6.3" fill="var(--sk-logo-joint, #faf9f4)"/></svg>';
  const sendConsent = (res: Response, status: number, title: string, body: string, head = '', lang = 'pt-BR') => {
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'");
    // Same-origin keeps a real Origin header on the form posts (the rest of the service sends no referrer).
    res.set('Referrer-Policy', 'same-origin');
    return res.status(status).type('html').send(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${html(title)} · Joinlet</title>${head}${styles()}</head><body><main class="relative flex h-full items-start justify-center overflow-y-auto bg-canvas px-5 py-10 sm:items-center"><div class="my-auto flex w-full max-w-md flex-col items-center gap-5 text-center">${LOGO}<section class="sk-float flex w-full flex-col gap-4 rounded-[18px] p-6 text-left"><h1 class="text-heading font-semibold">${html(title)}</h1>${body}</section></div></main></body></html>`);
  };
  /** The agent authorization pages speak the browser's language: Portuguese, or English for any other. */
  const speaks = (req: express.Request) => {
    const first = req.headers['accept-language']?.split(',')[0]?.trim().toLowerCase();
    const english = !!first && first !== '*' && !first.startsWith('pt');
    const t = (pt: string, en: string) => english ? en : pt;
    const page = (res: Response, status: number, title: string, body: string, head = '') => sendConsent(res, status, title, body, head, english ? 'en' : 'pt-BR');
    const retry = `<p class="${TEXT}">${t('Volte ao agente e tente novamente.', 'Go back to your agent and try again.')}</p>`;
    return {
      t, page, retry,
      title: t('Autorizar agente no Joinlet', 'Authorize an agent in Joinlet'),
      expired: (res: Response) => page(res, 400, t('Autorização expirada', 'Authorization expired'), retry),
      // The proxy in front of the service adds its own CSP (form-action 'self'), which blocks a form post from being
      // redirected to the agent's loopback callback. The post ends on this page, which moves on to the callback itself
      // (a meta refresh is not a form action), with a button in case it does not.
      back: (res: Response, redirect: string, refused = false) => page(res, 200,
        refused ? t('Acesso recusado', 'Access refused') : t('Agente autorizado', 'Agent authorized'),
        `<p class="${TEXT}">${refused
          ? t('O agente não recebeu acesso. Voltando ao agente para avisar; depois, pode fechar esta aba.', 'The agent got no access. Returning to it with your answer; you can then close this tab.')
          : t('Pronto. Voltando ao agente para concluir; depois, pode fechar esta aba.', 'Done. Returning to your agent to finish; you can then close this tab.')}</p><a class="${PRIMARY} w-full" href="${html(redirect)}">${refused ? t('Voltar ao agente', 'Back to the agent') : t('Concluir no agente', 'Finish in the agent')}</a>`,
        `<meta http-equiv="refresh" content="0;url=${html(redirect)}">`),
      /** What the agent may do, then authorize or refuse; `formaction` sends the refusal from the same form. */
      decide: (submit: string) => `<fieldset class="flex flex-col gap-1.5 text-body"><legend>${t('O que o agente pode fazer', 'What the agent may do')}</legend><label class="flex items-start gap-2"><input type="radio" name="access" value="write" checked>${t('Ler e escrever', 'Read and write')}</label><label class="flex items-start gap-2"><input type="radio" name="access" value="read">${t('Somente leitura', 'Read only')}</label></fieldset><button type="submit" class="${PRIMARY} w-full">${submit}</button><button type="submit" formaction="/mcp/consent/deny" class="${SECONDARY} w-full">${t('Recusar', 'Deny')}</button>`,
    };
  };
  const sameOrigin = (req: express.Request) => {
    const origin = req.header('origin');
    return req.header('sec-fetch-site') !== 'cross-site' && (!origin || origin === 'null' || origin === new URL(auth.publicUrl).origin);
  };
  /** `read` or `write`; a page opened before the choice existed sends nothing and keeps meaning `write`. */
  const chosenAccess = (value: unknown) => value === undefined || value === 'write' ? 'write' : value === 'read' ? 'read' : null;

  app.get('/github/callback', async (req, res) => {
    const view = speaks(req), { t } = view;
    try {
      if (typeof req.query.code !== 'string' || typeof req.query.state !== 'string') return view.page(res, 400, t('Login GitHub inválido', 'Invalid GitHub sign-in'), view.retry);
      const { state, repos, client, redirectOrigin } = await auth.githubCallback(req.query.code, req.query.state);
      const install = options.githubAppSlug && /^[a-z0-9-]+$/.test(options.githubAppSlug)
        ? `<a class="text-caption text-muted hover:text-ink" href="https://github.com/apps/${options.githubAppSlug}/installations/new">${t('Escolher repositórios no GitHub', 'Choose repositories on GitHub')}</a>`
        : '';
      const intro = `<p class="${TEXT}"><strong class="text-ink">${html(client)}</strong> (${html(redirectOrigin)}) ${t('solicita acesso. Escolha o repositório e o que o agente pode fazer. Se puder escrever, as mudanças serão propostas em um pull request.', 'is asking for access. Choose the repository and what the agent may do. If it may write, changes are proposed in a pull request.')}</p>`;
      const hidden = `<input type="hidden" name="state" value="${html(state)}">`;
      return view.page(res, 200, view.title, repos.length
        ? `${intro}<form method="post" action="/github/select" class="flex w-full flex-col gap-4">${hidden}<label class="flex flex-col gap-1.5 text-body">${t('Repositório', 'Repository')}<select name="repo" class="${FIELD}">${repos.map((repo) => `<option value="${html(repo)}">${html(repo)}</option>`).join('')}</select></label>${view.decide(t('Autorizar este repositório', 'Authorize this repository'))}</form>${install}`
        : `${intro}<p class="${TEXT}">${t('Nenhum repositório com acesso de escrita está disponível para esta GitHub App. Instale a App no repositório e tente novamente.', 'No repository with write access is available to this GitHub App. Install the App on the repository and try again.')}</p><form method="post" action="/mcp/consent/deny">${hidden}<button type="submit" class="${SECONDARY} w-full">${t('Recusar', 'Deny')}</button></form>${install}`);
    } catch {
      return view.page(res, 400, t('Autorização expirada', 'Authorization expired'), `<p class="${TEXT}">${t('O login expirou ou o GitHub recusou o acesso. Volte ao agente e tente novamente.', 'The sign-in expired or GitHub refused access. Go back to your agent and try again.')}</p>`);
    }
  });

  app.post('/github/select', async (req, res) => {
    const view = speaks(req);
    try {
      const access = chosenAccess(req.body.access);
      if (typeof req.body.state !== 'string' || typeof req.body.repo !== 'string' || !access) return view.page(res, 400, view.t('Seleção inválida', 'Invalid selection'), view.retry);
      const github = auth.githubForFlow(req.body.state, req.body.repo);
      const adapter = await openGithubWorkspace({ ...github, userId: 0, fetch: options.fetch });
      auth.beta.claim(github.userId, github.repo);
      setRequestPlans(auth.beta.accountPlan(github.userId), auth.beta.workspacePlan(github.repo));
      // Read only means nothing is written, not even the setup of a repository without a workspace yet.
      if (access === 'write') {
        adapter.setupAgents(auth.resource);
        if ((await adapter.read('strukt.json')) === null) await writeWorkspace(adapter, newWorkspace(github.repo.split('/')[1]!));
        await adapter.flush();
      }
      const selected = auth.selectRepo(req.body.state, req.body.repo, access === 'read');
      res.clearCookie('joinlet_session', { path: '/' });
      res.clearCookie('joinlet_guest', { path: '/' });
      res.cookie('strukt_session', selected.browserToken, { httpOnly: true, secure: auth.publicUrl.startsWith('https:'), sameSite: 'lax', path: '/', maxAge: 30 * 24 * 60 * 60_000 });
      return view.back(res, selected.redirect);
    } catch (error) { if (error instanceof BetaLimitError) return res.status(403).json(error.toJSON()); return view.expired(res); }
  });

  // Agent authorization in this browser: sign in (or create an account) if needed, then give one workspace, or refuse.
  app.get('/mcp/consent', (req, res) => {
    const view = speaks(req), { t } = view;
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const flow = auth.consentFlow(state);
    if (!flow) return view.expired(res);
    const github = flow.github ? `<a class="text-caption text-muted hover:text-ink" href="/mcp/consent/github?state=${encodeURIComponent(state)}">${t('Usar um repositório do GitHub', 'Use a GitHub repository')}</a>` : '';
    const token = cookie(req.headers.cookie, 'joinlet_session');
    const session = token ? auth.webSession(token) : null;
    const intro = `<p class="${TEXT}"><strong class="text-ink">${html(flow.client)}</strong> (${html(flow.redirectOrigin)}) ${t('quer acessar um workspace do Joinlet. O que ele mudar aparece ao vivo no navegador.', 'wants to access a Joinlet workspace. Whatever it changes shows up live in the browser.')}</p>`;
    const hidden = `<input type="hidden" name="state" value="${html(state)}">`;
    const deny = `<form method="post" action="/mcp/consent/deny">${hidden}<button type="submit" class="${SECONDARY} w-full">${t('Recusar', 'Deny')}</button></form>`;
    if (!session) {
      const signIn = `${options.siteUrl ? '/' : '/app/'}?account=login&agent=${encodeURIComponent(state)}`;
      return view.page(res, 200, view.title, `${intro}<p class="${TEXT}">${t('Entre ou crie sua conta. Depois você volta aqui para autorizar, sem rodar o comando de novo.', 'Sign in or create your account. You then come back here to authorize, without running the command again.')}</p><a class="${PRIMARY} w-full" href="${html(signIn)}">${t('Entrar no Joinlet', 'Sign in to Joinlet')}</a>${deny}${github}`);
    }
    const plan = auth.beta.accountPlan(session.userId);
    setRequestPlans(plan, plan);
    // A new account gets its first workspace here; a session editing a GitHub repository is not given one.
    const workspaces = hosted.store.listWorkspaces(session.userId, !session.repo, req.headers['accept-language']);
    const choice = workspaces.length
      ? `<form method="post" action="/mcp/consent" class="flex w-full flex-col gap-4">${hidden}<input type="hidden" name="csrf" value="${html(session.csrf)}"><label class="flex flex-col gap-1.5 text-body">Workspace<select name="workspace" class="${FIELD}">${workspaces.map((w) => `<option value="${html(w.id)}">${html(w.name)}</option>`).join('')}</select></label>${view.decide(t('Autorizar', 'Authorize'))}</form>`
      : `<p class="${TEXT}">${t('Esta conta ainda não tem workspace no Joinlet Cloud.', 'This account has no Joinlet Cloud workspace yet.')}</p>${deny}`;
    return view.page(res, 200, view.title, `${intro}${choice}${github}`);
  });
  app.post('/mcp/consent', (req, res) => {
    const view = speaks(req), { t } = view;
    const token = cookie(req.headers.cookie, 'joinlet_session');
    const session = token ? auth.webSession(token) : null;
    const { state, csrf, workspace } = req.body ?? {};
    const access = chosenAccess(req.body?.access);
    if (!session || csrf !== session.csrf || typeof state !== 'string' || typeof workspace !== 'string' || !access || !sameOrigin(req)) {
      return view.page(res, 403, t('Autorização recusada', 'Authorization rejected'), view.retry);
    }
    try { return view.back(res, auth.selectCloudWorkspace(state, token!, workspace, hosted.store.owner, access === 'read')); }
    catch { return view.page(res, 400, t('Autorização expirada', 'Authorization expired'), `<p class="${TEXT}">${t('A autorização expirou ou o workspace não é seu. Volte ao agente e tente novamente.', 'The authorization expired or the workspace is not yours. Go back to your agent and try again.')}</p>`); }
  });
  // Refusing needs no account: the pending request's secret `state` is the only thing it can end.
  app.post('/mcp/consent/deny', (req, res) => {
    const view = speaks(req);
    const state = req.body?.state;
    if (typeof state !== 'string' || !sameOrigin(req)) return view.page(res, 403, view.t('Autorização recusada', 'Authorization rejected'), view.retry);
    try { return view.back(res, auth.denyFlow(state), true); }
    catch { return view.expired(res); }
  });
  // `joinlet connect`: the person signed in here lets the computer that opened this page sync one folder with one
  // workspace. The code can only go to 127.0.0.1 of the same machine and needs the process's PKCE verifier.
  const computerRequest = (input: Record<string, unknown>) => {
    const { port, state, challenge, name, locale, remote } = input;
    if (typeof port !== 'string' || !/^[1-9]\d{3,4}$/.test(port) || Number(port) > 65535) return null;
    if (typeof state !== 'string' || !/^[\w-]{16,128}$/.test(state) || typeof challenge !== 'string' || !/^[a-f0-9]{64}$/.test(challenge)) return null;
    if (typeof name !== 'string' || !name.trim() || name.length > 120 || /[\x00-\x1f]/.test(name)) return null;
    return { port, state, challenge, name: name.trim(), locale: locale === 'pt-BR' ? 'pt-BR' : 'en', ...(typeof remote === 'string' && /^[a-f0-9]{64}$/.test(remote) ? { remote } : {}) };
  };
  const COMPUTER_TITLE = 'Conectar este computador';
  const invalidComputer = `<p class="${TEXT}">Rode joinlet connect de novo no terminal.</p>`;
  /**
   * Which workspaces were drawn from a folder in the browser, and which of them from this same Git repository. Only the
   * repository proves it is the same project; a folder name alone never preselects anything.
   */
  const drawnFrom = async (workspaces: { id: string; name: string }[], remote: string | undefined) => {
    const drawn = new Set<string>();
    let same: string | undefined;
    for (const w of workspaces) {
      const storage = hosted.store.adapter(w.id);
      if ((await storage.read('repository-state.json')) === null) continue;
      drawn.add(w.id);
      let recorded: unknown;
      try { recorded = JSON.parse((await storage.read('repository.json')) ?? '{}').remote; } catch { continue; }
      if (remote && recorded === remote) same ??= w.id;
    }
    return { drawn, same };
  };
  app.get('/connect', async (req, res) => {
    const request = computerRequest(req.query as Record<string, unknown>);
    if (!request) return sendConsent(res, 400, 'Pedido inválido', invalidComputer);
    const token = cookie(req.headers.cookie, 'joinlet_session');
    const session = token ? auth.webSession(token) : null;
    const intro = `<p class="${TEXT}">O <code>joinlet</code> neste computador quer sincronizar a pasta <strong class="text-ink">${html(request.name)}</strong> com um workspace. A arquitetura e os documentos da pasta vão para o workspace; com um provedor de IA configurado na conta, arquivos do código também são enviados para análise. Autorize apenas se você acabou de rodar <code>joinlet connect</code>.</p>`;
    if (!session) return sendConsent(res, 200, COMPUTER_TITLE, `${intro}<p class="${TEXT}">Entre no Joinlet neste navegador e volte para continuar.</p><div class="flex flex-wrap gap-2"><a class="${PRIMARY}" href="${options.siteUrl ? '/' : '/app/'}" target="_blank" rel="noopener">Entrar no Joinlet</a><a class="${SECONDARY}" href="${html(req.originalUrl)}">Já entrei, continuar</a></div>`);
    const all = hosted.store.listWorkspaces(session.userId, false);
    const { drawn, same } = await drawnFrom(all.filter((w) => !repositories.queue.forWorkspace(w.id)), request.remote);
    const t = (pt: string, en: string) => (request.locale === 'pt-BR' ? pt : en);
    const existing = all
      .map((w) => repositories.queue.forWorkspace(w.id)
        ? `<option value="${html(w.id)}" disabled>${html(w.name)} (já conectado)</option>`
        : `<option value="${html(w.id)}"${w.id === same ? ' selected' : ''}>${html(w.name)}${drawn.has(w.id) ? t(' (desenhado de uma pasta)', ' (drawn from a folder)') : ''}</option>`).join('');
    const effects = [
      ...(same ? [t('O workspace marcado foi desenhado a partir deste mesmo repositório Git.', 'The selected workspace was drawn from this same Git repository.')] : []),
      t('Novo workspace: recebe a arquitetura e os documentos desta pasta. Nada de outro workspace é gravado nela.', 'New workspace: receives this folder\u2019s architecture and documents. Nothing from another workspace is written into it.'),
      t('Workspace “desenhado de uma pasta”: os dois se juntam. Os documentos e diagramas dele são gravados em .arch/ nesta pasta, e os da pasta vão para a nuvem. Onde os dois mudaram o mesmo ponto, você escolhe na tela (se a pasta ainda não tem .arch/, vale o do workspace).', 'A workspace “drawn from a folder”: the two are joined. Its documents and diagrams are written into .arch/ in this folder, and the folder\u2019s go to the cloud. Where both changed the same place, you choose on screen (if the folder has no .arch/ yet, the workspace\u2019s wins).'),
      t('Outro workspace existente: os arquivos desta pasta substituem os de mesmo nome na nuvem, inclusive a lista de diagramas e documentos.', 'Any other existing workspace: this folder\u2019s files replace the ones with the same name in the cloud, including the list of diagrams and documents.'),
    ].map((text) => `<p class="text-caption text-muted">${text}</p>`).join('');
    const hidden = Object.entries({ ...request, csrf: session.csrf }).map(([key, value]) => `<input type="hidden" name="${key}" value="${html(value)}">`).join('');
    return sendConsent(res, 200, COMPUTER_TITLE, `${intro}<form method="post" action="/connect" class="flex w-full flex-col gap-4">${hidden}<label class="flex flex-col gap-1.5 text-body">Workspace<select name="workspace" class="${FIELD}"><option value="new">Novo workspace “${html(request.name)}”</option>${existing}</select></label>${effects}<button type="submit" class="${PRIMARY} w-full">Autorizar</button></form>`);
  });
  app.post('/connect', (req, res) => {
    const token = cookie(req.headers.cookie, 'joinlet_session');
    const session = token ? auth.webSession(token) : null;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const request = computerRequest(body);
    const origin = req.header('origin');
    if (!session || !request || body.csrf !== session.csrf || typeof body.workspace !== 'string' || req.header('sec-fetch-site') === 'cross-site' || (origin && origin !== 'null' && origin !== new URL(auth.publicUrl).origin)) {
      return sendConsent(res, 403, 'Autorização recusada', invalidComputer);
    }
    try {
      const plan = auth.beta.accountPlan(session.userId);
      setRequestPlans(plan, plan);
      const workspace = body.workspace === 'new' ? hosted.store.createWorkspace(session.userId, request.name) : body.workspace;
      if (hosted.store.owner(workspace) !== session.userId) throw Error('Workspace não encontrado.');
      const { code } = repositories.issuePairing(session.userId, workspace, request.locale, request.challenge);
      const redirect = `http://127.0.0.1:${request.port}/callback?code=${code}&state=${encodeURIComponent(request.state)}`;
      return sendConsent(res, 200, 'Computador autorizado',
        `<p class="${TEXT}">Pronto. Voltando ao terminal; depois, pode fechar esta aba.</p><a class="${PRIMARY} w-full" href="${html(redirect)}">Concluir</a>`,
        `<meta http-equiv="refresh" content="0;url=${html(redirect)}">`);
    } catch (error) {
      if (error instanceof BetaLimitError) return sendConsent(res, 403, 'Limite do plano', `<p class="${TEXT}">Sua conta atingiu o limite de workspaces. Escolha um existente e rode joinlet connect de novo.</p>`);
      return sendConsent(res, 400, 'Não foi possível conectar', `<p class="${TEXT}">O workspace não está disponível ou já tem uma conexão. Rode joinlet connect de novo e escolha outro.</p>`);
    }
  });
  app.get('/mcp/consent/github', (req, res) => {
    const url = typeof req.query.state === 'string' ? auth.consentGithub(req.query.state) : null;
    return url ? res.redirect(url) : speaks(req).expired(res);
  });

  // Every token this server issues is read-and-write or read-only (`mcpGrant` tells them apart), so no scope is required here.
  // Settings › Account: the agents this account authorized. A signed-in person, or a GitHub-repository browser session.
  const agentAccount = async (req: express.Request) => {
    const token = cookie(req.headers.cookie, 'joinlet_session');
    const session = token ? auth.webSession(token) : null;
    if (session) return { userId: session.userId, csrf: session.csrf };
    const grant = auth.browserAccess(req.headers.cookie);
    if (!grant) return null;
    try { return { userId: (await auth.githubForGrant(grant)).userId, csrf: grant.csrf }; }
    catch { return null; }
  };
  app.get('/api/agents', async (req, res) => {
    const account = await agentAccount(req);
    if (!account) return res.status(401).json({ error: 'sign_in_again' });
    const names = new Map(hosted.store.listWorkspaces(account.userId, false).map((w) => [w.id, w.name]));
    const agents = [...auth.connectedAgents(account.userId), ...repositories.agentTokens(account.userId)].map((agent) => ({ ...agent, target: (agent.cloud ? names.get(agent.target) : null) ?? agent.target }));
    return res.json({ csrf: account.csrf, agents });
  });
  app.post('/api/agents/disconnect', async (req, res) => {
    const account = await agentAccount(req);
    if (!account || req.header('x-strukt-csrf') !== account.csrf || !sameOrigin(req) || !req.is('application/json')) return res.status(401).json({ error: 'sign_in_again' });
    if (typeof req.body?.id !== 'string' || !(auth.disconnectAgent(account.userId, req.body.id) || repositories.revokeAgentToken(account.userId, req.body.id))) return res.status(404).json({ error: 'not_found' });
    return res.json({ ok: true });
  });

  const bearer = requireBearerAuth({ verifier: auth.provider, requiredScopes: [], resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceServerUrl) });
  app.options('/mcp', (_req, res) => {
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id', 'Access-Control-Expose-Headers': 'mcp-session-id' });
    res.sendStatus(204);
  });
  app.use('/mcp', (_req, res, next) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Expose-Headers', 'mcp-session-id');
    next();
  }, bearer);

  app.all('/mcp', async (req, res) => {
    const access = req.header('authorization')?.replace(/^Bearer\s+/i, '');
    if (!access) return res.sendStatus(401);
    try {
      const reached = await auth.mcpGrant(access);
      const { readOnly } = reached;
      if (reached.kind === 'cloud') {
        if (hosted.store.owner(reached.workspace) !== reached.userId) return res.status(403).json({ error: 'Este workspace não pertence mais a esta conta.' });
        setRequestPlans(auth.beta.accountPlan(reached.userId), auth.beta.workspacePlan(reached.workspace));
        const stored = hosted.store.adapter(reached.workspace);
        const touched = new Set<string>();
        const adapter: typeof stored = readOnly ? refusingWrites(stored) : {
          ...stored,
          async write(path, text) { await stored.write(path, text); touched.add(path); },
          async remove(path) { await stored.remove(path); touched.add(path); },
          async batch(changes) { await stored.batch!(changes); for (const change of changes) touched.add(change.path); },
        };
        const loaded = await loadWorkspace(adapter);
        if (!loaded) return res.status(409).json({ error: 'O workspace do Joinlet Cloud está inválido.' });
        const disk = Object.fromEntries(await Promise.all(Object.keys(workspaceFiles(loaded.data)).map(async (path) => [path, await adapter.read(path)] as const)));
        const server = createStruktServer({ root: auth.publicUrl, archDir: 'Joinlet Cloud', adapter, data: loaded.data, warnings: loaded.warnings, disk, agent: (req as { auth?: { clientId?: string } }).auth?.clientId, scope: `${reached.userId}:${reached.workspace}`, sealItem: (kind, slug) => hosted.seal(reached.workspace, `${kind}:${slug}`) }, { githubTools: false, readOnly, hosted: true });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        await server.connect(transport);
        res.on('close', () => { void transport.close(); void server.close(); });
        await transport.handleRequest(req, res, req.body);
        // Live rooms reproject what the agent wrote, so the open canvas shows it without a reload.
        for (const path of touched) hosted.notify(reached.workspace, path);
        return;
      }
      const grant = reached;
      const rawAdapter = await openGithubWorkspace({ ...grant, userId: 0, fetch: options.fetch });
      const touched = new Set<string>();
      const adapter: typeof rawAdapter = readOnly ? refusingWrites(rawAdapter) : {
        ...rawAdapter,
        async write(path, text) { await rawAdapter.write(path, text); touched.add(path); },
        async remove(path) { await rawAdapter.remove(path); touched.add(path); },
        flush() { return rawAdapter.flush(); },
      };
      auth.beta.claim(grant.userId, grant.repo);
      setRequestPlans(auth.beta.accountPlan(grant.userId), auth.beta.workspacePlan(grant.repo));
      const loaded = await loadWorkspace(adapter);
      const data = loaded?.data ?? newWorkspace(grant.repo.split('/')[1]!);
      if (!loaded && !readOnly) await writeWorkspace(adapter, data);
      const disk = Object.fromEntries(await Promise.all(Object.keys(workspaceFiles(data)).map(async (path) => [path, await adapter.read(path)] as const)));
      const ws: McpWorkspace = {
        root: `https://github.com/${grant.repo}`, archDir: `${grant.repo}/.arch`, adapter,
        data, warnings: loaded?.warnings ?? [], disk,
        agent: (req as { auth?: { clientId?: string } }).auth?.clientId, scope: `${grant.userId}:${grant.repo}`,
        ...(!loaded && readOnly ? { missing: NO_ARCHITECTURE } : {}),
      };
      const server = createStruktServer(ws, { githubTools: false, readOnly, hosted: true });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await server.connect(transport);
      res.on('close', () => { void transport.close(); void server.close(); });
      await transport.handleRequest(req, res, req.body);
      if (touched.size) notifyGithubChanged(grant.repo, touched);
    } catch (error) {
      noteError(res, error);
      if (error instanceof BetaLimitError && !res.headersSent) return res.status(403).json(error.toJSON());
      if (!res.headersSent) res.status(502).json({ error: error instanceof Error ? error.message : 'Não foi possível acessar o repositório.' });
    }
  });

  const readers = createReaderCache<Awaited<ReturnType<typeof openGithubWorkspace>>>();

  app.get('/api/remote/session', async (req, res) => {
    const grant = auth.browserAccess(req.headers.cookie);
    if (!grant) return res.status(401).json({ error: 'Entre pelo agente para conectar um repositório.', mcpUrl: auth.resource });
    try {
      const github = await auth.githubForGrant(grant);
      auth.beta.presence(grant.repo).touch(String(github.userId));
      return res.json({ repo: grant.repo, csrf: grant.csrf, mcpUrl: auth.resource, account: `gh:${github.userId}`, beta: auth.beta.status(github.userId, grant.repo) });
    } catch (error) { return res.status(error instanceof BetaLimitError ? 403 : 401).json(error instanceof BetaLimitError ? error.toJSON() : { error: 'Sign in again to connect your workspace.' }); }
  });

  app.get('/api/remote/plan', async (req, res) => {
    const grant = auth.browserAccess(req.headers.cookie);
    if (!grant) return res.status(401).json({ error: 'Sign in to see your beta usage.' });
    try {
      const github = await auth.githubForGrant(grant);
      auth.beta.presence(grant.repo).touch(String(github.userId));
      res.set('Cache-Control', 'no-store');
      return res.json(auth.beta.status(github.userId, grant.repo));
    } catch (error) { return res.status(error instanceof BetaLimitError ? 403 : 401).json(error instanceof BetaLimitError ? error.toJSON() : { error: 'Sign in again.' }); }
  });

  app.get('/api/remote/revision', async (req, res) => {
    const grant = auth.browserAccess(req.headers.cookie);
    if (!grant || req.query.repo !== grant.repo) return res.status(401).json({ error: 'Sessão inválida.' });
    try {
      const github = await auth.githubForGrant(grant);
      const api = githubApi(github.token, options.fetch);
      const base = `/repos/${grant.repo}`;
      const branch = (await openAgentPull(api, grant.repo, 0))?.head.ref;
      let ref: { object: { sha: string } };
      try {
        if (!branch) throw new GithubHttpError(404, base);
        ref = await api(`${base}/git/ref/heads/${encodeURIComponent(branch)}`);
      }
      catch (error) {
        if (!(error instanceof GithubHttpError) || error.status !== 404) throw error;
        const repo = await api<{ default_branch: string }>(base);
        ref = await api(`${base}/git/ref/heads/${encodeURIComponent(repo.default_branch)}`);
      }
      const revision = Number.parseInt(ref.object.sha.slice(0, 12), 16);
      await readers.keepOnly(grant.repo, revision);
      return res.json({ revision });
    } catch (error) { noteError(res, error); if (error instanceof BetaLimitError) return res.status(403).json(error.toJSON()); return res.status(502).json({ error: error instanceof Error ? error.message : 'Falha no GitHub.' }); }
  });

  app.get('/api/remote/pr', async (req, res) => {
    const grant = auth.browserAccess(req.headers.cookie);
    if (!grant || req.query.repo !== grant.repo) return res.status(401).json({ error: 'Sessão inválida.' });
    try {
      const github = await auth.githubForGrant(grant);
      const pull = await openAgentPull(githubApi(github.token, options.fetch), grant.repo, 0);
      return res.json({ url: pull?.html_url ?? null });
    } catch (error) { noteError(res, error); if (error instanceof BetaLimitError) return res.status(403).json(error.toJSON()); return res.status(502).json({ error: error instanceof Error ? error.message : 'Falha no GitHub.' }); }
  });

  app.post('/api/remote/disconnect', (req, res) => {
    const grant = auth.browserAccess(req.headers.cookie);
    if (!grant || req.header('x-strukt-csrf') !== grant.csrf) return res.status(401).json({ error: 'Sessão inválida.' });
    const token = cookie(req.headers.cookie, 'strukt_session');
    if (token) auth.revokeBrowser(token);
    const webToken = cookie(req.headers.cookie, 'joinlet_session');
    if (webToken) auth.revokeWebSession(webToken);
    res.clearCookie('joinlet_session', { path: '/' });
    res.clearCookie('strukt_session', { path: '/' });
    return res.json({ ok: true });
  });

  const browser = async (req: express.Request, res: express.Response, reading?: 'reuse' | 'fresh') => {
    const grant = auth.browserAccess(req.headers.cookie);
    if (!grant || (req.method !== 'GET' && (req.header('x-strukt-csrf') !== grant.csrf || (req.header('origin') && req.header('origin') !== auth.publicUrl) || req.header('sec-fetch-site') === 'cross-site'))) {
      res.status(401).json({ error: 'Sessão inválida.' });
      return null;
    }
    const requestedRepo = req.method === 'GET' ? req.query.repo : req.body?.repo;
    if (requestedRepo !== grant.repo) {
      res.status(409).json({ error: 'Outro repositório está conectado.' });
      return null;
    }
    const github = await auth.githubForGrant(grant);
    const open = () => openGithubWorkspace({ ...github, userId: 0, fetch: options.fetch });
    const adapter = await (reading ? readers.get(grant.githubSession, grant.repo, open, reading === 'fresh') : open());
    auth.beta.claim(github.userId, github.repo);
      setRequestPlans(auth.beta.accountPlan(github.userId), auth.beta.workspacePlan(github.repo));
    auth.beta.presence(grant.repo).touch(String(github.userId));
    return adapter;
  };

  app.post('/api/remote/init', async (req, res) => {
    let adapter: Awaited<ReturnType<typeof browser>> | undefined;
    try {
      adapter = await browser(req, res);
      if (!adapter) return;
      const managed = auth.browserAccess(req.headers.cookie)?.webToken;
      const setup = managed ? { changed: [], conflicts: [] } : adapter.setupAgents(auth.resource);
      if ((await adapter.read('strukt.json')) === null) {
        await writeWorkspace(adapter, newWorkspace(adapter.repo.split('/')[1]!));
      }
      return res.json({ ok: true, setup, pullRequest: await adapter.flush() });
    } catch (error) { noteError(res, error); if (error instanceof BetaLimitError) return res.status(403).json(error.toJSON()); return res.status(502).json({ error: error instanceof Error ? error.message : 'Falha no GitHub.' }); }
    finally { if (adapter) readers.forget(adapter.repo); }
  });

  app.get('/api/remote/workspace', async (req, res) => {
    try {
      // A whole load and a listing look at the branch again; one file may come from a recent look.
      const path = req.query.path;
      const adapter = await browser(req, res, typeof path === 'string' ? 'reuse' : 'fresh');
      if (!adapter) return;
      if (req.query.all) return res.json(await snapshotFiles(adapter));
      if (typeof path === 'string') return res.json({ text: await adapter.read(path) });
      const files = await adapter.list();
      const stamps = Object.fromEntries(files.map((file) => [file, adapter.revision]));
      return res.json({ files, stamps, repo: adapter.repo });
    } catch (error) { noteError(res, error); if (error instanceof BetaLimitError) return res.status(403).json(error.toJSON()); return res.status(502).json({ error: error instanceof Error ? error.message : 'Falha no GitHub.' }); }
  });

  app.post('/api/remote/workspace', async (req, res) => {
    let adapter: Awaited<ReturnType<typeof browser>> | undefined;
    try {
      adapter = await browser(req, res);
      if (!adapter) return;
      const body = req.body as { path?: unknown; text?: unknown; remove?: unknown; expected?: unknown; writes?: unknown };
      const items = Array.isArray(body.writes) ? body.writes : [body];
      if (!items.length || items.length > 50) return res.status(400).json({ error: 'Lote de arquivos inválido.' });
      const parsed: { path: string; text?: string; remove?: boolean; expected?: string | null }[] = [];
      for (const raw of items) {
        if (!raw || typeof raw !== 'object') return res.status(400).json({ error: 'Arquivo inválido.' });
        const { path, text, remove, expected } = raw as { path?: unknown; text?: unknown; remove?: unknown; expected?: unknown };
        if (typeof path !== 'string' || (text !== undefined && typeof text !== 'string') || (expected !== undefined && expected !== null && typeof expected !== 'string')) {
          return res.status(400).json({ error: 'Arquivo inválido.' });
        }
        if (remove !== true && typeof text !== 'string') return res.status(400).json({ error: 'Informe text ou remove.' });
        parsed.push({ path, text: typeof text === 'string' ? text : undefined, remove: remove === true, expected: expected as string | null | undefined });
      }
      for (const item of parsed) {
        if (item.expected !== undefined && await adapter.read(item.path) !== item.expected) {
          return res.status(409).json({ error: 'O arquivo mudou no GitHub. Recarregue antes de salvar.' });
        }
      }
      for (const item of parsed) {
        if (item.remove) await adapter.remove(item.path);
        else await adapter.write(item.path, item.text!);
      }
      const pullRequest = await adapter.flush();
      notifyGithubChanged(adapter.repo, parsed.map((item) => item.path));
      return res.json({ ok: true, pullRequest, revision: adapter.revision });
    } catch (error) { noteError(res, error); if (error instanceof BetaLimitError) return res.status(403).json(error.toJSON()); return res.status(502).json({ error: error instanceof Error ? error.message : 'Falha no GitHub.' }); }
    finally { if (adapter) readers.forget(adapter.repo); }
  });

  app.get('/robots.txt', hosting.robots);
  app.get('/index.html', (_req, res) => res.redirect('/'));
  app.get(['/app', '/app/', '/app/index.html'], async (_req, res) => {
    try { res.set('Cache-Control', 'no-cache').type('html').send(await hosting.page(dist, 'app/index.html')); }
    catch { res.status(404).send('Frontend não compilado. Rode bun run build.'); }
  });
  app.use(hosting.docs(dist));
  // The diagrams of posts (`?post=<name>`) are files beside the database: a new one goes live without a new version.
  app.use('/posts', express.static(join(dirname(options.databasePath), 'posts'), { index: false }));
  app.use(buildFiles(dist));
  app.use('/docs', express.static(`${dist}/docs`, { index: 'index.html' }));
  app.get(['/setup', '/setup/'], async (_req, res) => {
    try { res.type('html').send(await hosting.page(dist, 'setup/index.html')); }
    catch { res.status(404).send('Joinlet setup guide is unavailable. Run bun run build.'); }
  });
  app.get('/', async (_req, res) => {
    try { res.set('Cache-Control', 'no-cache').type('html').send(await hosting.page(dist, hosting.split && hosting.isAppHost(_req.headers.host) ? 'app/index.html' : 'index.html')); }
    catch { res.status(404).send('Frontend não compilado. Rode bun run build.'); }
  });
  const errors: express.ErrorRequestHandler = (error, _req, res, _next) => {
    noteError(res, error);
    // Express's own handler would print the message, which may quote what was sent: just cut the response.
    if (res.headersSent) return void res.destroy();
    // A body the parser refuses (charset, encoding, upload cut short) is the request's fault and says so.
    const status = error?.status >= 400 && error.status < 500 ? error.status : error instanceof SyntaxError ? 400 : 500;
    res.status(status).json({ error: status === 413 ? 'Request body is too large.' : error instanceof SyntaxError ? 'Invalid JSON body.' : 'Joinlet could not complete this request.' });
  };
  app.use(errors);
  return { app, auth, hosted, repositories, onGithubChanged, drain: () => { draining = true; repositories.close(); } };
}
