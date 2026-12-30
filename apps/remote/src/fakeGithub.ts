import { createHash } from 'node:crypto';

/**
 * A GitHub that answers like the real one for what Joinlet calls, with failures that can be switched on. Test only.
 */
export function createFakeGithub(files: Record<string, string> = { 'package.json': '{"name":"api","dependencies":{"express":"^5"}}', 'README.md': '# API\n', 'src/api.ts': 'export const api=true;\n' }) {
  const sha = (text: string) => createHash('sha1').update(text).digest('hex');
  const blobs = new Map<string, string>(), trees = new Map<string, Map<string, string>>(), commits = new Map<string, { tree: string; parents: string[] }>(), refs = new Map<string, string>();
  const blob = (text: string) => { const id = sha(text); blobs.set(id, text); return id; };
  /** A tree is stored flat; the id of a folder inside it is its own flat tree. */
  const tree = (entries: Map<string, string>) => { const id = sha(JSON.stringify([...entries].sort())); trees.set(id, new Map(entries)); return id; };
  let serial = 0;
  const commit = (entries: Map<string, string>, parents: string[]) => { const id = sha(`${++serial}:${parents.join()}:${tree(entries)}`); commits.set(id, { tree: tree(entries), parents }); return id; };
  const filesAt = (ref: string) => trees.get(commits.get(refs.get(ref) ?? ref)!.tree)!;
  refs.set('main', commit(new Map(Object.entries(files).map(([path, text]) => [path, blob(text)])), []));

  interface Pull { number: number; html_url: string; title: string; body: string; state: 'open' | 'closed'; merged: boolean; head: { ref: string; sha: string; repo: { full_name: string } } }
  const repo = { id: 1, full_name: 'org/repo', private: true, default_branch: 'main', archived: false, disabled: false, permissions: { push: true } };
  const pulls: Pull[] = [];
  type Failure = 'down' | 'timeout' | 'cut' | '500' | '502' | '401' | 'forbidden' | 'protected' | 'protected-classic' | 'gone' | 'ratelimit' | 'refuse-pull' | 'lost-answer';
  let failure: Failure | null = null;
  let calls: string[] = [];
  let before: { match: RegExp; run: () => void } | null = null;

  const ancestors = (id: string): string[] => [id, ...(commits.get(id)?.parents.flatMap(ancestors) ?? [])];
  /** An open PR's head follows its branch; a finished one keeps the commit it finished with. */
  const follow = () => { for (const pull of pulls) if (pull.state === 'open') pull.head.sha = refs.get(pull.head.ref) ?? pull.head.sha; };
  const json = (value: unknown, status = 200, headers?: Record<string, string>) => Response.json(value, { status, headers });
  const refused = (status: number, message: string, headers?: Record<string, string>) => json({ message }, status, headers);

  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input)), path = decodeURIComponent(url.pathname), method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (url.hostname === 'github.com') return json({ access_token: 'synthetic' });
    calls.push(`${method} ${path}`);
    if (before?.match.test(`${method} ${path}`)) { const { run } = before; before = null; run(); }
    if (failure === 'down') throw Object.assign(new TypeError('fetch failed'), { code: 'ConnectionRefused' });
    if (failure === 'timeout') throw new DOMException('The operation timed out.', 'TimeoutError');
    if (failure === 'cut') return new Response(new ReadableStream({ start: (stream) => stream.error(new TypeError('terminated')) }), { status: 200 });
    if (failure === '500' || failure === '502') return refused(Number(failure), 'Server Error');
    if (failure === '401') return refused(401, 'Bad credentials');
    if (failure === 'ratelimit') return refused(403, 'API rate limit exceeded', { 'x-ratelimit-remaining': '0' });
    if (path === '/user') return json({ id: 7, login: 'synthetic' });
    if (path === '/user/repos') return json([repo]);
    const match = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path);
    if (!match || failure === 'gone') return refused(404, 'Not Found');
    const rest = match[2] ?? '';
    if (method !== 'GET') {
      if (repo.archived) return refused(403, 'Repository was archived so is read-only.');
      if (failure === 'forbidden') return refused(403, 'Resource not accessible by integration');
    }
    if (!rest) return json(repo);
    if (/^\/rules\/branches\//.test(rest)) return json(failure === 'protected' ? [{ type: 'pull_request' }] : []);
    follow();
    const branch = /^\/branches\/(.+)$/.exec(rest);
    if (branch) return refs.has(branch[1]!) ? json({ protected: failure === 'protected-classic' }) : refused(404, 'Branch not found');
    if (rest === '/branches') return json([...refs.keys()].map((name) => ({ name })));
    if (rest === '/pulls' && method === 'GET') {
      const state = url.searchParams.get('state') ?? 'open', head = url.searchParams.get('head')?.split(':')[1];
      return json(pulls.filter((pull) => (state === 'all' || pull.state === state) && (!head || pull.head.ref === head)));
    }
    if (rest === '/pulls') {
      if (failure === 'refuse-pull') return refused(422, 'Validation Failed');
      const pull: Pull = { number: pulls.length + 1, html_url: `https://github.com/${repo.full_name}/pull/${pulls.length + 1}`, title: body.title, body: body.body, state: 'open', merged: false, head: { ref: body.head, sha: '', repo: { full_name: repo.full_name } } };
      pulls.push(pull);
      return json(pull, 201);
    }
    const one = /^\/pulls\/(\d+)$/.exec(rest);
    if (one) {
      const pull = pulls[Number(one[1]) - 1];
      if (!pull) return refused(404, 'Not Found');
      if (method === 'PATCH') Object.assign(pull, body);
      return json(pull);
    }
    let found = /^\/git\/ref\/heads\/(.+)$/.exec(rest);
    if (found) return refs.has(found[1]!) ? json({ object: { sha: refs.get(found[1]!) } }) : refused(404, 'Not Found');
    if (rest === '/git/refs') {
      const name = body.ref.replace('refs/heads/', '');
      if (refs.has(name)) return refused(422, 'Reference already exists');
      refs.set(name, body.sha);
      return json({}, 201);
    }
    found = /^\/git\/refs\/heads\/(.+)$/.exec(rest);
    if (found) {
      if (failure === 'protected') return refused(422, 'Repository rule violations found: changes must be made through a pull request.');
      if (failure === 'protected-classic') return refused(422, `Protected branch update failed for refs/heads/${found[1]}.`);
      if (!ancestors(body.sha).includes(refs.get(found[1]!)!)) return refused(422, 'Update is not a fast forward');
      refs.set(found[1]!, body.sha);
      if (failure === 'lost-answer') { failure = null; throw new TypeError('socket closed'); }
      return json({});
    }
    found = /^\/git\/commits\/(.+)$/.exec(rest);
    if (found) return json({ tree: { sha: commits.get(found[1]!)!.tree } });
    found = /^\/git\/trees\/(.+)$/.exec(rest);
    if (found) {
      const entries = trees.get(found[1]!)!, file = ([path, id]: [string, string]) => ({ path, type: 'blob', mode: '100644', sha: id, size: Buffer.byteLength(blobs.get(id)!) });
      if (url.searchParams.has('recursive')) return json({ tree: [...entries].map(file) });
      const folders = new Map<string, Map<string, string>>();
      for (const [path, id] of entries) {
        const slash = path.indexOf('/');
        if (slash < 0) continue;
        const name = path.slice(0, slash);
        folders.set(name, (folders.get(name) ?? new Map()).set(path.slice(slash + 1), id));
      }
      return json({ tree: [...[...entries].filter(([path]) => !path.includes('/')).map(file), ...[...folders].map(([name, inside]) => ({ path: name, type: 'tree', mode: '040000', sha: tree(inside) }))] });
    }
    found = /^\/git\/blobs\/(.+)$/.exec(rest);
    if (found) return json({ encoding: 'base64', content: Buffer.from(blobs.get(found[1]!)!).toString('base64') });
    if (rest === '/git/blobs') return json({ sha: blob(Buffer.from(body.content, 'base64').toString('utf8')) }, 201);
    if (rest === '/git/trees') {
      const next = new Map(trees.get(body.base_tree));
      for (const change of body.tree) if (change.sha === null) next.delete(change.path); else next.set(change.path, change.sha);
      return json({ sha: tree(next) }, 201);
    }
    if (rest === '/git/commits') { const id = sha(`${++serial}:${body.tree}`); commits.set(id, { tree: body.tree, parents: body.parents }); return json({ sha: id }, 201); }
    if (rest === '/merges') {
      const work = refs.get(body.base), head = refs.get(body.head) ?? body.head;
      if (!work) return refused(404, 'Base does not exist');
      if (ancestors(work).includes(head)) return new Response(null, { status: 204 });
      // The best common ancestor: a shared commit that no other shared commit already contains.
      const shared = ancestors(head).filter((id) => ancestors(work).includes(id));
      const common = shared.find((id) => !shared.some((other) => other !== id && ancestors(other).includes(id)))!;
      const from = filesAt(common), ours = filesAt(work), theirs = filesAt(head), merged = new Map(ours);
      for (const path of new Set([...from.keys(), ...theirs.keys()])) {
        if (from.get(path) === theirs.get(path)) continue;
        if (ours.get(path) !== from.get(path) && ours.get(path) !== theirs.get(path)) return refused(409, 'Merge conflict');
        if (theirs.has(path)) merged.set(path, theirs.get(path)!); else merged.delete(path);
      }
      refs.set(body.base, commit(merged, [work, head]));
      return json({}, 201);
    }
    return refused(404, `Fake GitHub does not answer ${method} ${path}`);
  };

  return {
    fetch: fetch as typeof globalThis.fetch,
    repo, pulls, refs,
    fail(next: Failure | null) { failure = next; },
    /** Runs once, right before the first request that matches: something that happens in the middle of a publication. */
    before(match: RegExp, run: () => void) { before = { match, run }; },
    /** The requests made since the last call. */
    calls() { const made = calls; calls = []; return made; },
    /** A commit made by a person on GitHub. */
    push(branch: string, changes: Record<string, string | null>) {
      const next = new Map(filesAt(branch));
      for (const [path, text] of Object.entries(changes)) if (text === null) next.delete(path); else next.set(path, blob(text));
      refs.set(branch, commit(next, [refs.get(branch)!]));
    },
    text(branch: string, path: string) { const id = filesAt(branch).get(path); return id ? blobs.get(id)! : null; },
    /** Merges or closes a pull request, as the button on GitHub does. */
    finish(number: number, how: 'merge' | 'close') {
      follow();
      const pull = pulls[number - 1]!;
      pull.state = 'closed';
      if (how === 'merge') { pull.merged = true; refs.set('main', commit(filesAt(pull.head.ref), [refs.get('main')!, refs.get(pull.head.ref)!])); }
    },
  };
}
