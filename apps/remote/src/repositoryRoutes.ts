import type { Request, Response } from 'express';
import { setRequestPlans } from '@strukt/workspace/access-context';
import { BetaLimitError, loadWorkspace, MANIFEST_PATH } from '@strukt/workspace';
import type { RemoteAuth, RemoteAuthOptions } from './auth';
import { heldCookie } from './cookies';
import { GithubHttpError, githubApi, githubReview, listWritableRepositories, openGithubWorkspace, validGithubRepo } from './githubWorkspace';
import { HostedError } from './hostedStore';

export function repositoryRoutes(
  options: RemoteAuthOptions,
  auth: RemoteAuth,
  guard: (req: Request, access: { csrf: string }) => void,
  limit: (req: Request) => void,
  accessChanged: () => void,
) {
  const configured = Boolean(options.githubClientId && options.githubClientSecret);
  const appSlug = options.githubAppSlug && /^[a-z0-9-]+$/.test(options.githubAppSlug) ? options.githubAppSlug : undefined;
  const installUrl = appSlug ? `https://github.com/apps/${appSlug}/installations/new` : null;
  return async (req: Request, res: Response) => {
    if (heldCookie(req.headers.cookie, 'joinlet_guest')) throw new HostedError(403, 'Repository access requires your own Joinlet session.');
    const token = heldCookie(req.headers.cookie, 'joinlet_session');
    const session = token ? auth.webSession(token) : null;
    const webGrant = token ? auth.webGithubGrant(token) : null;
    const grant = auth.browserAccess(req.headers.cookie);
    const access = session ?? grant;
    if (!access) throw new HostedError(401, 'Sign in to manage repositories.');
    guard(req, access);
    const gitOptions = { fetch: options.fetch };
    try {
      if (req.path === '/api/github/repositories' && req.method === 'GET') {
        let repos: string[] = [];
        if (webGrant) {
          limit(req);
          const github = await auth.githubForGrant(webGrant);
          repos = await listWritableRepositories(githubApi(github.token, options.fetch), appSlug);
        }
        const cloud = session && auth.database.query('SELECT 1 FROM hosted_workspaces WHERE owner = ?').get(session.userId);
        return res.json({ configured, webSession: !!session, authorized: !!webGrant, repos, installUrl, canOpenCloud: !!cloud || (!!session && auth.beta.accountPlan(session.userId).limits.workspaces === null) });
      }
      if (req.path === '/api/github/authorize' && req.method === 'POST') {
        if (!configured || !session || !token) throw new HostedError(403, 'GitHub authorization is unavailable for this session.');
        limit(req);
        const flow = auth.startWebLogin(token);
        res.cookie('joinlet_oauth', flow.verifier, { httpOnly: true, secure: auth.publicUrl.startsWith('https:'), sameSite: 'lax', path: '/', maxAge: 10 * 60_000 });
        return res.json({ url: flow.url });
      }
      if (req.path === '/api/github/select' && req.method === 'POST') {
        if (!session || !webGrant || !token) throw new HostedError(403, 'Authorize GitHub before choosing a repository.');
        if (req.body?.current !== (session.repo ?? null)) throw new HostedError(409, 'The selected repository changed. Reload and try again.');
        const repo = req.body?.repo;
        if (repo !== null && (typeof repo !== 'string' || !validGithubRepo(repo))) throw new HostedError(400, 'Invalid GitHub repository.');
        if (repo === null) {
          const cloud = auth.database.query('SELECT 1 FROM hosted_workspaces WHERE owner = ?').get(session.userId);
          if (!cloud && auth.beta.accountPlan(session.userId).limits.workspaces !== null) throw new HostedError(403, 'This account has no available Joinlet Cloud workspace.');
        } else {
          limit(req);
          const github = await auth.githubForGrant(webGrant);
          const repos = await listWritableRepositories(githubApi(github.token, options.fetch), appSlug);
          if (!repos.includes(repo.toLowerCase())) throw new HostedError(403, 'GitHub has not granted write access to this repository.');
          const adapter = await openGithubWorkspace({ ...gitOptions, token: github.token, repo: repo.toLowerCase(), userId: 0 });
          const manifest = await adapter.read(MANIFEST_PATH);
          if (manifest === null ? (await adapter.list()).length > 0 : !(await loadWorkspace(adapter))) {
            throw new HostedError(422, 'The GitHub repository has an invalid Joinlet workspace.');
          }
        }
        if (!auth.selectWebRepo(token, webGrant.githubSession, session.repo ?? null, repo?.toLowerCase())) throw new HostedError(409, 'The selected repository changed. Reload and try again.');
        accessChanged();
        return res.json({ ok: true });
      }
      if (req.path === '/api/github/review' && (req.method === 'GET' || req.method === 'POST')) {
        const repo = req.method === 'GET' ? req.query.repo : req.body?.repo;
        if (!grant || repo !== grant.repo) throw new HostedError(403, 'This session cannot access that repository.');
        const github = await auth.githubForGrant(grant);
        if (req.method === 'POST') {
          setRequestPlans(auth.beta.accountPlan(github.userId), auth.beta.workspacePlan(github.repo));
          const adapter = await openGithubWorkspace({ ...gitOptions, ...github, userId: 0 });
          const url = await adapter.flush();
          return res.json({ url });
        }
        return res.json(await githubReview({ ...gitOptions, ...github }, req.query.diff === '1'));
      }
      throw new HostedError(404, 'GitHub route not found.');
    } catch (error) {
      if (error instanceof GithubHttpError) throw new HostedError(error.status === 401 ? 401 : 502, error.status === 401 ? 'Authorize GitHub again to continue.' : error.message);
      if (error instanceof HostedError || error instanceof BetaLimitError) throw error;
      throw new HostedError(502, error instanceof Error ? error.message : 'GitHub is unavailable.');
    }
  };
}
