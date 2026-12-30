import { configureRuntimeDatabase } from './database';
import { CLOUD_BETA_PLAN, SELF_HOSTED_PLAN } from '@strukt/workspace';
import { createBetaAccounts } from './betaAccounts';
import { createAccounts, authToken, tokenHash } from './accounts';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import type { Response } from 'express';
import type { OAuthClientInformationFull, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidGrantError, InvalidRequestError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthServerProvider, AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { heldCookie } from './cookies';

const GH_HEADERS = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
/** A read-only agent holds its own scope, so a server that does not know it refuses the token instead of letting it write. */
const READ_SCOPE = 'strukt:read';
/** Two windows of one agent can renew together: the just-used refresh token answers the same new pair this long. */
const ROTATION_GRACE_MS = 10_000;
const WEB_STATE = /^[\w-]{43}$/;

interface GithubCredentials {
  accessToken: string;
  refreshToken: string | null;
  accessExpiresAt: number | null;
  refreshExpiresAt: number | null;
  userId: number;
  login: string;
  accountVersion?: number;
}

interface Flow {
  clientId: string;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
  resource: string;
  scopes: string[];
  github?: string;
  repos?: string[];
}

/** A grant to a Joinlet Cloud workspace (no GitHub): valid while the account keeps this session version. */
interface CloudScope { workspace?: string; userId?: number; accountVersion?: number }

interface Code extends CloudScope {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
  scopes: string[];
  repo: string;
  githubSession: string;
}

interface Grant extends CloudScope {
  clientId: string;
  resource: string;
  scopes: string[];
  repo: string;
  githubSession: string;
  expiresAt?: number;
}

/** What the account sees about one agent: one client on one workspace or repository. */
interface AgentRecord { userId: number; authorizedAt: number | null; usedAt: number | null }
export interface ConnectedAgent { id: string; name: string; target: string; cloud: boolean; readOnly: boolean; authorizedAt: number | null; usedAt: number | null }

interface BrowserGrant extends Grant { csrf: string; webToken?: string; }

export interface RemoteAuthOptions {
  /** Trusted operator setting, never read from request bodies or workspace files. */
  deploymentMode?: 'self-hosted' | 'cloud';
  optionalLogin?: boolean;
  adminGithubIds?: ReadonlySet<number>;
  trustProxyHops?: number;
  publicUrl: string;
  /** Marketing origin; when present, the editor is served at publicUrl root. */
  siteUrl?: string;
  analyticsPath?: string;
  /** Scoped server-to-server read access; never a browser/admin session credential. */
  accountDirectoryToken?: string;
  githubClientId?: string;
  githubClientSecret?: string;
  githubAppSlug?: string;
  encryptionKey: string;
  databasePath: string;
  fetch?: typeof fetch;
  now?: () => number;
  repositoryWorker?: boolean;
  repositoryWebhookSecret?: string;
}

/** GitHub handles sign-in; Joinlet issues distinct MCP tokens bound to one chosen repository. */
export function createRemoteAuth(options: RemoteAuthOptions) {
  const publicUrl = options.publicUrl.replace(/\/$/, '');
  const resource = `${publicUrl}/mcp`;
  const key = Buffer.from(options.encryptionKey, 'hex');
  if (!/^[0-9a-f]{64}$/i.test(options.encryptionKey) || key.length !== 32) throw new Error('STRUKT_REMOTE_ENCRYPTION_KEY precisa ter 64 caracteres hexadecimais.');
  if (!URL.canParse(publicUrl) || new URL(publicUrl).origin !== publicUrl || (!publicUrl.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(publicUrl))) {
    throw new Error('STRUKT_PUBLIC_URL precisa ser HTTPS (ou localhost para desenvolvimento).');
  }
  const db = new Database(options.databasePath, { create: true });
  if (options.databasePath !== ':memory:') chmodSync(options.databasePath, 0o600);
  configureRuntimeDatabase(db);
  db.exec('CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, expires INTEGER, PRIMARY KEY(kind, id))');
  const now = options.now ?? Date.now;
  const fetcher = options.fetch ?? fetch;
  const accessPlan = options.deploymentMode === 'cloud' ? CLOUD_BETA_PLAN : SELF_HOSTED_PLAN;
  const accounts = createAccounts(db, now);
  const beta = createBetaAccounts(db, now, options.adminGithubIds, accessPlan, id => {
    const subject = accounts.get(id)?.github_id;
    return subject !== null && subject !== undefined && !!options.adminGithubIds?.has(subject);
  });
  const put = (kind: string, id: string, value: unknown, expires?: number) => {
    db.query('INSERT OR REPLACE INTO records (kind, id, value, expires) VALUES (?, ?, ?, ?)').run(kind, id, JSON.stringify(value), expires ?? null);
  };
  const get = <T>(kind: string, id: string): T | null => {
    const row = db.query('SELECT value, expires FROM records WHERE kind = ? AND id = ?').get(kind, id) as { value: string; expires: number | null } | null;
    if (!row) return null;
    if (row.expires !== null && row.expires <= now()) {
      db.query('DELETE FROM records WHERE kind = ? AND id = ?').run(kind, id);
      return null;
    }
    return JSON.parse(row.value) as T;
  };
  const drop = (kind: string, id: string) => db.query('DELETE FROM records WHERE kind = ? AND id = ?').run(kind, id);
  const take = <T>(kind: string, id: string): T | null => db.transaction(() => {
    const value = get<T>(kind, id);
    if (value) drop(kind, id);
    return value;
  })();
  const encrypt = (value: GithubCredentials) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64url')).join('.');
  };
  const decrypt = (value: string): GithubCredentials => {
    const [iv, tag, data] = value.split('.').map((part) => Buffer.from(part!, 'base64url'));
    const decipher = createDecipheriv('aes-256-gcm', key, iv!);
    decipher.setAuthTag(tag!);
    return JSON.parse(Buffer.concat([decipher.update(data!), decipher.final()]).toString('utf8')) as GithubCredentials;
  };
  const githubJson = async <T>(url: string, init: RequestInit): Promise<T> => {
    const response = await fetcher(url, { ...init, headers: { ...GH_HEADERS, ...init.headers } });
    if (!response.ok) throw new Error(`GitHub respondeu ${response.status}.`);
    return response.json() as Promise<T>;
  };

  const clientsStore = {
    getClient: (id: string) => get<OAuthClientInformationFull>('client', id) ?? undefined,
    registerClient: (client: OAuthClientInformationFull) => {
      for (const redirect of client.redirect_uris) {
        const url = new URL(redirect);
        if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
          throw new InvalidRequestError('URI de retorno precisa ser HTTPS ou loopback local.');
        }
      }
      put('client', client.client_id, client);
      return client;
    },
  };

  // Signing out everywhere (a new session version) also ends the agents' access to Cloud workspaces.
  const staleCloud = (grant: Grant) => !!grant.workspace && (grant.userId === undefined || accounts.get(grant.userId)?.session_version !== grant.accountVersion);
  // Renewals derive the new pair from the used token, so a repeat inside the grace period gets it again without it being stored.
  const derived = (kind: string, seed: string) => createHmac('sha256', key).update(`${kind}:${seed}`).digest('base64url');
  const tokens = (grant: Grant, access: string, refresh: string, expiresIn = 3600): OAuthTokens =>
    ({ access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: expiresIn, scope: grant.scopes.join(' ') });
  const issue = (grant: Grant, seed?: string): OAuthTokens => {
    const access = seed ? derived('access', seed) : secret();
    const refresh = seed ? derived('refresh', seed) : secret();
    put('access', hash(access), { ...grant, expiresAt: Math.floor((now() + 60 * 60_000) / 1000) }, now() + 60 * 60_000);
    put('refresh', hash(refresh), grant, now() + 30 * 24 * 60 * 60_000);
    return tokens(grant, access, refresh);
  };
  /** The account behind a grant that still works, or null. */
  const grantOwner = (grant: Grant): number | null => {
    if (grant.workspace) return staleCloud(grant) ? null : grant.userId!;
    const encrypted = get<string>('github', grant.githubSession);
    if (!encrypted) return null;
    try {
      const credentials = decrypt(encrypted);
      const account = db.query('SELECT id, session_version AS version FROM accounts WHERE github_id = ?').get(credentials.userId) as { id: number; version: number } | null;
      return account && (credentials.accountVersion ?? 0) === account.version ? account.id : null;
    } catch { return null; }
  };
  const target = (grant: Grant) => grant.workspace ?? grant.repo;
  const agentId = (userId: number, grant: Grant) => hash(JSON.stringify([userId, grant.clientId, target(grant)]));
  const grantRows = (...kinds: string[]) => (db.query(`SELECT kind, id, value FROM records WHERE kind IN (SELECT value FROM json_each(?)) AND (expires IS NULL OR expires > ?)`)
    .all(JSON.stringify(kinds), now()) as { kind: string; id: string; value: string }[]).map((row) => ({ ...row, grant: JSON.parse(row.value) as Grant }));
  const dropAgent = (id: string) => {
    for (const row of grantRows('access', 'refresh', 'code')) {
      const owner = grantOwner(row.grant);
      if (owner !== null && agentId(owner, row.grant) === id) drop(row.kind, row.id);
    }
  };

  const provider: OAuthServerProvider = {
    clientsStore,
    async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response) {
      if (params.resource && params.resource.href !== resource) throw new InvalidRequestError('Recurso MCP diferente do Joinlet.');
      const scopes = params.scopes?.length ? params.scopes : ['strukt'];
      if (scopes.some((scope) => scope !== 'strukt')) throw new InvalidRequestError('Escopo MCP desconhecido.');
      const state = secret();
      put('flow', hash(state), {
        clientId: client.client_id, redirectUri: params.redirectUri, state: params.state,
        codeChallenge: params.codeChallenge, resource, scopes,
      } satisfies Flow, now() + 15 * 60_000);
      // The consent page signs the person in when needed, then offers a Cloud workspace or a GitHub repository.
      res.redirect(`${publicUrl}/mcp/consent?state=${encodeURIComponent(state)}`);
    },
    async challengeForAuthorizationCode(client, code) {
      const grant = get<Code>('code', hash(code));
      if (!grant || grant.clientId !== client.client_id) throw new InvalidGrantError('Código expirado ou inválido.');
      return grant.codeChallenge;
    },
    async exchangeAuthorizationCode(client, code, _verifier, redirectUri, requestedResource) {
      const pending = get<Code>('code', hash(code));
      if (!pending || pending.clientId !== client.client_id || (redirectUri && redirectUri !== pending.redirectUri) || (requestedResource && requestedResource.href !== pending.resource)) {
        throw new InvalidGrantError('Código expirado ou associado a outro cliente.');
      }
      return db.transaction(() => {
        const grant = take<Code>('code', hash(code));
        if (!grant) throw new InvalidGrantError('Código já utilizado.');
        const owner = grantOwner(grant);
        if (owner !== null) {
          // Authorizing the same agent on the same workspace again replaces what it held, permission included.
          dropAgent(agentId(owner, grant));
          put('agent', agentId(owner, grant), { userId: owner, authorizedAt: now(), usedAt: null } satisfies AgentRecord);
        }
        return issue(grant);
      }).immediate();
    },
    async exchangeRefreshToken(client, token, scopes, requestedResource) {
      const valid = (grant: Grant | null): grant is Grant => !!grant && !staleCloud(grant) && grant.clientId === client.client_id
        && (!requestedResource || requestedResource.href === grant.resource) && (!scopes || scopes.every((scope) => grant.scopes.includes(scope)));
      return db.transaction(() => {
        const rotated = get<Grant>('rotated', hash(token));
        if (rotated) {
          // Only while the pair it produced is still untouched: renewing or revoking it ends the grace.
          const refresh = derived('refresh', token);
          const access = derived('access', token);
          const expiresAt = get<Grant>('access', hash(access))?.expiresAt;
          if (!valid(rotated) || !get('refresh', hash(refresh)) || !expiresAt) throw new InvalidGrantError('Refresh token expirado ou inválido.');
          return tokens(rotated, access, refresh, Math.max(0, expiresAt - Math.floor(now() / 1000)));
        }
        if (!valid(get<Grant>('refresh', hash(token)))) throw new InvalidGrantError('Refresh token expirado ou inválido.');
        const grant = take<Grant>('refresh', hash(token))!;
        const next = { ...grant, scopes: scopes?.length ? scopes : grant.scopes };
        put('rotated', hash(token), next, now() + ROTATION_GRACE_MS);
        return issue(next, token);
      }).immediate();
    },
    async verifyAccessToken(token): Promise<AuthInfo> {
      const grant = get<Grant>('access', hash(token));
      if (!grant || staleCloud(grant)) throw new InvalidTokenError('Token MCP expirado ou inválido.');
      return { token, clientId: grant.clientId, scopes: grant.scopes, expiresAt: grant.expiresAt, resource: new URL(grant.resource), extra: { repo: grant.repo, githubSession: grant.githubSession } };
    },
    async revokeToken(client, request) {
      const id = hash(request.token);
      if (get<Grant>('access', id)?.clientId === client.client_id) drop('access', id);
      if (get<Grant>('refresh', id)?.clientId === client.client_id) drop('refresh', id);
      if (get<Grant>('rotated', id)?.clientId === client.client_id) drop('rotated', id);
    },
  };

  const githubEnabled = !!options.githubClientId && !!options.githubClientSecret;
  const githubAuthorizeUrl = (state: string) => {
    const github = new URL('https://github.com/login/oauth/authorize');
    github.searchParams.set('client_id', options.githubClientId!);
    github.searchParams.set('redirect_uri', `${publicUrl}/github/callback`);
    github.searchParams.set('state', state);
    return github.href;
  };
  const clientRedirect = (flow: Flow, code: string) => {
    const redirect = new URL(flow.redirectUri);
    redirect.searchParams.set('code', code);
    if (flow.state) redirect.searchParams.set('state', flow.state);
    redirect.searchParams.set('iss', `${publicUrl}/`);
    return redirect.href;
  };
  const githubRefreshes = new Map<string, Promise<GithubCredentials>>();
  const revokedSessions = new Set<string>();
  const githubForGrant = async (grant: Grant, pendingProjection = false): Promise<{ token: string; repo: string; userId: number }> => {
    if (revokedSessions.has(grant.githubSession)) throw new InvalidGrantError('Autorização revogada.');
    const encrypted = get<string>('github', grant.githubSession);
    if (!encrypted) throw new InvalidGrantError('Autorização GitHub expirada.');
    let credentials = decrypt(encrypted);
    if (credentials.accessExpiresAt !== null && credentials.accessExpiresAt < now() + 60_000) {
      let pending = githubRefreshes.get(grant.githubSession);
      if (!pending) {
        pending = (async () => {
          if (!credentials.refreshToken || (credentials.refreshExpiresAt !== null && credentials.refreshExpiresAt <= now())) throw new InvalidGrantError('Reconecte sua conta GitHub.');
          const fresh = await githubJson<{ access_token: string; refresh_token?: string; expires_in?: number; refresh_token_expires_in?: number }>(
            'https://github.com/login/oauth/access_token', {
              method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' },
              body: JSON.stringify({ client_id: options.githubClientId, client_secret: options.githubClientSecret, grant_type: 'refresh_token', refresh_token: credentials.refreshToken }),
            },
          );
          const updated = {
            ...credentials, accessToken: fresh.access_token,
            refreshToken: fresh.refresh_token ?? credentials.refreshToken,
            accessExpiresAt: fresh.expires_in ? now() + fresh.expires_in * 1000 : null,
            refreshExpiresAt: fresh.refresh_token_expires_in ? now() + fresh.refresh_token_expires_in * 1000 : credentials.refreshExpiresAt,
          };
          if (revokedSessions.has(grant.githubSession)) throw new InvalidGrantError('Autorização revogada.');
          put('github', grant.githubSession, encrypt(updated), now() + 30 * 24 * 60 * 60_000);
          return updated;
        })();
        githubRefreshes.set(grant.githubSession, pending);
        void pending.then(() => githubRefreshes.delete(grant.githubSession), () => githubRefreshes.delete(grant.githubSession));
      }
      credentials = await pending;
    }
    if ('webToken' in grant && typeof grant.webToken === 'string') {
      const session = webSession(grant.webToken);
      if (!session || session.githubSession !== grant.githubSession || (!pendingProjection && grant.repo && session.repo !== grant.repo)) {
        throw new InvalidGrantError('Sign in again.');
      }
      return { token: credentials.accessToken, repo: grant.repo, userId: session.userId };
    }
    const account = accounts.github(credentials.userId, credentials.login);
    if ((credentials.accountVersion ?? 0) !== account.session_version) throw new InvalidGrantError('Sign in again.');
    return { token: credentials.accessToken, repo: grant.repo, userId: account.id };
  };

  /** `at`: when the person last signed in (absent on older sessions), so sensitive actions can ask for a recent entry. */
  type WebSession = { userId: number; login: string; csrf: string; repo?: string; githubSession?: string; version?: number; at?: number };
  type WebFlow = { verifier: string; connection?: string; agent?: string };
  const browserGrant = (token: string) => get<BrowserGrant>('browser', hash(token));
  const webGrant = (token: string, session: WebSession, repo: string): BrowserGrant => ({
    clientId: 'joinlet-web', resource, scopes: ['strukt'], repo, githubSession: session.githubSession!, csrf: session.csrf, webToken: token,
  });
  const webSession = (token: string): WebSession | null => {
    const session = get<WebSession>('web-session', tokenHash(token));
    const account = session ? accounts.get(session.userId) : null;
    return session && account && (session.version ?? 0) === account.session_version ? { ...session, login: account.name } : null;
  };
  const createWebSession = (userId: number) => {
    const account = accounts.get(userId);
    if (!account) throw new InvalidGrantError('Invalid account.');
    accounts.signedIn(userId);
    const token = authToken();
    const session = { userId, login: account.name, csrf: authToken(), version: account.session_version, at: now() };
    put('web-session', tokenHash(token), session, now() + 30 * 24 * 60 * 60_000);
    return { token, ...session };
  };
  return {
    database: db,
    accounts, createWebSession,
    accessPlan,
    provider,
    beta,
    publicUrl,
    resource,
    /** `agent`: the pending agent authorization to return to after signing in (never an address). */
    startWebLogin(connection?: string, agent?: unknown) {
      if (!options.githubClientId || !options.githubClientSecret) throw new InvalidRequestError('GitHub sign-in is not enabled.');
      const state = secret();
      const verifier = secret();
      put('web-flow', hash(state), { verifier: hash(verifier), ...(connection ? { connection: hash(connection) } : {}), ...(typeof agent === 'string' && WEB_STATE.test(agent) ? { agent } : {}) } satisfies WebFlow, now() + 10 * 60_000);
      const url = new URL('https://github.com/login/oauth/authorize');
      url.searchParams.set('client_id', options.githubClientId);
      url.searchParams.set('redirect_uri', `${publicUrl}/github/callback`);
      url.searchParams.set('state', state);
      return { url: url.href, verifier };
    },
    isWebFlow(state: string) { return !!get('web-flow', hash(state)); },
    async finishWebLogin(code: string, state: string, verifier: string, currentToken?: string) {
      const flow = get<WebFlow>('web-flow', hash(state));
      if (!flow || hash(verifier) !== flow.verifier || (flow.connection && (!currentToken || hash(currentToken) !== flow.connection || !webSession(currentToken)))) {
        throw new InvalidGrantError('Sign-in expired. Please try again.');
      }
      take('web-flow', hash(state));
      const body = await githubJson<{ access_token?: string; refresh_token?: string; expires_in?: number; refresh_token_expires_in?: number }>('https://github.com/login/oauth/access_token', {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: options.githubClientId, client_secret: options.githubClientSecret, code, redirect_uri: `${publicUrl}/github/callback` }),
      });
      if (!body.access_token) throw new InvalidGrantError('GitHub did not authorize sign-in.');
      const user = await githubJson<{ id: number; login: string }>('https://api.github.com/user', { headers: { authorization: `Bearer ${body.access_token}` } });
      if (!Number.isSafeInteger(user.id) || user.id <= 0 || typeof user.login !== 'string') throw new InvalidGrantError('Invalid GitHub identity.');
      const selected = flow.connection ? webSession(currentToken!)?.repo : undefined;
      if (selected) {
        const repository = await githubJson<{ permissions?: { push?: boolean } }>(`https://api.github.com/repos/${selected}`, { headers: { authorization: `Bearer ${body.access_token}` } });
        if (!repository.permissions?.push) throw new InvalidGrantError('The GitHub account cannot write to the selected repository.');
      }
      const githubSession = randomUUID();
      const credentials = encrypt({ userId: user.id, login: user.login, accessToken: body.access_token, refreshToken: body.refresh_token ?? null, accessExpiresAt: body.expires_in ? now() + body.expires_in * 1000 : null, refreshExpiresAt: body.refresh_token_expires_in ? now() + body.refresh_token_expires_in * 1000 : null });
      return db.transaction(() => {
        const current = flow.connection ? webSession(currentToken!) : null;
        if (flow.connection && !current) throw new InvalidGrantError('Sign in again.');
        // Authorizing GitHub while signed in links that identity to this account (when free), so a later
        // "Sign in with GitHub" opens the same account instead of creating another one.
        if (current) accounts.linkGithub(current.userId, user.id, user.login);
        const account = current ? accounts.get(current.userId)! : accounts.github(user.id, user.login);
        if (current?.repo !== selected) throw new InvalidGrantError('The selected repository changed. Try again.');
        const token = current ? currentToken! : secret();
        const existing = current ? null : db.query("SELECT repo FROM beta_workspaces WHERE owner = ? AND repo NOT LIKE 'cloud:%' ORDER BY created LIMIT 1").get(String(account.id)) as { repo: string } | null;
        const session: WebSession = { userId: account.id, login: account.name, csrf: current?.csrf ?? secret(), version: account.session_version, githubSession, repo: current?.repo ?? existing?.repo, at: now() };
        put('github', githubSession, credentials, now() + 30 * 24 * 60 * 60_000);
        put('web-session', hash(token), session, now() + 30 * 24 * 60 * 60_000);
        if (current?.githubSession) drop('github', current.githubSession);
        return { token, ...session, agent: flow.agent };
      })();
    },
    webGithubGrant(token: string) {
      const session = webSession(token);
      return session?.githubSession ? webGrant(token, session, '') : null;
    },
    selectWebRepo(token: string, githubSession: string, expectedRepo: string | null, repo?: string) {
      return db.transaction(() => {
        const session = webSession(token);
        if (!session || session.githubSession !== githubSession || (session.repo ?? null) !== expectedRepo) return false;
        if (repo) beta.claim(session.userId, repo);
        const expires = (db.query("SELECT expires FROM records WHERE kind = 'web-session' AND id = ?").get(hash(token)) as { expires: number }).expires;
        put('web-session', hash(token), { ...session, repo }, expires);
        return true;
      }).immediate();
    },
    webSession,
    revokeWebSession(token: string) { drop('web-session', hash(token)); },
    async githubCallback(code: string, state: string): Promise<{ state: string; repos: string[]; client: string; redirectOrigin: string }> {
      const flow = get<Flow>('flow', hash(state));
      if (!flow || flow.github) throw new InvalidGrantError('Autorização expirada ou já utilizada.');
      const client = clientsStore.getClient(flow.clientId);
      if (!client) throw new InvalidGrantError('Cliente MCP não encontrado.');
      const body = await githubJson<{ access_token: string; refresh_token?: string; expires_in?: number; refresh_token_expires_in?: number }>(
        'https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ client_id: options.githubClientId, client_secret: options.githubClientSecret, code, redirect_uri: `${publicUrl}/github/callback` }),
        },
      );
      if (!body.access_token) throw new InvalidGrantError('GitHub não concedeu acesso.');
      const user = await githubJson<{ id: number; login: string }>('https://api.github.com/user', { headers: { authorization: `Bearer ${body.access_token}` } });
      const account = accounts.github(user.id, user.login);
      const credentials: GithubCredentials = {
        accountVersion: account.session_version,
        accessToken: body.access_token, refreshToken: body.refresh_token ?? null,
        accessExpiresAt: body.expires_in ? now() + body.expires_in * 1000 : null,
        refreshExpiresAt: body.refresh_token_expires_in ? now() + body.refresh_token_expires_in * 1000 : null,
        userId: user.id, login: user.login,
      };
      const repos: string[] = [];
      for (let page = 1; page <= 10; page++) {
        const batch = await githubJson<{ full_name: string; permissions?: { push?: boolean } }[]>(
          `https://api.github.com/user/repos?per_page=100&page=${page}&sort=updated`,
          { headers: { authorization: `Bearer ${body.access_token}` } },
        );
        repos.push(...batch.filter((repo) => repo.permissions?.push).map((repo) => repo.full_name));
        if (batch.length < 100) break;
      }
      put('flow', hash(state), { ...flow, github: encrypt(credentials), repos } satisfies Flow, now() + 15 * 60_000);
      return { state, repos, client: client.client_name ?? 'Agente MCP', redirectOrigin: new URL(flow.redirectUri).origin };
    },
    githubForFlow(state: string, repo: string): { token: string; repo: string; userId: number } {
      const flow = get<Flow>('flow', hash(state));
      if (!flow?.github || !flow.repos?.includes(repo)) throw new InvalidGrantError('Repositório não autorizado ou sessão expirada.');
      const credentials = decrypt(flow.github);
      return { token: credentials.accessToken, repo, userId: accounts.github(credentials.userId, credentials.login).id };
    },
    selectRepo(state: string, repo: string, readOnly = false): { redirect: string; browserToken: string } {
      const pending = get<Flow>('flow', hash(state));
      if (!pending?.github || !pending.repos?.includes(repo)) throw new InvalidGrantError('Repositório não autorizado ou sessão expirada.');
      const flow = take<Flow>('flow', hash(state));
      if (!flow?.github || !flow.repos?.includes(repo)) throw new InvalidGrantError('Repositório não autorizado ou sessão expirada.');
      const githubSession = randomUUID();
      put('github', githubSession, flow.github, now() + 30 * 24 * 60 * 60_000);
      const code = secret();
      put('code', hash(code), {
        clientId: flow.clientId, redirectUri: flow.redirectUri, codeChallenge: flow.codeChallenge,
        resource: flow.resource, scopes: readOnly ? [READ_SCOPE] : flow.scopes, repo, githubSession,
      } satisfies Code, now() + 5 * 60_000);
      const browserToken = secret();
      put('browser', hash(browserToken), {
        clientId: flow.clientId, redirectUri: flow.redirectUri, resource: flow.resource,
        scopes: flow.scopes, repo, githubSession, csrf: secret(),
      }, now() + 30 * 24 * 60 * 60_000);
      return { redirect: clientRedirect(flow, code), browserToken };
    },
    /** The pending MCP authorization behind the consent page, or null when it expired or went to GitHub. */
    consentFlow(state: string): { client: string; redirectOrigin: string; github: boolean } | null {
      const flow = get<Flow>('flow', hash(state));
      if (!flow || flow.github) return null;
      return { client: clientsStore.getClient(flow.clientId)?.client_name ?? 'Agente MCP', redirectOrigin: new URL(flow.redirectUri).origin, github: githubEnabled };
    },
    consentGithub(state: string): string | null {
      const flow = get<Flow>('flow', hash(state));
      return githubEnabled && flow && !flow.github ? githubAuthorizeUrl(state) : null;
    },
    /** Finishes an MCP authorization with Cloud workspace `workspace`, which `ownerOf` says the signed-in account owns. */
    selectCloudWorkspace(state: string, sessionToken: string, workspace: string, ownerOf: (workspace: string) => number, readOnly = false): string {
      const session = webSession(sessionToken);
      if (!session) throw new InvalidGrantError('Entre novamente no Joinlet.');
      if (ownerOf(workspace) !== session.userId) throw new InvalidGrantError('Workspace não autorizado.');
      const flow = take<Flow>('flow', hash(state));
      if (!flow || flow.github) throw new InvalidGrantError('Autorização expirada ou já utilizada.');
      const code = secret();
      put('code', hash(code), {
        clientId: flow.clientId, redirectUri: flow.redirectUri, codeChallenge: flow.codeChallenge,
        resource: flow.resource, scopes: readOnly ? [READ_SCOPE] : flow.scopes, repo: workspace, githubSession: '',
        workspace, userId: session.userId, accountVersion: accounts.get(session.userId)!.session_version,
      } satisfies Code, now() + 5 * 60_000);
      return clientRedirect(flow, code);
    },
    /** The person refused: ends the pending authorization and returns where to tell the agent. */
    denyFlow(state: string): string {
      const flow = take<Flow>('flow', hash(state));
      if (!flow) throw new InvalidGrantError('Autorização expirada ou já utilizada.');
      const redirect = new URL(flow.redirectUri);
      redirect.searchParams.set('error', 'access_denied');
      if (flow.state) redirect.searchParams.set('state', flow.state);
      redirect.searchParams.set('iss', `${publicUrl}/`);
      return redirect.href;
    },
    connectedAgents(userId: number): ConnectedAgent[] {
      const found = new Map<string, ConnectedAgent>();
      for (const { grant } of grantRows('access', 'refresh')) {
        if (grantOwner(grant) !== userId) continue;
        const id = agentId(userId, grant);
        const record = get<AgentRecord>('agent', id);
        found.set(id, {
          id, name: clientsStore.getClient(grant.clientId)?.client_name ?? 'Agente MCP', target: target(grant), cloud: !!grant.workspace,
          readOnly: !grant.scopes.includes('strukt') && (found.get(id)?.readOnly ?? true),
          authorizedAt: record?.authorizedAt ?? null, usedAt: record?.usedAt ?? null,
        });
      }
      return [...found.values()].sort((a, b) => (b.usedAt ?? b.authorizedAt ?? 0) - (a.usedAt ?? a.authorizedAt ?? 0));
    },
    /** Forgets what was kept about an agent once nothing of its access still works. */
    forgetEndedAgents() {
      db.transaction(() => {
        const live = new Set(grantRows('access', 'refresh').flatMap(({ grant }) => {
          const owner = grantOwner(grant);
          return owner === null ? [] : [agentId(owner, grant)];
        }));
        for (const { id } of db.query("SELECT id FROM records WHERE kind = 'agent'").all() as { id: string }[]) if (!live.has(id)) drop('agent', id);
      }).immediate();
    },
    /** Ends one of the account's agents; false when the account has none by that id. */
    disconnectAgent(userId: number, id: string): boolean {
      return db.transaction(() => {
        if (!this.connectedAgents(userId).some((agent) => agent.id === id)) return false;
        dropAgent(id);
        drop('agent', id);
        return true;
      }).immediate();
    },
    browserGrant,
    browserAccess(cookies: string | undefined): BrowserGrant | null {
      const token = heldCookie(cookies, 'joinlet_session');
      const session = token ? webSession(token) : null;
      if (session?.githubSession) return session.repo ? webGrant(token!, session, session.repo) : null;
      const legacyToken = heldCookie(cookies, 'strukt_session');
      const legacy = legacyToken ? browserGrant(legacyToken) : null;
      if (session && session.repo !== legacy?.repo) return null;
      return legacy;
    },
    revokeBrowser(token: string): void {
      const grant = get<BrowserGrant>('browser', hash(token));
      if (!grant) return;
      revokedSessions.add(grant.githubSession);
      const rows = db.query("SELECT kind, id, value FROM records WHERE kind IN ('access', 'refresh', 'browser')").all() as { kind: string; id: string; value: string }[];
      for (const row of rows) {
        const value = JSON.parse(row.value) as { githubSession?: string };
        if (value.githubSession === grant.githubSession) drop(row.kind, row.id);
      }
      drop('github', grant.githubSession);
    },
    /**
     * Deletes every `records` row tied to account `id`: web sessions, GitHub credentials (also the ones an agent's
     * GitHub authorization holds for the same GitHub identity) and the agent grants made with them. Call it inside the
     * account deletion's transaction; the revoked sessions also stop a token refresh already in flight from saving again.
     */
    forgetAccountRecords(id: number): void {
      const subject = accounts.get(id)?.github_id ?? null;
      const rows = (db.query("SELECT kind, id, value FROM records WHERE kind IN ('web-session', 'github', 'access', 'refresh', 'rotated', 'agent', 'code', 'browser', 'flow')").all() as { kind: string; id: string; value: string }[])
        .flatMap(row => { try { return [{ ...row, data: JSON.parse(row.value) as unknown }]; } catch { return []; } });
      const field = (data: unknown, name: string) => (data && typeof data === 'object' ? (data as Record<string, unknown>)[name] : undefined);
      const subjectOf = (blob: unknown) => { try { return typeof blob === 'string' ? decrypt(blob).userId : null; } catch { return null; } };
      const sessions = new Set<string>();
      for (const row of rows) {
        if (row.kind === 'web-session' && field(row.data, 'userId') === id && typeof field(row.data, 'githubSession') === 'string') sessions.add(field(row.data, 'githubSession') as string);
        if (row.kind === 'github' && subject !== null && subjectOf(row.data) === subject) sessions.add(row.id);
      }
      for (const row of rows) {
        const session = field(row.data, 'githubSession');
        const mine = row.kind === 'web-session' ? field(row.data, 'userId') === id
          : row.kind === 'github' ? sessions.has(row.id)
          : row.kind === 'flow' ? subject !== null && subjectOf(field(row.data, 'github')) === subject
          : field(row.data, 'userId') === id || (typeof session === 'string' && sessions.has(session));
        if (mine) drop(row.kind, row.id);
      }
      for (const session of sessions) revokedSessions.add(session);
    },
    githubForGrant,
    async githubToken(accessToken: string): Promise<{ token: string; repo: string; userId: number }> {
      const grant = get<Grant>('access', hash(accessToken));
      if (!grant || grant.workspace) throw new InvalidGrantError('Token MCP inválido.');
      return githubForGrant(grant);
    },
    /** What an MCP access token reaches: a Cloud workspace of its account, or a GitHub repository. */
    async mcpGrant(accessToken: string): Promise<{ readOnly: boolean } & ({ kind: 'cloud'; workspace: string; userId: number } | ({ kind: 'github' } & Awaited<ReturnType<typeof githubForGrant>>))> {
      const grant = get<Grant>('access', hash(accessToken));
      if (!grant) throw new InvalidGrantError('Token MCP inválido.');
      if (grant.workspace && staleCloud(grant)) throw new InvalidGrantError('Entre novamente no Joinlet.');
      const reached = grant.workspace
        ? { kind: 'cloud' as const, workspace: grant.workspace, userId: grant.userId! }
        : { kind: 'github' as const, ...(await githubForGrant(grant)) };
      const id = agentId(reached.userId, grant);
      const record = get<AgentRecord>('agent', id);
      // One write a minute is enough for "last used". Grants from before this record have no authorization date.
      if ((record?.usedAt ?? 0) < now() - 60_000 && get('access', hash(accessToken))) {
        put('agent', id, { userId: reached.userId, authorizedAt: record?.authorizedAt ?? null, usedAt: now() } satisfies AgentRecord);
      }
      return { ...reached, readOnly: !grant.scopes.includes('strukt') };
    },
    healthy: () => { db.query('SELECT 1').get(); },
    close: () => db.close(),
  };
}

export type RemoteAuth = ReturnType<typeof createRemoteAuth>;
