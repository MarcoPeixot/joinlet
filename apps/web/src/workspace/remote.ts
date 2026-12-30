import { identifyNavigation } from './navigation';
import { authorOf, keepText } from './unsent';
import { setRequestCsrf, setRequestWorkspace } from './requestAuth';
import { systemMessage, uiText, getLocale } from '../i18n';
import { BOARD_PATH, MANIFEST_PATH, StorageConflict, StorageRefused, isTrashPath } from '@strukt/workspace';
import type { StorageAdapter } from '@strukt/workspace';
import { ACCESS_ENDED, accessEnded, checkSession } from './accessEnded';
import { mergeJsonTexts, mergeManifestTexts } from './manifestMerge';
import { showToast } from '../ui/uiStore';

export interface RemoteSession {
  owner?: boolean; apiBase?: string;
  repo: string; csrf: string; mcpUrl: string; mode?: 'lan' | 'cloud';
  /** What the invite allows: `edit` changes everything, `comment` only writes comments, `view` nothing. */
  role?: 'edit' | 'comment' | 'view';
  /** A link that cannot edit the workspace (`view`, `comment`): the adapter sends no write, except comments for `comment`. */
  readOnly?: boolean;
  /** Who owns this guest's comments for the host's write rule (the invite's id): see `checkCommentWrite`. */
  member?: string;
  /** A GitHub repository session's account: only says whose unsent text is whose (`authorOf`). */
  account?: string;
  /** The plan as `/api/remote/plan` would answer it. */
  beta?: { plan?: unknown; accountPlan?: unknown };
}
export type RemoteConnection = { kind: 'ready'; session: RemoteSession } | { kind: 'login'; mcpUrl: string } | { kind: 'ended'; message: string } | { kind: 'denied' } | null;

/** Cloud storage has a display label rather than the workspace's private scope ID. */
export function matchesRemoteSource(session: RemoteSession, label?: string): boolean {
  return session.mode === 'cloud' ? label === 'Joinlet Cloud' : !!label?.includes(session.repo);
}

export async function remoteSession(): Promise<RemoteConnection> {
  setRequestCsrf(undefined);
  setRequestWorkspace(undefined);
  const requested=typeof location==='undefined'?null:new URLSearchParams(location.search).get('workspace');
  // A new account's first workspace is named in this language.
  const response = await fetch('/api/remote/session'+(requested?'?workspace='+encodeURIComponent(requested):''), { headers: { 'x-joinlet-locale': getLocale() } }).catch(() => null);
  if (!response) return null;
  if (response.status === 401) {
    const body = await response.json().catch(() => ({})) as { mcpUrl?: string; code?: string; error?: string };
    if (body.code === 'invite_ended') return { kind: 'ended', message: typeof body.error === 'string' ? body.error : ACCESS_ENDED };
    return typeof body.mcpUrl === 'string' ? { kind: 'login', mcpUrl: body.mcpUrl } : null;
  }
  if (response.status === 403) {
    // A link to a workspace this account is not in: the boot screen offers another account or the way back.
    if (requested) return { kind: 'denied' };
    const body = await response.json();
    throw new Error(systemMessage(body.error ?? 'Workspace unavailable.'));
  }
  if (!response.ok) return null;
  const body = await response.json() as Partial<RemoteSession>;
  if (typeof body.csrf === 'string') setRequestCsrf(body.csrf);
  if(body.mode==='cloud'&&typeof body.repo==='string')setRequestWorkspace(body.repo);
  return typeof body.repo === 'string' && typeof body.csrf === 'string' && typeof body.mcpUrl === 'string' ? { kind: 'ready', session: body as RemoteSession } : null;
}

/** A manifest the host holds that this guest's list has not absorbed yet; `base` is the text this guest last read or wrote. */
export interface ManifestUpdate { base: string | null; theirs: string }

