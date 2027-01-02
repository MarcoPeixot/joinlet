import { identifyNavigation } from './navigation';
import { authorOf, keepText } from './unsent';
import { setRequestCsrf, setRequestWorkspace } from './requestAuth';
import { fromServer, uiText, getLocale } from '../i18n';
import { BOARD_PATH, MANIFEST_PATH, StorageConflict, StorageRefused, isTrashPath } from '@strukt/workspace';
import type { StorageAdapter } from '@strukt/workspace';
import { ACCESS_ENDED, accessEnded, checkSession } from './accessEnded';
import { mergeBoardTexts, mergeJsonTexts, mergeManifestTexts, mergeSketchTexts, type NoteCopy } from './manifestMerge';
import { showToast } from '../ui/uiStore';
import { Reference } from './reference';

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
  // With a deadline: on a network that stopped, the opening screen would stay for as long as the browser waits.
  const response = await fetch('/api/remote/session'+(requested?'?workspace='+encodeURIComponent(requested):''), { headers: { 'x-joinlet-locale': getLocale() }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
  if (!response) return null;
  if (response.status === 401) {
    const body = await response.json().catch(() => ({})) as { mcpUrl?: string; code?: string; error?: string };
    if (body.code === 'invite_ended') return { kind: 'ended', message: typeof body.error === 'string' ? await fromServer(body.error) : ACCESS_ENDED };
    return typeof body.mcpUrl === 'string' ? { kind: 'login', mcpUrl: body.mcpUrl } : null;
  }
  if (response.status === 403) {
    // A link to a workspace this account is not in: the boot screen offers another account or the way back.
    if (requested) return { kind: 'denied' };
    const body = await response.json();
    throw new Error(await fromServer(body.error ?? 'Workspace unavailable.'));
  }
  if (!response.ok) return null;
  const body = await response.json() as Partial<RemoteSession>;
  if (typeof body.csrf === 'string') setRequestCsrf(body.csrf);
  if(body.mode==='cloud'&&typeof body.repo==='string')setRequestWorkspace(body.repo);
  return typeof body.repo === 'string' && typeof body.csrf === 'string' && typeof body.mcpUrl === 'string' ? { kind: 'ready', session: body as RemoteSession } : null;
}

/** A manifest the host holds that this guest's list has not absorbed yet; `base` is the text this guest last read or wrote. */
export interface ManifestUpdate {
  base: string | null;
  theirs: string;
  /** Called once the app holds the new list. Until then the base stays put, so a failed update is offered again. */
  accept?(): void;
}

/** The shared session's storage: besides reads and writes it keeps the one manifest every guest writes in step with the host's. */
export interface RemoteAdapter extends StorageAdapter {
  /** Asks the host for `strukt.json`; resolves the update when somebody else changed it since this guest last saw it, else null. */
  pollManifest(): Promise<ManifestUpdate | null>;
  /** Called after a save found the manifest changed by someone else and merged both lists (the host now holds `theirs`, the merge). */
  onManifestMerged(listener: (update: ManifestUpdate) => void): () => void;
  /**
   * These files are about to be removed as one item, holding these texts: their removal is only ever compared with
   * them (a later read does not re-arm it). If one changed, none is removed and `onRemovalRefused` says so.
   */
  pinRemovals(files: Readonly<Record<string, string>>): void;
  onRemovalRefused(listener: (paths: string[]) => void): () => void;
  /** A save found notes also rewritten by someone else: `sent` is this tab's board, `stored` what the host holds now. */
  onNotesCopied(listener: (update: { sent: string; stored: string; copies: NoteCopy[] }) => void): () => void;
}

const MANIFEST_RETRIES = 3;

/** Files that are one item: two tabs creating the same one are two different items, never something to merge. */
const ITEM_FILE = /^(diagrams|docs|sketches)\//;
const SKETCH_FILE = /^sketches\/.*\.excalidraw$/;

export function createRemoteAdapter(session: RemoteSession): RemoteAdapter {
  const api = session.apiBase ?? '/api';
  const endpoint = `${api}/remote/workspace?repo=${encodeURIComponent(session.repo)}`;
  const baseline = new Reference();
  let knownFiles: string[] = [];
  let revision = 0;
  let revisionCheckedAt = 0;
  /** The manifest text last seen on the host (read, written or polled): a poll reports only what differs from it. */
  let seenManifest: string | null = null;
  /** Bumped by every manifest write: a poll that overlapped one drops its answer (it may predate the write). */
  let manifestWrites = 0;
  const mergedListeners = new Set<(update: ManifestUpdate) => void>();
  const pinned = new Map<string, { text: string; group: readonly string[] }>();
  const refusedListeners = new Set<(paths: string[]) => void>();
  const copiedListeners = new Set<(update: { sent: string; stored: string; copies: NoteCopy[] }) => void>();
  /** Batches that got no answer: the host may have applied one. `own` is what this tab had, `sent` what went. */
  let unconfirmed: { path: string; own: string | null; sent: string | null; before: string | null }[][] = [];
  async function request(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
    // A dead connection (after sleep, a changed network) would otherwise hold the save and the re-read for minutes.
    // The deadline is for silence, not for the whole exchange: a slow download renews it, a big upload gets more (10 KB/s).
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const arm = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => abort.abort(new DOMException(uiText("O servidor demorou a responder. Nada foi perdido: o Joinlet tenta de novo."), 'TimeoutError')), ms); };
    arm(init?.method === 'POST' ? 90_000 + String(init.body).length / 10 : url.endsWith('&all=1') ? 90_000 : 30_000);
    const offline = () => { throw new Error(uiText("Sem conexão com o servidor. Tente de novo quando a internet voltar.")); };
    let response: Response, data: Record<string, unknown>;
    try {
      response = await fetch(url.startsWith('/api/remote/') ? api + url.slice(4) : url, {signal:abort.signal,...init,headers:{...(session.mode==='cloud'?{'x-joinlet-workspace':session.repo}:{}),...init?.headers}});
      const body = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, out) { arm(30_000); out.enqueue(chunk); } }));
      data = await new Response(body).json() as Record<string, unknown>;
    } catch (error) { if (abort.signal.aborted || (error as Error | null)?.name === 'TimeoutError') throw error; return offline(); } // a deadline keeps its own reason
    finally { clearTimeout(timer!); }
    if (!response.ok) {
      if (response.status === 401 && data.code === 'invite_ended') accessEnded();
      else if (response.status === 401 || response.status === 403) void checkSession(session);
      const message = typeof data.error === 'string' ? await fromServer(data.error) : uiText("Falha ao acessar o GitHub.");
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
    // A batch goes first and is checked only if refused (below): a save made as the page closes cannot wait for a read.
    for (const change of body.changes ? [] : changes) {
      if (!unanswered.has(change.path) || change.expected === undefined) continue;
      const stored = (await request(`${endpoint}&path=${encodeURIComponent(change.path)}`)).text as string | null;
      // The baseline too: if this write also fails, the next one must still expect what is stored.
      if (stored === unanswered.get(change.path)) { change.expected = stored; baseline.set(change.path, stored); }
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
    if (!merged) return;
    // The app does not hold the merge yet: its own text stays the base until it does.
    baseline.set(MANIFEST_PATH, text);
    seenManifest = text;
    const update = listUpdate(merged.base, mine);
    for (const listener of [...mergedListeners]) listener(update);
  };
  /** Files whose stored text is a merge this tab's data does not have: what the tab has, and what is stored. */
  const diverged = new Map<string, { app: string; server: string }>();
  const warned = new Set<string>();
  /**
   * An update of the list for the app. Once the app holds it, it is the base, additions too (else what another person
   * deletes later reads as added here and comes back); not if a save moved the base while the app was applying.
   */
  const listUpdate = (base: string | null, theirs: string): ManifestUpdate => {
    const at = baseline.get(MANIFEST_PATH) ?? null;
    return { base, theirs, accept: () => {
      if ((baseline.get(MANIFEST_PATH) ?? null) !== at) return;
      seenManifest = theirs;
      baseline.set(MANIFEST_PATH, theirs);
    } };
  };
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
    if (merged) {
      // As in `batch`: the text this tab sent stays the base until the app holds the merge.
      const mine = changes.find((change) => change.path === MANIFEST_PATH)!.text;
      baseline.set(MANIFEST_PATH, mine);
      seenManifest = mine;
      const update = listUpdate(merged.base, manifest.text!);
      for (const listener of [...mergedListeners]) listener(update);
    }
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
  const fetched = async (path: string) => (await request(`${endpoint}&path=${encodeURIComponent(path)}`)).text as string | null;
  const read = async (path: string) => remember(path, await fetched(path));
  /** The whole workspace in one request, as a reader of that answer; `take` sees each text as it is handed out. */
  const fetchAll = async (single: (path: string) => Promise<string | null>, take: (path: string, text: string | null) => string | null) => {
    const data = await request(`${endpoint}&all=1`);
    if (!Array.isArray(data.files)) return single;
    knownFiles = data.files as string[];
    const listed = new Set(knownFiles);
    const contents = (data.contents ?? {}) as Record<string, string>;
    // Listed but not sent (history, comments, a host without this answer): ask for it. Not listed: it is not there.
    // The trash is never listed, so it is always asked for.
    return async (path: string) => Object.hasOwn(contents, path) ? take(path, contents[path]!) : listed.has(path) || isTrashPath(path) ? single(path) : take(path, null);
  };
  /**
   * On the local network every guest also writes the Overview and the sketches. The same rule as the cloud batch: what someone else
   * added is kept, merged from the text this guest last had.
   */
  const writeShared = async (path: string, text: string): Promise<void> => {
    for (let attempt = 0; ; attempt++) {
      const server = baseline.get(path) ?? null;
      const mine = diverged.get(path)?.app ?? server;
      const sent = server === mine || server === null ? text : (path === BOARD_PATH ? mergeJsonTexts : mergeSketchTexts)(mine, text, server);
      if (sent === null) throw new StorageConflict(uiText("Outra pessoa mudou o mesmo trecho em {0}. A versão dela ficou salva: copie a sua e recarregue a página.", [path]));
      try {
        await post('/api/remote/workspace', { path, text: sent, expected: server });
        baseline.set(path, sent);
        if (sent === text) diverged.delete(path);
        else diverged.set(path, { app: text, server: sent });
        if (!knownFiles.includes(path)) knownFiles.push(path);
        return;
      } catch (error) {
        if (!(error instanceof StorageConflict) || attempt >= MANIFEST_RETRIES) throw error;
        const theirs = (await request(`${endpoint}&path=${encodeURIComponent(path)}`)).text as string | null;
        // A sketch this tab never had, or that was deleted meanwhile, is not the same one to merge into.
        if (path !== BOARD_PATH && (server === null || theirs === null)) throw error;
        if (!diverged.has(path) && server !== null) diverged.set(path, { app: server, server });
        baseline.set(path, theirs);
      }
    }
  };
  /** GitHub mode's grouped writes that got no answer, every text tried. */
  const lostWrites = new Map<string, Set<string | null>>();
  return identifyNavigation({
    kind: 'folder',
    label: session.mode === 'cloud' ? 'Joinlet Cloud' : session.mode === 'lan' ? uiText("Rede local: {0}", [session.repo]) : `GitHub: ${session.repo}`,
    read,
    keepRefused(path, text) {
      keepText({ repo: session.repo, item: `file:${path}`, text, member: authorOf(session) });
    },
    snapshot: () => fetchAll(read, remember),
    reread: () => baseline.draft(() => fetchAll(fetched, (_, text) => text), remember),
    async write(path, text) {
      if (session.mode === 'cloud' && path.startsWith('context/')) return;
      if (blocked(path)) return;
      if (path === MANIFEST_PATH) return writeManifest(text);
      if (session.mode === 'lan' && (path === BOARD_PATH || SKETCH_FILE.test(path))) return writeShared(path, text);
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
      const copies: NoteCopy[] = [];
      const merge = (path: string, base: string | null, mine: string, theirs: string) => {
        if (path !== BOARD_PATH) return (SKETCH_FILE.test(path) ? mergeSketchTexts : mergeJsonTexts)(base, mine, theirs);
        const merged = mergeBoardTexts(base, mine, theirs);
        if (merged) copies.push(...merged.copies);
        return merged?.text ?? null;
      };
      // `baseline` holding `null` means "known to be gone": only a path never seen falls back to the saver's text.
      const prepare = () => writable.flatMap(change => {
        const pin = change.text === null ? pinned.get(change.path) : undefined;
        const expected = pin ? pin.text : baseline.has(change.path) ? baseline.get(change.path)! : change.expected;
        const own = diverged.get(change.path);
        if (!own || change.text === null || own.server !== expected) return [{ ...change, expected }];
        const text = merge(change.path, own.app, change.text, own.server);
        if (text === null) { conflicted.push(change.path); return []; }
        return [{ ...change, text, expected }];
      });
      let sent = prepare();
      /** Whether a batch that got no answer was applied; if so this tab's copies of it become the base. */
      const rebase = async () => {
        for (const batch of unconfirmed) for (const { path, sent: text, before } of batch) {
          // A batch is applied whole or not at all, so one file holding what was sent means all of them were.
          if (text === before || (await request(`${endpoint}&path=${encodeURIComponent(path)}`)).text !== text) continue;
          // What this tab had becomes the base: what others did since still merges in, and nothing reads as removed by them.
          for (const item of batch) { baseline.set(item.path, item.own); pinned.delete(item.path); }
          return true;
        }
        return false;
      };
      if(manifest)manifestWrites++;
      try {
        for(let attempt=0;sent.length;attempt++) {
          try {
            // Sent first and checked only if refused: a save made as the page closes cannot wait for a read.
            await post('/api/remote/workspace', {changes:options?.exact?await Promise.all(sent.map(hashExpected)):sent, merges:true});
            unconfirmed = [];
            break;
          } catch(error) {
            if(!(error instanceof StorageConflict))unconfirmed.push(sent.map(change=>({path:change.path,own:writable.find(item=>item.path===change.path)!.text,sent:change.text,before:change.expected})));
            else if(unconfirmed.length) {
              const applied = await rebase();
              unconfirmed = [];
              if (applied) { conflicted.length = 0; copies.length = 0; sent = prepare(); attempt--; continue; }
            }
            if(!(error instanceof StorageConflict)||options?.exact||attempt>=MANIFEST_RETRIES)throw error;
            // Someone else wrote: merge what they did into what we send.
            let moved=false;
            const next: typeof sent=[];
            const refused=new Set<string>();
            for(const change of sent) {
              const theirs=(await request(`${endpoint}&path=${encodeURIComponent(change.path)}`)).text as string|null;
              if(theirs===change.expected){next.push(change);continue;}
              // Restored or thrown away by someone else: nothing of this batch is merged over that.
              if(isTrashPath(change.path))throw error;
              moved=true;
              let text=change.text;
              const pin=text===null&&theirs!==null?pinned.get(change.path):undefined;
              if(pin){remember(change.path,theirs);for(const path of pin.group)refused.add(path);continue;}
              if(change.path===MANIFEST_PATH) {
                mergedBase??=change.expected;
                if(theirs!==null)text=mergeManifestTexts(change.expected,text!,theirs);
              } else if(theirs!==null) {
                const merged=text===null||(change.expected===null&&ITEM_FILE.test(change.path))?null:merge(change.path,change.expected,text,theirs);
                if(merged===null){conflicted.push(change.path);continue;}
                text=merged;
              }
              next.push({...change,text,expected:theirs});
            }
            if(!moved)throw error;
            sent=next.filter(change=>change.text!==null||!refused.has(change.path));
            if(refused.size) {
              for(const path of refused)pinned.delete(path);
              for(const listener of [...refusedListeners])listener([...refused]);
            }
          }
        }
        for(const change of sent) {
          const mine=writable.find(item=>item.path===change.path)!.text;
          baseline.set(change.path,change.text);
          pinned.delete(change.path);
          // The manifest merge is handed to the app (`onManifestMerged`); for the other files this tab keeps its own
          // copy, so the next save merges from it instead of conflicting, or of writing it over what was merged.
          const told=change.path===BOARD_PATH&&copies.length>0&&copiedListeners.size>0;
          if(told)for(const listener of [...copiedListeners])listener({sent:mine!,stored:change.text!,copies});
          if(!told&&change.path!==MANIFEST_PATH&&mine!==null&&change.text!==null&&mine!==change.text)diverged.set(change.path,{app:mine,server:change.text});
          else diverged.delete(change.path);
          if(change.text===null)knownFiles=knownFiles.filter(path=>path!==change.path);
          else if(!knownFiles.includes(change.path))knownFiles.push(change.path);
          if(change.path===MANIFEST_PATH){
            // After a merge the app does not hold it yet: its own text stays the base until it does.
            if(mergedBase!==undefined)baseline.set(change.path,mine);
            seenManifest=mergedBase===undefined?change.text:mine;
            manifest!.text=change.text;
          }
        }
      } finally {if(manifest)manifestWrites++;}
      if(mergedBase!==undefined && manifest?.text) {
        const update=listUpdate(mergedBase,manifest.text);
        for(const listener of [...mergedListeners])listener(update);
      }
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
        /** Sent first and checked only if refused: a save made as the page closes cannot wait for a read. */
        const send = async (items: typeof active): Promise<void> => {
          try {
            await post('/api/remote/workspace', { writes: items.map(toWrite) });
          } catch (error) {
            if (!(error instanceof StorageConflict)) {
              for (const { path, text } of items) lostWrites.set(path, (lostWrites.get(path) ?? new Set()).add(text));
              throw error;
            }
            let ours = false;
            for (const { path } of items) {
              const texts = lostWrites.get(path);
              if (!texts) continue;
              const stored = (await request(`${endpoint}&path=${encodeURIComponent(path)}`)).text as string | null;
              // Any of them may be the one that was saved: a later one can have failed outright.
              if (texts.has(stored)) { baseline.set(path, stored); ours = true; }
              lostWrites.delete(path);
            }
            if (!ours) throw error;
            return send(items);
          }
          for (const { path } of items) lostWrites.delete(path);
        };
        const manifestEntry = active.find(({ path, text }) => path === MANIFEST_PATH && text !== null);
        if (manifestEntry) manifestWrites++;
        try {
          await send(active);
          record(active);
          if (manifestEntry) manifestWrites++;
        } catch (error) {
          if (manifestEntry) manifestWrites++;
          if (!(error instanceof StorageConflict) || !manifestEntry) throw error;
          const others = active.filter(({ path }) => path !== MANIFEST_PATH);
          if (others.length) { await send(others); record(others); }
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
      const base = baseline.get(MANIFEST_PATH) ?? null;
      if (theirs === base) { seenManifest = theirs; return null; }
      return listUpdate(base, theirs);
    },
    onManifestMerged(listener) {
      mergedListeners.add(listener);
      return () => void mergedListeners.delete(listener);
    },
    pinRemovals(files) {
      const group = Object.keys(files);
      for (const path of group) pinned.set(path, { text: files[path]!, group });
    },
    onRemovalRefused(listener) {
      refusedListeners.add(listener);
      return () => void refusedListeners.delete(listener);
    },
    onNotesCopied(listener) {
      copiedListeners.add(listener);
      return () => void copiedListeners.delete(listener);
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
    throw new Error(body.error ? await fromServer(body.error) : uiText("Não foi possível iniciar o workspace no GitHub."));
  }
  const body = await response.json() as { setup?: { conflicts?: string[] } };
  return body.setup?.conflicts ?? [];
}