/** The shared session's storage: besides reads and writes it keeps the one manifest every guest writes in step with the host's. */
export interface RemoteAdapter extends StorageAdapter {
  /** Asks the host for `strukt.json`; resolves the update when somebody else changed it since this guest last saw it, else null. */
  pollManifest(): Promise<ManifestUpdate | null>;
  /** Called after a save found the manifest changed by someone else and merged both lists (the host now holds `theirs`, the merge). */
  onManifestMerged(listener: (update: ManifestUpdate) => void): () => void;
}

const MANIFEST_RETRIES = 3;

/** Files that are one item: two tabs creating the same one are two different items, never something to merge. */
const ITEM_FILE = /^(diagrams|docs|sketches)\//;

export function createRemoteAdapter(session: RemoteSession): RemoteAdapter {
  const api = session.apiBase ?? '/api';
  const endpoint = `${api}/remote/workspace?repo=${encodeURIComponent(session.repo)}`;
  const baseline = new Map<string, string | null>();
  let knownFiles: string[] = [];
  let revision = 0;
  let revisionCheckedAt = 0;
  /** The manifest text last seen on the host (read, written or polled): a poll reports only what differs from it. */
  let seenManifest: string | null = null;
  /** Bumped by every manifest write: a poll that overlapped one drops its answer (it may predate the write). */
  let manifestWrites = 0;
  const mergedListeners = new Set<(update: ManifestUpdate) => void>();
  async function request(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
    // A dead connection (after sleep, a changed network) would otherwise hold the save and the re-read for minutes.
    // The deadline is for silence, not for the whole exchange: a slow download renews it, a big upload gets more (10 KB/s).
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const arm = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => abort.abort(new DOMException('No answer from the server.', 'TimeoutError')), ms); };
    arm(init?.method === 'POST' ? 90_000 + String(init.body).length / 10 : url.endsWith('&all=1') ? 90_000 : 30_000);
    let response: Response, data: Record<string, unknown>;
    try {
      response = await fetch(url.startsWith('/api/remote/') ? api + url.slice(4) : url, {signal:abort.signal,...init,headers:{...(session.mode==='cloud'?{'x-joinlet-workspace':session.repo}:{}),...init?.headers}});
      const body = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, out) { arm(30_000); out.enqueue(chunk); } }));
      data = await new Response(body).json() as Record<string, unknown>;
    } finally { clearTimeout(timer!); }
    if (!response.ok) {
      if (response.status === 401 && data.code === 'invite_ended') accessEnded();
      else if (response.status === 401 || response.status === 403) void checkSession(session);
      const message = typeof data.error === 'string' ? systemMessage(data.error) : uiText("Falha ao acessar o GitHub.");
      // A `code` names something that can change (an ended session, a full workspace, a plan limit).
      const refused = [400, 403, 422].includes(response.status) && !data.code;
      throw response.status === 409 ? new StorageConflict(message) : refused ? new StorageRefused(message) : new Error(message);
    }
    return data;
  }
  /** A read-only link sends no write; a `comment` link still writes comments (the host holds it to its own rule). */
  const blocked = (path: string) => session.readOnly === true && !(session.role === 'comment' && path.startsWith('comments/'));
  /** Bytes being sent with `keepalive`: the browser allows 64 KB at a time. */
  let leaving = 0;
  /** Sent with no answer (deadline, dropped connection): the host may hold it, and then it is no one else's change. */
  const unanswered = new Map<string, string | null>();
  const post = async (path: string, body: Record<string, unknown>) => {
    // Not for a creation: nothing may be read before it is sent, and its caller renames instead of repeating.
    const changes = (body.create ? [] : Array.isArray(body.changes) ? body.changes : typeof body.path === 'string' ? [body] : []) as { path: string; text?: string | null; expected?: unknown }[];
    for (const change of changes) {
      if (!unanswered.has(change.path) || change.expected === undefined) continue;
      const stored = (await request(`${endpoint}&path=${encodeURIComponent(change.path)}`)).text as string | null;
      if (stored === unanswered.get(change.path)) change.expected = stored;
      unanswered.delete(change.path);
    }
    const text = JSON.stringify({ repo: session.repo, ...body });
    // A save still on its way when the tab closes or reloads is delivered anyway. A larger one only has the warning.
    const size = new TextEncoder().encode(text).length, keepalive = leaving + size <= 60_000;
    if (keepalive) leaving += size;
    let data: Record<string, unknown>;
    try {
      data = await request(path, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-strukt-csrf': session.csrf },
        body: text, keepalive,
      });
    } catch (error) {
      if (!(error instanceof StorageConflict)) for (const change of changes) unanswered.set(change.path, change.text ?? null);
      throw error;
    } finally { if (keepalive) leaving -= size; }
    if (typeof data.revision === 'number') {
      revision = data.revision;
      revisionCheckedAt = Date.now();
    }
    return data;
  };
  /**
   * The manifest lists everyone's items, so a stale `expected` is not a failure: read what the host has now, keep both
   * guests' changes (`mergeManifestTexts`, three ways against the text this guest last saw) and write the merge over it.
   * The baseline is always the host's text, so the next attempt (or "Tentar de novo") starts from the truth.
   */
  const writeManifest = async (text: string): Promise<void> => {
    manifestWrites++;
    let mine = text;
    let merged: { base: string | null } | null = null;
    for (let attempt = 0; ; attempt++) {
      try {
        await post('/api/remote/workspace', { path: MANIFEST_PATH, text: mine, expected: baseline.get(MANIFEST_PATH) ?? null });
        baseline.set(MANIFEST_PATH, mine);
        seenManifest = mine;
        if (!knownFiles.includes(MANIFEST_PATH)) knownFiles.push(MANIFEST_PATH);
        break;
      } catch (error) {
        if (!(error instanceof StorageConflict) || attempt >= MANIFEST_RETRIES) throw error;
        const base: string | null = baseline.get(MANIFEST_PATH) ?? null;
        const theirs = (await request(`${endpoint}&path=${encodeURIComponent(MANIFEST_PATH)}`)).text as string | null;
        baseline.set(MANIFEST_PATH, theirs);
        merged ??= { base };
        if (theirs !== null) mine = mergeManifestTexts(base, mine, theirs);
      }
    }
    manifestWrites++;
    if (merged) for (const listener of [...mergedListeners]) listener({ base: merged.base, theirs: mine });
  };
  /** Files whose stored text is a merge this tab's data does not have: what the tab has, and what is stored. */
  const diverged = new Map<string, { app: string; server: string }>();
  const warned = new Set<string>();
  /**
   * A new item, its file and the list in one request. Apart from `batch`: a taken file refuses all of it (the caller
   * picks another name), and nothing is remembered when there is no answer, as the caller renames and saves again.
   */
  const claim = async (changes: { path: string; text: string | null; expected: string | null }[], path: string) => {
    const sent = changes.map((change) => ({ ...change, expected: change.path === MANIFEST_PATH ? baseline.get(MANIFEST_PATH) ?? null : null }));
    const manifest = sent.find((change) => change.path === MANIFEST_PATH)!;
    const stored = async (file: string) => (await request(`${endpoint}&path=${encodeURIComponent(file)}`)).text as string | null;
    let merged: { base: string | null } | undefined;
    // The host adds the item to its list as it is now, and applies one id once: a lost answer is simply asked again.
    const create = { path, id: crypto.randomUUID() };
    let lost = 0;
    manifestWrites++;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const answer = await post('/api/remote/workspace', { changes: sent, merges: true, create });
          if (typeof answer.manifest === 'string' && answer.manifest !== manifest.text) {
            merged ??= { base: manifest.expected };
            manifest.text = answer.manifest;
          }
          break;
        } catch (error) {
          if (!(error instanceof StorageConflict)) {
            if (lost++ < 2) { attempt--; continue; }
            throw error;
          }
          if (attempt >= MANIFEST_RETRIES) throw error;
          const theirs = await stored(MANIFEST_PATH);
          if (theirs === manifest.expected || await stored(path) !== null) throw error;
          merged ??= { base: manifest.expected };
          if (theirs !== null) manifest.text = mergeManifestTexts(manifest.expected, manifest.text!, theirs);
          manifest.expected = theirs;
        }
      }
    } finally { manifestWrites++; }
    for (const change of sent) {
      baseline.set(change.path, change.text);
      if (!knownFiles.includes(change.path)) knownFiles.push(change.path);
    }
    seenManifest = manifest.text;
    if (merged) for (const listener of [...mergedListeners]) listener({ base: merged.base, theirs: manifest.text! });
  };
  /** The old text of a replaced file goes as its hash: with both texts, a workspace within the limit passes the request's. */
  const hashExpected = async <T extends {expected:string|null}>({ expected, ...change }: T) => {
    if (expected === null) return { ...change, expected };
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(expected));
    return { ...change, expectedHash: Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('') };
  };
  /** Every read, alone or from a snapshot, is what the next write of that file is checked against. */
  const remember = (path: string, text: string | null) => {
    baseline.set(path, text);
    diverged.delete(path);
    if (path === MANIFEST_PATH) seenManifest = text;
    return text;
  };
  const read = async (path: string) => remember(path, (await request(`${endpoint}&path=${encodeURIComponent(path)}`)).text as string | null);
  /**
   * On the local network every guest also writes the Overview. The same rule as the cloud batch: what someone else
   * added is kept, merged from the text this guest last had.
   */
  const writeBoard = async (text: string): Promise<void> => {
    for (let attempt = 0; ; attempt++) {
      const server = baseline.get(BOARD_PATH) ?? null;
      const mine = diverged.get(BOARD_PATH)?.app ?? server;
      const sent = server === mine || server === null ? text : mergeJsonTexts(mine, text, server);
      if (sent === null) throw new StorageConflict(uiText("Outra pessoa mudou o mesmo trecho em {0}. A versão dela ficou salva: copie a sua e recarregue a página.", [BOARD_PATH]));
      try {
        await post('/api/remote/workspace', { path: BOARD_PATH, text: sent, expected: server });
        baseline.set(BOARD_PATH, sent);
        if (sent === text) diverged.delete(BOARD_PATH);
        else diverged.set(BOARD_PATH, { app: text, server: sent });
        if (!knownFiles.includes(BOARD_PATH)) knownFiles.push(BOARD_PATH);
        return;
      } catch (error) {
        if (!(error instanceof StorageConflict) || attempt >= MANIFEST_RETRIES) throw error;
        const theirs = (await request(`${endpoint}&path=${encodeURIComponent(BOARD_PATH)}`)).text as string | null;
        if (!diverged.has(BOARD_PATH) && server !== null) diverged.set(BOARD_PATH, { app: server, server });
        baseline.set(BOARD_PATH, theirs);
      }
    }
  };
  return identifyNavigation({
    kind: 'folder',
    label: session.mode === 'cloud' ? 'Joinlet Cloud' : session.mode === 'lan' ? uiText("Rede local: {0}", [session.repo]) : `GitHub: ${session.repo}`,
    read,
    checkpoint() {
      const kept = new Map(baseline), merged = new Map(diverged), manifest = seenManifest;
      return () => {
        baseline.clear();
        for (const [path, text] of kept) baseline.set(path, text);
        for (const [path, value] of merged) diverged.set(path, value);
        seenManifest = manifest;
      };
    },
    keepRefused(path, text) {
      keepText({ repo: session.repo, item: `file:${path}`, text, member: authorOf(session) });
    },
    async snapshot() {
      const data = await request(`${endpoint}&all=1`);
      if (!Array.isArray(data.files)) return read;
      knownFiles = data.files as string[];
      const listed = new Set(knownFiles);
      const contents = (data.contents ?? {}) as Record<string, string>;
      // Listed but not sent (history, comments, a host without this answer): ask for it. Not listed: it is not there.
      return async (path: string) => Object.hasOwn(contents, path) ? remember(path, contents[path]!) : listed.has(path) ? read(path) : remember(path, null);
    },
    async write(path, text) {
      if (session.mode === 'cloud' && path.startsWith('context/')) return;
      if (blocked(path)) return;
      if (path === MANIFEST_PATH) return writeManifest(text);
      if (path === BOARD_PATH && session.mode === 'lan') return writeBoard(text);
      await post('/api/remote/workspace', { path, text, ...(!path.startsWith('context/') ? { expected: baseline.get(path) ?? null } : {}) });
      baseline.set(path, text);
      if (!knownFiles.includes(path)) knownFiles.push(path);
    },
    ...(session.mode === 'cloud' && !session.readOnly ? { async batch(changes: {path:string;text:string|null;expected:string|null}[], options?: {claim?:string;exact?:boolean}) {
      const writable = changes.filter(change => !(session.mode === 'cloud' && change.path.startsWith('context/')) && !blocked(change.path));
      if (!writable.length) return;
      if (options?.claim) return claim(writable, options.claim);
      const manifest = writable.find(change => change.path === MANIFEST_PATH);
      let mergedBase: string | null | undefined;
      /** Both sides changed the same thing: that file is left as stored and the rest of the batch goes on. */
      const conflicted: string[] = [];
      // `baseline` holding `null` means "known to be gone": only a path never seen falls back to the saver's text.
      let sent = writable.flatMap(change => {
        const expected = baseline.has(change.path) ? baseline.get(change.path)! : change.expected;
        const own = diverged.get(change.path);
        if (!own || change.text === null || own.server !== expected) return [{ ...change, expected }];
        const text = mergeJsonTexts(own.app, change.text, own.server);
        if (text === null) { conflicted.push(change.path); return []; }
        return [{ ...change, text, expected }];
      });
      if(manifest)manifestWrites++;
      try {
        for(let attempt=0;sent.length;attempt++) {
          try {
            await post('/api/remote/workspace', {changes:options?.exact?await Promise.all(sent.map(hashExpected)):sent, merges:true});
            break;
          } catch(error) {
            if(!(error instanceof StorageConflict)||options?.exact||attempt>=MANIFEST_RETRIES)throw error;
            // Someone else wrote: merge what they did into what we send.
            let moved=false;
            const next: typeof sent=[];
            for(const change of sent) {
              const theirs=(await request(`${endpoint}&path=${encodeURIComponent(change.path)}`)).text as string|null;
              if(theirs===change.expected){next.push(change);continue;}
              moved=true;
              let text=change.text;
              if(change.path===MANIFEST_PATH) {
                mergedBase??=change.expected;
                if(theirs!==null)text=mergeManifestTexts(change.expected,text!,theirs);
              } else if(theirs!==null) {
                const merged=text===null||(change.expected===null&&ITEM_FILE.test(change.path))?null:mergeJsonTexts(change.expected,text,theirs);
                if(merged===null){conflicted.push(change.path);continue;}
                text=merged;
              }
              next.push({...change,text,expected:theirs});
            }
            if(!moved)throw error;
            sent=next;
          }
        }
        for(const change of sent) {
          const mine=writable.find(item=>item.path===change.path)!.text;
          baseline.set(change.path,change.text);
          // The manifest merge is handed to the app (`onManifestMerged`); for the other files this tab keeps its own
          // copy, so the next save merges from it instead of conflicting, or of writing it over what was merged.
          if(change.path!==MANIFEST_PATH&&mine!==null&&change.text!==null&&mine!==change.text)diverged.set(change.path,{app:mine,server:change.text});
          else diverged.delete(change.path);
          if(change.text===null)knownFiles=knownFiles.filter(path=>path!==change.path);
          else if(!knownFiles.includes(change.path))knownFiles.push(change.path);
          if(change.path===MANIFEST_PATH){manifest!.text=change.text;seenManifest=change.text;}
        }
      } finally {if(manifest)manifestWrites++;}
      if(mergedBase!==undefined && manifest?.text)for(const listener of [...mergedListeners])listener({base:mergedBase,theirs:manifest.text});
      if(conflicted.length) {
        const message=uiText("Outra pessoa mudou o mesmo trecho em {0}. A versão dela ficou salva: copie a sua e recarregue a página.",[conflicted.join(', ')]);
        if(conflicted.some(path=>!warned.has(path)))showToast(message);
        for(const path of conflicted)warned.add(path);
        throw new StorageConflict(message);
      }
    } } : {}),
    async remove(path) {
      if (blocked(path)) return;
      await post('/api/remote/workspace', { path, remove: true, ...(!path.startsWith('context/') ? { expected: baseline.get(path) ?? null } : {}) });
      baseline.set(path, null);
      knownFiles = knownFiles.filter((file) => file !== path);
    },
    ...(session.mode ? {} : {
      async writeBatch(entries: readonly { path: string; text: string | null }[]) {
        const active = entries.filter(({ path }) => !blocked(path));
        if (!active.length) return;
        const toWrite = ({ path, text }: { path: string; text: string | null }) => ({
          path, ...(text === null ? { remove: true } : { text }), ...(!path.startsWith('context/') ? { expected: baseline.get(path) ?? null } : {}),
        });
        const record = (items: typeof active) => {
          for (const { path, text } of items) {
            baseline.set(path, text);
            if (path === MANIFEST_PATH) seenManifest = text;
            if (text === null) knownFiles = knownFiles.filter((file) => file !== path);
            else if (!knownFiles.includes(path)) knownFiles.push(path);
          }
        };
        const manifestEntry = active.find(({ path, text }) => path === MANIFEST_PATH && text !== null);
        if (manifestEntry) manifestWrites++;
        try {
          await post('/api/remote/workspace', { writes: active.map(toWrite) });
          record(active);
          if (manifestEntry) manifestWrites++;
        } catch (error) {
          if (manifestEntry) manifestWrites++;
          if (!(error instanceof StorageConflict) || !manifestEntry) throw error;
          const others = active.filter(({ path }) => path !== MANIFEST_PATH);
          if (others.length) { await post('/api/remote/workspace', { writes: others.map(toWrite) }); record(others); }
          await writeManifest(manifestEntry.text!);
        }
      },
    }),
    async list() {
      knownFiles = (await request(endpoint)).files as string[];
      return knownFiles;
    },
    async trashFiles() {
      return ((await request(`${endpoint}&trash=1`)).files as string[]).filter(isTrashPath);
    },
    async pollManifest() {
      const mark = manifestWrites;
      const theirs = (await request(`${endpoint}&path=${encodeURIComponent(MANIFEST_PATH)}`)).text as string | null;
      if (theirs === null || mark !== manifestWrites || theirs === seenManifest) return null;
      seenManifest = theirs;
      const base = baseline.get(MANIFEST_PATH) ?? null;
      return theirs === base ? null : { base, theirs };
    },
    onManifestMerged(listener) {
      mergedListeners.add(listener);
      return () => void mergedListeners.delete(listener);
    },
    async stamps() {
      if (!knownFiles.length) knownFiles = (await request(endpoint)).files as string[];
      if (Date.now() - revisionCheckedAt > 15_000) {
        revision = (await request(`/api/remote/revision?repo=${encodeURIComponent(session.repo)}`)).revision as number;
        revisionCheckedAt = Date.now();
      }
      return Object.fromEntries(knownFiles.map((file) => [file, revision]));
    },
  }, `remote:${session.mode ?? "github"}:${api}:${session.repo}`);
}

export async function initializeRemote(session: RemoteSession): Promise<string[]> {
  const response = await fetch('/api/remote/init', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-strukt-csrf': session.csrf },
    body: JSON.stringify({ repo: session.repo }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error ?? uiText("Não foi possível iniciar o workspace no GitHub."));
  }
  const body = await response.json() as { setup?: { conflicts?: string[] } };
  return body.setup?.conflicts ?? [];
}
