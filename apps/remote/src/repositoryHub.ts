import { withAccessPlan, setRequestPlans } from '@strukt/workspace/access-context';
import { isSyncedPath } from '../../server/src/collaborationHttp';
import { isTrashPath } from '@strukt/workspace';
import { createStruktServer } from '@strukt/mcp';
import type { McpWorkspace } from '@strukt/mcp';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { applyRepositoryProposal, discardRepositoryProposal } from '../../server/src/repositoryReview';
import express from 'express';
import { createHmac, timingSafeEqual, createHash, randomBytes } from 'node:crypto';
import { createMemoryAdapter, itemPaths, loadWorkspace, MANIFEST_PATH, printManifest, StorageConflict, validEvidencePath, workspaceFiles } from '@strukt/workspace';
import type { Manifest } from '@strukt/workspace';
import { RepositoryEngine,readRepositoryConfig } from '@strukt/workspace/repository';
import { digest } from '@strukt/workspace/repository-reader';
import { writeBatch } from '@strukt/workspace/repository-transaction';
import type { FileMutation } from '@strukt/workspace/repository-transaction';
import { mergeFile } from '@strukt/workspace/repository-merge';
import { repositoryQueue } from './repositoryQueue';
import type { RepositoryConnection } from './repositoryQueue';
import { privateValues } from './secrets';
import { authToken, tokenHash } from './accounts';
import type { RemoteAuth, RemoteAuthOptions } from './auth';
import type { HostedBackend } from './hosted';
import { heldCookie } from './cookies';
import { hostedRepositoryAnalyzer } from './hostedAi';
import { githubApi, GithubHttpError, githubProblem, openGithubWorkspace, problemError } from './githubWorkspace';
import type { GithubProblem } from './githubWorkspace';
import { githubSnapshot } from './repositorySnapshot';
import type { RepositoryStatus } from '@strukt/workspace/repository-contracts';
import { repositoryLocale } from '@strukt/workspace/repository-contracts';
import {repositorySourceContext,repositoryPolicy,scopedRepositoryReader} from '@strukt/workspace/repository-source-access';
import { noteError } from './requestLog';

const emptyStatus = (id: string): RepositoryStatus => ({ id, phase: 'queued', completed: 0, total: 0, analyzedRevision: null, persistedRevision: null, coverage: 'none', pending: [], proposals: [], metrics: { files: 0, reads: 0, aiCalls: 0, written: 0 } });
const repositoryErrors = {
  github_not_configured: { status: 503, error: 'GitHub repository connections are not configured on this Joinlet server.' },
  github_authorization_required: { status: 409, error: 'Authorize GitHub to connect a repository.' },
  github_authorization_expired: { status: 409, error: 'GitHub authorization expired. Authorize GitHub again.' },
} as const;
const repositoryError = (code: keyof typeof repositoryErrors) => Object.assign(Error(repositoryErrors[code].error), { code, status: repositoryErrors[code].status });
const publicConnection = (c: RepositoryConnection) => { const data = c.kind === 'github' ? JSON.parse(c.data) : undefined; return { ...JSON.parse(c.status), ...(c.kind==='local' && Date.now()-c.updated>15_000?{phase:'disconnected'}:{}), id: c.id, kind: c.kind, updated: c.updated, repo: data?.repo, branch: data?.branch, pullRequest: data && pullOf(data) || undefined }; };

interface PullLink { url: string; state: 'open' | 'merged' | 'closed'; branch: string }
/** Older rows only kept the PR's address. */
const pullOf = (data: { pr?: PullLink; pullRequest?: string | null; workBranch: string }): PullLink | null =>
  data.pr ?? (data.pullRequest ? { url: data.pullRequest, state: 'open', branch: data.workBranch } : null);
/** A stopped publication is checked again by itself: after 1, 2, 4… minutes, up to every 4 hours. */
const retryDelay = (failures: number) => Math.min(60_000 * 2 ** (failures - 1), 4 * 3_600_000);
/** Files only Joinlet writes: nothing in them is worth a question. */
const generated = (path: string) => path.startsWith('context/') || path === 'repository-state.json' || path === 'strukt.schema.json';
const own = (files: Record<string, string>, path: string) => Object.hasOwn(files, path) ? files[path]! : null;
const DEFAULT_WORKSPACE_NAME = 'My workspace';
const PROBLEMS: Record<Exclude<GithubProblem, 'other' | 'conflict'>, string> = {
  authorization: 'GitHub authorization was lost. Authorize GitHub again.',
  permission: 'Joinlet no longer has write access to this repository.',
  archived: 'This repository is archived on GitHub.',
  disabled: 'This repository is disabled on GitHub.',
  not_found: 'This repository was not found: it was removed, renamed or access was withdrawn.',
  branch_missing: 'The connected branch no longer exists on GitHub.',
  protected: 'A branch protection rule refused the Joinlet publication.',
  unavailable: 'GitHub is not responding.',
};

const LISTS=[['diagrams','diagram'],['docs','doc'],['sketches','sketch']] as const;
/** `next` with the items of `before` it no longer lists although `stays` says their file is still there. */
function keepListed(next:string,before:string,stays:(main:string)=>boolean):string {
  let out:Manifest,old:Manifest;
  try{out=JSON.parse(next);old=JSON.parse(before);}catch{return next;}
  let kept=false;
  for(const [list,kind] of LISTS){
    let after=-1;
    for(const entry of old[list]??[]){
      const at=(out[list]??[]).findIndex(e=>e.slug===entry.slug);
      if(at>=0){after=at;continue;}
      if(!stays(itemPaths(kind,entry.slug)[0]!))continue;
      (out[list]??=[]).splice(++after,0,entry);kept=true;
    }
  }
  return kept?printManifest(out):next;
}
/** The manifest without the items whose main file `gone` picks. */
function unlist(manifest:string,gone:(main:string)=>boolean):string {
  let listed:Manifest;
  try{listed=JSON.parse(manifest);}catch{return manifest;}
  let next=manifest;
  for(const [list,kind] of LISTS){
    const rest=(listed[list]??[]).filter(entry=>!gone(itemPaths(kind,entry.slug)[0]!));
    if(rest.length<(listed[list]??[]).length){listed={...listed,[list]:rest};next=printManifest(listed);}
  }
  return next;
}
/** Every file of the items a manifest lists, among the ones that exist. */
function listedFiles(manifest:string,existing:string[]):string[] {
  let listed:Manifest;
  try{listed=JSON.parse(manifest);}catch{return [];}
  return LISTS.flatMap(([list,kind])=>(listed[list]??[]).flatMap(entry=>kind==='diagram'?existing.filter(path=>path.startsWith(`diagrams/${entry.slug}.`)):itemPaths(kind,entry.slug).filter(path=>existing.includes(path))));
}

/** Authenticated control plane. Connector tokens and GitHub credentials never enter workspace files. */
export function createRepositoryHub(options: RemoteAuthOptions, auth: RemoteAuth, hosted: HostedBackend) {
  const router=express.Router(), db=auth.database, queue=repositoryQueue(db), values=privateValues(options.encryptionKey), fetcher=options.fetch ?? fetch;
  const now=options.now ?? Date.now;
  const githubConfigured=!!options.githubClientId&&!!options.githubClientSecret;
  const conflicts=(id:string)=>(db.query('SELECT path FROM repository_conflicts WHERE connection=? ORDER BY path').all(id) as {path:string}[]).map(row=>row.path);
  /** Versions set aside by a choice, offered back for a day. */
  const discarded=(id:string)=>(db.query('SELECT path FROM repository_discarded WHERE connection=? AND created>? ORDER BY path').all(id,now()-86400_000) as {path:string}[]).map(row=>row.path);
  /** A write the computer has had half a minute to apply and has not: something there needs the person. */
  const stuck=(id:string)=>!!db.query("SELECT 1 FROM repository_commands WHERE connection=? AND acknowledged=0 AND created<? AND data LIKE '{\"type\":\"apply\"%'").get(id,now()-30_000);
  const view=(c:RepositoryConnection)=>{const shown=publicConnection(c);return {...shown,conflicts:conflicts(c.id),discarded:discarded(c.id),stuck:c.kind==='local'&&stuck(c.id),pendingWrites:c.kind==='local'?queue.commands(c.id).filter(command=>JSON.parse(command.data).type==='apply').length:queue.pending(c.id)||(shown.problem?1:0)};};
  // Changes only the named fields, in one statement: writing the whole record back could bring a disconnected token back.
  // `null` or `undefined` removes a field.
  const patchData=(id:string,change:Record<string,unknown>)=>{db.query('UPDATE repository_connections SET data=json_patch(data,?) WHERE id=?').run(JSON.stringify(change,(_,value)=>value===undefined?null:value),id);};
  /** Records why a publication failed; the edits stay in the cloud and the reconcile loop tries again. */
  const failed=(id:string,error:unknown)=>{
    const c=queue.get(id);if(!c)return;
    const data=JSON.parse(c.data),transient=(error as {transient?:'edit'|'github'}|null)?.transient;
    const again=()=>queue.update(id,{phase:'queued',error:undefined,problem:undefined});
    // The person kept editing while this run worked: that is normal use, never a warning.
    if(transient==='edit'){const busy=(data.busy??0)+1;patchData(id,{busy,retryAt:now()+60_000});again();if(busy<5)queue.enqueue(id);return;}
    const failures=(data.failures??0)+1;patchData(id,{failures,retryAt:now()+retryDelay(failures)});
    // GitHub moved while this run worked. Still so after three tries: it is said like any other failure.
    if(transient==='github'&&failures<3){again();queue.enqueue(id);return;}
    const problem=githubProblem(error),message=problem==='other'||problem==='conflict'?(error instanceof GithubHttpError?'GitHub refused the publication.':error instanceof Error?error.message:'Repository analysis failed.'):PROBLEMS[problem];
    queue.update(id,{phase:problem==='conflict'?'conflict':'error',error:message,problem});
  };
  const transient=(message:string,cause:'edit'|'github'='github')=>Object.assign(Error(message),{transient:cause});
  /** What GitHub shows protecting the work branch. A classic rule is not in `/rules` and only shows on a branch that exists. */
  const protection=async(api:ReturnType<typeof githubApi>,data:{repo:string;workBranch:string})=>{
    const name=encodeURIComponent(data.workBranch);
    return JSON.stringify(await Promise.all([api<unknown>(`/repos/${data.repo}/rules/branches/${name}`),
      api<{protected?:boolean;protection?:unknown}>(`/repos/${data.repo}/branches/${name}`).then(found=>[!!found.protected,found.protection??null],error=>{if(error instanceof GithubHttpError&&error.status===404)return null;throw error;})]));
  };
  /** One or two calls: whether what stopped the publication is visibly still there. */
  const stillStopped=async(c:RepositoryConnection,data:{repo:string;branch:string;workBranch:string;blocked?:string},problem:string)=>{
    try{
      const api=githubApi(await tokenFor(c.owner),fetcher);
      // A refusal is only tried again when the protection GitHub shows is no longer the one that refused.
      if(problem==='protected')return await protection(api,data)===data.blocked;
      const info=await api<{permissions?:{push?:boolean};archived?:boolean;disabled?:boolean}>(`/repos/${data.repo}`);
      if(info.archived||info.disabled||(info.permissions&&!info.permissions.push))return true;
      if(problem==='branch_missing')await api(`/repos/${data.repo}/git/ref/heads/${encodeURIComponent(data.branch)}`);
      return false;
    }catch{return true;}
  };
  /** The PR as GitHub has it now; an unanswered check keeps the last known state. */
  const refreshPull=async(api:ReturnType<typeof githubApi>,c:RepositoryConnection)=>{
    const data=JSON.parse(c.data),pull=pullOf(data);
    if(!pull)return null;
    try{
      const found=await api<{state?:string;merged?:boolean}>(`/repos/${data.repo}/pulls/${pull.url.split('/').at(-1)}`);
      if(found.state)pull.state=found.merged?'merged':found.state==='closed'?'closed':'open';
      patchData(c.id,{pr:pull});
    }catch{/* The publication itself reports what is wrong. */}
    return pull;
  };
  db.exec(`CREATE TABLE IF NOT EXISTS repository_credentials(owner INTEGER PRIMARY KEY,value TEXT NOT NULL,version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS repository_oauth(state TEXT PRIMARY KEY,owner INTEGER NOT NULL,session TEXT NOT NULL,expires INTEGER NOT NULL,workspace TEXT);
    CREATE TABLE IF NOT EXISTS repository_baseline(connection TEXT NOT NULL,path TEXT NOT NULL,text TEXT NOT NULL,PRIMARY KEY(connection,path));
    CREATE TABLE IF NOT EXISTS repository_listed(connection TEXT PRIMARY KEY,manifest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS repository_conflicts(connection TEXT NOT NULL,path TEXT NOT NULL,folder TEXT,PRIMARY KEY(connection,path));
    CREATE TABLE IF NOT EXISTS repository_discarded(connection TEXT NOT NULL,path TEXT NOT NULL,kept TEXT,lost TEXT,created INTEGER NOT NULL,PRIMARY KEY(connection,path));
    -- A trigger, so that a previous version of the server (disconnect, account deletion) also leaves nothing behind.
    CREATE TRIGGER IF NOT EXISTS repository_conflicts_cleanup AFTER DELETE ON repository_connections BEGIN
      DELETE FROM repository_conflicts WHERE connection=OLD.id; DELETE FROM repository_discarded WHERE connection=OLD.id; DELETE FROM repository_listed WHERE connection=OLD.id; END;
    CREATE TABLE IF NOT EXISTS repository_archives(workspace TEXT PRIMARY KEY,files TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS repository_replies(id TEXT PRIMARY KEY,connection TEXT NOT NULL,value TEXT NOT NULL,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS repository_analysis_cache(key TEXT PRIMARY KEY,value TEXT NOT NULL,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS repository_webhooks(id TEXT PRIMARY KEY,created INTEGER NOT NULL);`);
  const oauthWorkspace=()=> (db.query('PRAGMA table_info(repository_oauth)').all() as {name:string}[]).some(c=>c.name==='workspace');
  if(!oauthWorkspace()){try{db.exec('ALTER TABLE repository_oauth ADD COLUMN workspace TEXT');}catch(error){if(!oauthWorkspace())throw error;}}
  const pairingChallenge=()=> (db.query('PRAGMA table_info(repository_pairing)').all() as {name:string}[]).some(c=>c.name==='challenge');
  if(!pairingChallenge()){try{db.exec('ALTER TABLE repository_pairing ADD COLUMN challenge TEXT');}catch(error){if(!pairingChallenge())throw error;}}
  /** One-time code (10 min) for one workspace; with a challenge, only the holder of its verifier can claim it. */
  const issuePairing=(owner:number,workspace:string,locale:unknown,challenge:string|null)=>{
    if(queue.forWorkspace(workspace))throw Error('Disconnect the current repository first.');
    const code=randomBytes(12).toString('hex').toUpperCase(),expires=now()+600_000;
    db.query('DELETE FROM repository_pairing WHERE expires<? OR owner=?').run(now(),owner);
    db.query('INSERT INTO repository_pairing(code,owner,workspace,expires,version,locale,challenge) VALUES (?,?,?,?,?,?,?)').run(tokenHash(code),owner,workspace,expires,auth.accounts.get(owner)!.session_version,repositoryLocale(locale),challenge);
    return {code,expires};
  };
  const user=(req: express.Request) => {
    const session=auth.webSession(heldCookie(req.headers.cookie,'joinlet_session') ?? '');
    if (!session) throw Object.assign(Error('Sign in to connect a repository.'),{status:401});
    if (req.method!=='GET' && (req.header('x-strukt-csrf')!==session.csrf || req.header('sec-fetch-site')==='cross-site' || (req.header('origin') && req.header('origin')!==auth.publicUrl))) throw Object.assign(Error('Invalid repository session.'),{status:403});
    const plan=auth.beta.accountPlan(session.userId);setRequestPlans(plan,plan);
    const access=hosted.context(req.headers.cookie,req.header('x-joinlet-workspace') ?? (typeof req.query.workspace==='string'?req.query.workspace:undefined));
    if(!access?.owner)throw Object.assign(Error('Sign in to manage this workspace.'),{status:403});
    return {...session,workspace:access.workspace};
  };
  const owned=(req: express.Request) => { const session=user(req), c=queue.get(String(req.params.id)); if(!c || c.owner!==session.userId || c.workspace!==session.workspace) throw Object.assign(Error('Repository connection not found.'),{status:404}); return {session,c}; };
  const connector=(req: express.Request) => {
    const raw=req.header('authorization')?.replace(/^Bearer /,'') ?? '';
    if(raw.length<32) throw Object.assign(Error('Invalid connector authorization.'),{status:401});
    const c=queue.list().find(c=>c.kind==='local' && JSON.parse(c.data).token===tokenHash(raw));
    if(!c || auth.accounts.get(c.owner)?.session_version!==c.version) throw Object.assign(Error('Connector was disconnected.'),{status:401});
    const plan=auth.beta.accountPlan(c.owner);setRequestPlans(plan,plan);
    return c;
  };
  const analyzerFor=async(owner:number)=>{
    const analyzer=await hostedRepositoryAnalyzer(hosted.store,owner,fetcher);
    if(!analyzer)return undefined;
    const identity=digest(hosted.store.settings(owner)??'');
    return { identity, overview: analyzer.overview, async analyze(input:Parameters<typeof analyzer.analyze>[0]) {
      const key=digest(`${owner}:${identity}:`+JSON.stringify({files:input.files,facts:input.facts,task:input.task}));
      const cached=db.query('SELECT value FROM repository_analysis_cache WHERE key=? AND created>?').get(key,now()-30*86400_000) as {value:string}|null;
      if(cached)return JSON.parse(values.open(cached.value,`repository-analysis:${owner}`));
      const result=await analyzer.analyze(input);
      db.query('INSERT OR REPLACE INTO repository_analysis_cache(key,value,created) VALUES (?,?,?)').run(key,values.seal(JSON.stringify(result),`repository-analysis:${owner}`),now());return result;
    } };
  };
  /** Whose connector sent this, before its body is read; null for anyone else. */
  const connectorAccount=(req: express.Request) => { try { return `account:${connector(req).owner}`; } catch { return null; } };
  const tokenFor=async(owner:number) => {
    if(!githubConfigured)throw repositoryError('github_not_configured');
    const row=db.query('SELECT value,version FROM repository_credentials WHERE owner=?').get(owner) as {value:string;version:number}|null;
    if(!row || row.version!==auth.accounts.get(owner)?.session_version) throw repositoryError('github_authorization_required');
    const credentials=JSON.parse(values.open(row.value,`repository-github:${owner}`));
    if(credentials.expires && credentials.expires<now()+60_000) {
      if(!credentials.refreshToken) throw repositoryError('github_authorization_expired');
      const response=await fetcher('https://github.com/login/oauth/access_token',{method:'POST',headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify({client_id:options.githubClientId,client_secret:options.githubClientSecret,grant_type:'refresh_token',refresh_token:credentials.refreshToken})});
      if(response.status===429||response.status>=500)throw new GithubHttpError(response.status,'/login/oauth/access_token');
      const next=await response.json() as {access_token?:string;refresh_token?:string;expires_in?:number};
      if(!response.ok || !next.access_token) throw repositoryError('github_authorization_expired');
      Object.assign(credentials,{token:next.access_token,refreshToken:next.refresh_token ?? credentials.refreshToken,expires:next.expires_in?now()+next.expires_in*1000:null});
      db.query('UPDATE repository_credentials SET value=? WHERE owner=?').run(values.seal(JSON.stringify(credentials),`repository-github:${owner}`),owner);
    }
    return credentials.token as string;
  };
  const snapshot=async(workspace:string) => {const storage=hosted.store.adapter(workspace);return Object.fromEntries(await Promise.all((await storage.list()).map(async path=>[path,await storage.read(path)] as const))) as Record<string,string>;};
  const archive=async(workspace:string) => {if(!db.query('SELECT 1 FROM repository_archives WHERE workspace=?').get(workspace)) db.query('INSERT INTO repository_archives(workspace,files) VALUES (?,?)').run(workspace,JSON.stringify(await snapshot(workspace)));};
  const baselineOf=(id:string)=>Object.fromEntries((db.query('SELECT path,text FROM repository_baseline WHERE connection=?').all(id) as {path:string;text:string}[]).map(r=>[r.path,r.text])) as Record<string,string>;
  /** Every item a synchronized manifest ever listed, so that a file kept after all gets its own entry back. */
  const listedBefore=(id:string)=>(db.query('SELECT manifest FROM repository_listed WHERE connection=?').get(id) as {manifest:string}|null)?.manifest;
  const remember=(id:string,manifest:string|null|undefined)=>{if(!manifest)return;const old=listedBefore(id);db.query('INSERT OR REPLACE INTO repository_listed(connection,manifest) VALUES (?,?)').run(id,old?keepListed(manifest,old,()=>true):manifest);};
  const setBaseline=(id:string,path:string,text:string|null)=>{if(path===MANIFEST_PATH){remember(id,baselineOf(id)[path]);remember(id,text);}if(text===null)db.query('DELETE FROM repository_baseline WHERE connection=? AND path=?').run(id,path);else db.query('INSERT OR REPLACE INTO repository_baseline(connection,path,text) VALUES (?,?,?)').run(id,path,text);};
  /**
   * The writes waiting for the computer, read once and indexed by file, and kept in step with what is queued or
   * dropped through it. Use it within one synchronous stretch: a request in between changes the queue.
   */
  const waitingWrites=(id:string)=>{
    const byPath=new Map<string,(FileMutation&{command:string})[]>(),paths=new Map<string,string[]>();
    const of=(path:string)=>byPath.get(path)??[];
    const add=(command:string,changes:FileMutation[])=>{paths.set(command,changes.map(change=>change.path));for(const change of changes){const list=byPath.get(change.path);if(list)list.push({...change,command});else byPath.set(change.path,[{...change,command}]);}};
    for(const command of queue.allCommands(id)){const data=JSON.parse(command.data);if(data.type==='apply')add(command.id,data.changes);}
    /** A command is confirmed whole: the other files it carried go with it. */
    const drop=(path:string)=>{for(const {command} of of(path)){queue.ack(id,command);for(const other of paths.get(command)??[])byPath.set(other,of(other).filter(change=>change.command!==command));}};
    const deliver=(path:string,text:string|null,expected:string|null)=>{drop(path);const changes=[{path,text,expected}];add(queue.command(id,{type:'apply',changes}),changes);};
    return {of,drop,deliver};
  };
  const applies=(id:string,path:string)=>waitingWrites(id).of(path);
  const dropApplies=(id:string,path:string)=>waitingWrites(id).drop(path);
  const deliver=(id:string,path:string,text:string|null,expected:string|null)=>waitingWrites(id).deliver(path,text,expected);
  /** Sends the computer the files of listed items it does not have; it skips the ones already identical. */
  const restore=(id:string,manifest:string,cloud:Record<string,string>,held:Record<string,unknown>,writes=waitingWrites(id))=>{
    for(const path of listedFiles(manifest,Object.keys(cloud)))if(!Object.hasOwn(held,path)&&!writes.of(path).length)writes.deliver(path,cloud[path]!,null);
  };
  /** After a choice between a deleted and an edited item, the list follows the file. */
  const relist=async(c:RepositoryConnection,path:string,text:string|null)=>{
    const storage=hosted.store.adapter(c.workspace),manifest=await storage.read(MANIFEST_PATH),before=listedBefore(c.id);
    if(!manifest||!before)return;
    const next=text===null?unlist(manifest,main=>main===path):keepListed(manifest,before,main=>main===path);
    if(next===manifest)return;
    await writeBatch(storage,[{path:MANIFEST_PATH,text:next,expected:manifest}]);
    if(c.kind==='local'){const waiting=applies(c.id,MANIFEST_PATH).at(-1);deliver(c.id,MANIFEST_PATH,next,waiting?waiting.expected:manifest);}
    notify(c.workspace,[MANIFEST_PATH]);
  };
  /**
   * What a snapshot of the folder means for the Joinlet: a change on one side is carried to the other, changes
   * on both are merged, and a change to the same place keeps both as they are until the person chooses.
   */
  const reconcile=async(c:RepositoryConnection,files:Record<string,string|null>,initialized:boolean,holding:string[]=[])=>{
    const storage=hosted.store.adapter(c.workspace),previous=await snapshot(c.workspace),baseline=baselineOf(c.id);
    // First exchange with a workspace already drawn from a folder (in the browser, or by an earlier connection).
    const merging=!Object.keys(baseline).length&&Object.hasOwn(previous,'repository-state.json');
    const changes:FileMutation[]=[],settled:[string,string|null][]=[],later:((writes:ReturnType<typeof waitingWrites>)=>void)[]=[];
    const budget={cells:40_000_000},queued=waitingWrites(c.id);
    for(const [path,text] of Object.entries(files)){
      if(!validEvidencePath(path)||(text!==null&&typeof text!=='string'))throw Error('Invalid workspace file.');
      // Installed connectors send whatever is in the folder: refusing one name would refuse the whole upload.
      if(!isSyncedPath(path))continue;
      const cloud=Object.hasOwn(previous,path)?previous[path]!:null,base=Object.hasOwn(baseline,path)?baseline[path]!:null;
      const clear=()=>db.query('DELETE FROM repository_conflicts WHERE connection=? AND path=?').run(c.id,path);
      const take=()=>{settled.push([path,text]);later.push(writes=>{writes.drop(path);clear();});if(cloud!==text)changes.push({path,text,expected:cloud});};
      if(cloud===text||generated(path)){take();continue;}
      if(!merging){
        // The folder did not change: what the Joinlet has is newer and still has to reach it.
        if(base!==null&&text===base){later.push(writes=>{clear();const waiting=writes.of(path).at(-1);if(waiting?.text!==cloud||waiting.expected!==text)writes.deliver(path,cloud,text);});continue;}
        // The computer just wrote what the Joinlet sent; a newer edit may be waiting behind it. Asked before anything
        // is taken from the folder: an echo of a file already deleted in the cloud would bring it back.
        if(queued.of(path).some(change=>change.text===text)){settled.push([path,text]);continue;}
        if(cloud===base||!Object.keys(baseline).length){take();continue;}
      }else if(cloud===null){take();continue;}
      // A folder that had no .arch holds only what was just generated: the Joinlet's version wins without asking.
      const merged=mergeFile(path,base,cloud,text,'cloud',budget);
      if(merged.conflict&&!(merging&&initialized)){later.push(writes=>{writes.drop(path);db.query('INSERT OR REPLACE INTO repository_conflicts(connection,path,folder) VALUES (?,?,?)').run(c.id,path,text);});continue;}
      settled.push([path,text]);if(merged.text!==cloud)changes.push({path,text:merged.text,expected:cloud});
      later.push(writes=>{clear();if(merged.text===text)writes.drop(path);else writes.deliver(path,merged.text,text);});
    }
    if(merging)for(const [path,text] of Object.entries(previous))if(!Object.hasOwn(files,path)&&!path.startsWith('context/'))later.push(writes=>writes.deliver(path,text,null));
    // An item leaves the list only when the computer reports its file deleted: an older checkout is not a removal.
    const before=previous[MANIFEST_PATH],at=changes.findIndex(change=>change.path===MANIFEST_PATH);
    const next=at<0?before:changes[at]!.text;
    const kept=before!=null&&next!=null?keepListed(next,before,path=>Object.hasOwn(previous,path)&&files[path]!==null):next;
    // Deleted on the computer and nowhere else either: it must not stay listed with no file.
    const listed=before!=null&&kept!=null?unlist(kept,path=>files[path]===null&&(!Object.hasOwn(previous,path)||changes.some(change=>change.path===path&&change.text===null))):kept;
    if(listed!==next){
      if(at>=0)changes.splice(at,1);
      if(listed!==before)changes.push({path:MANIFEST_PATH,text:listed!,expected:before!});
      const held=files[MANIFEST_PATH]??baseline[MANIFEST_PATH]??before!;
      later.push(writes=>writes.deliver(MANIFEST_PATH,listed!,held));
    }
    // A connector that just started sends everything it has: what is missing goes back, except what it says it keeps.
    if(!merging&&listed!=null&&Object.entries(files).some(([path,text])=>text!==null&&baseline[path]===text))later.push(writes=>restore(c.id,listed,previous,{...files,...Object.fromEntries(holding.map(path=>[path,true]))},writes));
    await writeBatch(storage,changes);
    db.transaction(()=>{for(const [path,text] of settled)setBaseline(c.id,path,text);const writes=waitingWrites(c.id);for(const step of later)step(writes);})();
    return changes.map(change=>change.path);
  };
  const protect=(handler:express.RequestHandler):express.RequestHandler => (req,res,next)=>Promise.resolve().then(()=>handler(req,res,next)).catch(error=>{
    noteError(res,error);
    if(res.headersSent)return;
    const code=error instanceof GithubHttpError&&error.status===401?'github_authorization_expired':error?.code;
    if(typeof code==='string'&&Object.hasOwn(repositoryErrors,code)){
      const known=repositoryErrors[code as keyof typeof repositoryErrors];
      return res.status(known.status).json({code,error:known.error});
    }
    res.status(Number.isInteger(error?.status)?error.status:400).json({error:'Joinlet could not complete this repository request. Check the connection and permissions.'});
  });

  router.get('/api/repositories',protect((req,res)=>{const session=user(req), workspace=session.workspace;res.json({connections:queue.list().filter(c=>c.owner===session.userId&&c.workspace===workspace).map(view),workspace,githubConfigured,githubInstallUrl:githubConfigured&&options.githubAppSlug&&/^[a-z0-9-]+$/.test(options.githubAppSlug)?`https://github.com/apps/${options.githubAppSlug}/installations/new`:undefined,githubConnected:!!db.query('SELECT 1 FROM repository_credentials WHERE owner=?').get(session.userId)});}));
  router.post('/api/repositories/github/authorize',protect((req,res)=>{
    const session=user(req); if(!options.githubClientId||!options.githubClientSecret) throw repositoryError('github_not_configured');
    const state=authToken(); db.query('INSERT INTO repository_oauth(state,owner,session,expires,workspace) VALUES (?,?,?,?,?)').run(tokenHash(state),session.userId,tokenHash(heldCookie(req.headers.cookie,'joinlet_session')!),now()+600_000,session.workspace);
    const url=new URL('https://github.com/login/oauth/authorize');url.searchParams.set('client_id',options.githubClientId);url.searchParams.set('redirect_uri',`${auth.publicUrl}/github/callback`);url.searchParams.set('state',state);res.json({url:url.href});
  }));
  const back=(res:express.Response,workspace:string,github:'connected'|'denied'|'failed')=>res.redirect((options.siteUrl?'/':'/app/')+'?workspace='+encodeURIComponent(workspace)+'&github='+github);
  router.get('/github/callback',protect(async(req,res,next)=>{
    const state=typeof req.query.state==='string'?req.query.state:'';
    const flow=db.query('SELECT * FROM repository_oauth WHERE state=?').get(tokenHash(state)) as {owner:number;session:string;expires:number;workspace:string|null}|null;
    if(!flow)return next();
    const session=user(req);if(flow.owner!==session.userId || flow.expires<now() || flow.session!==tokenHash(heldCookie(req.headers.cookie,'joinlet_session')!))throw Error('Authorization expired.');
    db.query('DELETE FROM repository_oauth WHERE state=?').run(tokenHash(state));
    // Cancelled on GitHub: go back and say so instead of showing an error page.
    if(typeof req.query.code!=='string')return back(res,flow.workspace??session.workspace,req.query.error==='access_denied'?'denied':'failed');
    const response=await fetcher('https://github.com/login/oauth/access_token',{method:'POST',headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify({client_id:options.githubClientId,client_secret:options.githubClientSecret,code:req.query.code,redirect_uri:`${auth.publicUrl}/github/callback`})});
    const body=await response.json() as {access_token?:string;refresh_token?:string;expires_in?:number};
    if(!response.ok || !body.access_token) return back(res,flow.workspace??session.workspace,'failed');
    // This authorizes a repository provider; it never creates or merges Joinlet accounts. A GitHub identity
    // no other account holds is linked to this one, so "Sign in with GitHub" later opens the same account.
    try {
      const identity=await fetcher('https://api.github.com/user',{headers:{accept:'application/vnd.github+json',authorization:`Bearer ${body.access_token}`,'user-agent':'Joinlet'}});
      const user=identity.ok?await identity.json() as {id?:unknown;login?:unknown}:null;
      if(user&&typeof user.id==='number'&&typeof user.login==='string')auth.accounts.linkGithub(session.userId,user.id,user.login);
    } catch { /* Linking is a convenience; the repository authorization below still stands. */ }
    db.query('INSERT OR REPLACE INTO repository_credentials(owner,value,version) VALUES (?,?,?)').run(session.userId,values.seal(JSON.stringify({token:body.access_token,refreshToken:body.refresh_token,expires:body.expires_in?now()+body.expires_in*1000:null}),`repository-github:${session.userId}`),auth.accounts.get(session.userId)!.session_version);
    for(const c of queue.list())if(c.owner===session.userId&&c.kind==='github'&&JSON.parse(c.status).problem)queue.enqueue(c.id);
    back(res,flow.workspace??session.workspace,'connected');
  }));
  router.get('/api/repositories/github/repos',protect(async(req,res)=>{
    const session=user(req),api=githubApi(await tokenFor(session.userId),fetcher), repos:unknown[]=[];
    for(let page=1;page<=20;page++){const batch=await api<Array<{full_name:string;default_branch:string;permissions?:{push?:boolean}}>>(`/user/repos?per_page=100&page=${page}&sort=updated`);repos.push(...batch.filter(r=>r.permissions?.push).map(r=>({name:r.full_name,branch:r.default_branch})));if(batch.length<100)break;}
    res.json({repos});
  }));
  router.get('/api/repositories/github/branches',protect(async(req,res)=>{
    const session=user(req),repo=String(req.query.repo);if(!/^[\w.-]+\/[\w.-]+$/.test(repo))throw Error('Invalid repository.');
    const api=githubApi(await tokenFor(session.userId),fetcher),branches:unknown[]=[];
    for(let page=1;page<=20;page++){const batch=await api<Array<{name:string}>>(`/repos/${repo}/branches?per_page=100&page=${page}`);branches.push(...batch.map(b=>b.name));if(batch.length<100)break;}res.json({branches});
  }));
  router.post('/api/repositories/github',protect(async(req,res)=>{
    const session=user(req),repo=req.body?.repo,branch=req.body?.branch;
    if(typeof repo!=='string'||typeof branch!=='string'||!/^[\w.-]+\/[\w.-]+$/.test(repo)||repo.includes('..'))throw Error('Invalid repository.');
    const token=await tokenFor(session.userId),info=await githubApi(token,fetcher)<{id:number;permissions?:{push?:boolean}}>(`/repos/${repo}`);
    if(!info.permissions?.push)throw Error('Repository write access is required.');
    await githubSnapshot(token,repo,branch,fetcher);
    const workspace=session.workspace;if(queue.forWorkspace(workspace))throw Error('Disconnect the current repository first.');await archive(workspace);
    const id=crypto.randomUUID(), workBranch=`strukt/shared-${digest(`${info.id}:${branch}`).slice(0,10)}`;
    queue.put({id,owner:session.userId,workspace,kind:'github',data:JSON.stringify({repo,branch,workBranch,repoId:info.id,locale:repositoryLocale(req.body?.locale)}),status:JSON.stringify(emptyStatus(id)),updated:now(),version:auth.accounts.get(session.userId)!.session_version});queue.enqueue(id);res.status(202).json(view(queue.get(id)!));
  }));
  router.post('/api/connectors/pairing',protect((req,res)=>{
    const session=user(req);res.json(issuePairing(session.userId,session.workspace,req.body?.locale,null));
  }));
  router.post('/api/repository-connector/claim',protect(async(req,res)=>{
    if(typeof req.body?.code!=='string'||req.body.code.length!==24)throw Error('Invalid pairing code.');
    const pair=db.query('DELETE FROM repository_pairing WHERE code=? AND expires>? RETURNING *').get(tokenHash(req.body.code.toUpperCase()),now()) as {owner:number;workspace:string;version:number;locale:string;challenge:string|null}|null;
    if(!pair||auth.accounts.get(pair.owner)?.session_version!==pair.version)throw Error('Pairing expired.');
    if(pair.challenge&&(typeof req.body.verifier!=='string'||createHash('sha256').update(req.body.verifier).digest('hex')!==pair.challenge))throw Error('Pairing was started by another process.');
    await archive(pair.workspace);
    const token=authToken(),id=crypto.randomUUID();queue.put({id,owner:pair.owner,workspace:pair.workspace,kind:'local',data:JSON.stringify({token:tokenHash(token)}),status:JSON.stringify({...emptyStatus(id),phase:'folder'}),updated:now(),version:pair.version});
    res.json({id,token,locale:repositoryLocale(pair.locale),workspaceName:hosted.store.listWorkspaces(pair.owner,false).find(w=>w.id===pair.workspace)?.name});
  }));
  router.post('/api/repository-connector/poll',protect((req,res)=>{const c=connector(req);db.query('UPDATE repository_connections SET updated=? WHERE id=?').run(now(),c.id);res.json({id:c.id,analysisIdentity:digest(hosted.store.settings(c.owner)??''),commands:queue.commands(c.id).map(command=>({id:command.id,...JSON.parse(command.data)}))});}));
  router.post('/api/repository-connector/analyze',protect(async(req,res)=>{
    const c=connector(req), input=req.body;
    if(!Array.isArray(input.files)||JSON.stringify(input).length>150_000)throw Error('Analysis request is too large.');
    const analyzer=await analyzerFor(c.owner);if(!analyzer)return res.status(409).json({error:'Configure an AI provider for code analysis.'});
    res.json(await analyzer.analyze(input));
  }));
  router.post('/api/repository-connector/update',protect(async(req,res)=>{
    const c=connector(req),{status,files,ack}=req.body;
    if(!status || typeof status.phase!=='string')throw Error('Invalid connector status.');
    let written:string[]=[];
    // Read before reconciling, which may replace the command.
    const acked=typeof ack==='string'?queue.commands(c.id).filter(command=>command.id===ack).map(command=>JSON.parse(command.data)).find(data=>data.type==='apply'):undefined;
    if(files){
      if(typeof files!=='object'||Array.isArray(files)||Object.keys(files).length>2000||JSON.stringify(files).length>60_000_000)throw Error('Invalid workspace snapshot.');
      // A connector still analyzing sends no files yet.
      if(Object.keys(files).length)written=await reconcile(c,files,status.initialized===true,Array.isArray(status.pending)?status.pending.flatMap((line:unknown)=>String(line).match(/^Kept in Joinlet, [^:]*: (.+)$/)?.[1]??[]):[]);
    }
    // The computer wrote it, even if it could not send its files yet: that text is not a change of the person's.
    if(acked&&Object.keys(baselineOf(c.id)).length)for(const change of acked.changes as FileMutation[])if(!files||!Object.hasOwn(files,change.path))setBaseline(c.id,change.path,change.text);
    queue.update(c.id,{...status,id:c.id,root:undefined});if(typeof ack==='string')queue.ack(c.id,ack);notify(c.workspace,[...new Set([...Object.keys(files??{}),...written])]);res.json({ok:true});
  }));
  router.post('/api/repository-connector/reply',protect((req,res)=>{
    const c=connector(req),id=req.body?.id;
    const command=typeof id==='string'?queue.commands(c.id).find(command=>command.id===id):undefined;
    if(!command)throw Error('Unknown connector request.');
    // Kept only while somebody waits for it (`askConnector`, two minutes at most): a restart or an older server leaves rows behind.
    db.query('DELETE FROM repository_replies WHERE created<?').run(now()-600_000);
    if(/^(source_|inspect$)/.test(JSON.parse(command.data).type))db.query('INSERT OR REPLACE INTO repository_replies(id,connection,value,created) VALUES (?,?,?,?)').run(id,c.id,values.seal(JSON.stringify(req.body.result),`repository-reply:${c.id}`),now());
    queue.ack(c.id,command.id);res.json({ok:true});
  }));
  const askConnector=async(c:RepositoryConnection,type:string,extra:Record<string,unknown>={})=>{
    const id=queue.command(c.id,{type,...extra}),deadline=Date.now()+120_000;
    try { while(Date.now()<deadline) { if(!queue.get(c.id))throw Error('Connector was disconnected.'); const row=db.query('SELECT value FROM repository_replies WHERE id=? AND connection=?').get(id,c.id) as {value:string}|null;if(row)return JSON.parse(values.open(row.value,`repository-reply:${c.id}`));await new Promise(done=>setTimeout(done,150)); } throw Error('Connector did not respond.'); }
    finally {db.query('DELETE FROM repository_replies WHERE id=? AND connection=?').run(id,c.id);queue.ack(c.id,id);}
  };
  router.post('/api/repositories/:id/mcp',protect((req,res)=>{
    const {c}=owned(req),token=authToken();patchData(c.id,{mcp:tokenHash(token),mcpAt:now(),mcpUsedAt:null});res.json({url:`${auth.publicUrl}/mcp/repositories/${c.id}`,token});
  }));
  router.use('/mcp/repositories/:id',(req,res,next)=>{res.set({'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'POST, GET, OPTIONS','Access-Control-Allow-Headers':'authorization, content-type, mcp-protocol-version, mcp-session-id','Access-Control-Expose-Headers':'mcp-session-id'});if(req.method==='OPTIONS')return res.sendStatus(204);next();});
  router.all('/mcp/repositories/:id',protect(async(req,res)=>{
    const c=queue.get(String(req.params.id)),token=req.header('authorization')?.replace(/^Bearer /,'')??'';
    if(!c || token.length<32 || JSON.parse(c.data).mcp!==tokenHash(token) || auth.accounts.get(c.owner)?.session_version!==c.version)return res.status(401).set('WWW-Authenticate','Bearer').json({error:'Authorize this repository MCP session.'});
    // "Last used" for the connected agents list: one write a minute is enough.
    const used=JSON.parse(c.data);if((used.mcpUsedAt??0)<now()-60_000)patchData(c.id,{mcpUsedAt:now()});
    const plan=auth.beta.accountPlan(c.owner);setRequestPlans(plan,plan);
    const adapter=hosted.store.adapter(c.workspace),loaded=await loadWorkspace(adapter);if(!loaded)return res.sendStatus(409);
    const disk=Object.fromEntries(await Promise.all(Object.keys(workspaceFiles(loaded.data)).map(async path=>[path,await adapter.read(path)] as const)));
    const ws:McpWorkspace={root:`repository:${c.id}`,archDir:c.workspace,scope:`${c.owner}:${c.workspace}`,agent:tokenHash(token),sealItem:(kind,slug)=>hosted.seal(c.workspace,`${kind}:${slug}`),adapter,data:loaded.data,warnings:loaded.warnings,disk,
      requestRepositorySync:async()=>{if(c.kind==='local')queue.command(c.id,{type:'sync'});else queue.enqueue(c.id);return view(queue.get(c.id)!);},
      onSaved:async paths=>{for(const path of paths)hosted.notify(c.workspace,path);},
    };
    if(c.kind==='github'){const data=JSON.parse(c.data);ws.repositoryReader=scopedRepositoryReader(await githubSnapshot(await tokenFor(c.owner),data.repo,data.branch,fetcher),readRepositoryConfig(await adapter.read('repository.json')));ws.repositoryAnalyzer=await analyzerFor(c.owner);}
    else {ws.inspectRepository=()=>askConnector(c,'inspect');ws.listRepositoryFiles=options=>askConnector(c,'source_list',{options});ws.readRepositorySource=(path,start,count,revision)=>askConnector(c,'source_page',{path,start,count,revision});ws.repositoryReader={read:path=>askConnector(c,'source_read',{path}),revision:async()=>JSON.parse(queue.get(c.id)?.status??'{}').analyzedRevision??'pending',list:async()=>{throw Error('Use list_repository_files to inspect this local connector.');}};}
    const server=createStruktServer(ws,{githubTools:false,hosted:true}),transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    await server.connect(transport);res.on('close',()=>{void transport.close();void server.close();});await transport.handleRequest(req,res,req.body);
  }));
  router.get('/api/repositories/:id/events',protect((req,res)=>{
    const {session,c}=owned(req);res.type('text/event-stream').set('Cache-Control','no-store').set('X-Accel-Buffering','no');let last='';
    const send=()=>{if(!auth.webSession(heldCookie(req.headers.cookie,'joinlet_session')??'')){res.end();return;}const current=queue.get(c.id);if(!current){res.end();return;}const text=JSON.stringify(view(current));if(text!==last){last=text;res.write(`event: status\ndata: ${text}\n\n`);}};
    send();const timer=setInterval(send,1000);req.on('close',()=>clearInterval(timer));
  }));
  router.get('/api/repositories/:id',protect((req,res)=>{res.json(view(owned(req).c));}));
  for(const kind of ['context','revision'] as const)router.get('/api/repositories/:id/'+kind,protect(async(req,res)=>{
    const {c}=owned(req);
    if(c.kind==='local'){const result=await askConnector(c,kind==='context'?'source_context':'source_revision');if(result?.error)return res.status(409).json(result);return res.json(result);}
    const data=JSON.parse(c.data),token=await tokenFor(c.owner),config=readRepositoryConfig(await hosted.store.adapter(c.workspace).read('repository.json'));
    if(kind==='revision'){const current=await githubApi(token,fetcher)<{object:{sha:string}}>(`/repos/${data.repo}/git/ref/heads/${encodeURIComponent(data.branch)}`);return res.json({revision:current.object.sha,policy:repositoryPolicy(config)});}
    const reader=scopedRepositoryReader(await githubSnapshot(token,data.repo,data.branch,fetcher),config);
    res.json(await repositorySourceContext(reader));
  }));
  router.post('/api/repositories/:id/sync',protect((req,res)=>{const {c}=owned(req);if(c.kind==='local')queue.command(c.id,{type:'sync'});else queue.enqueue(c.id);res.status(202).json(view(c));}));
  router.post('/api/repositories/:id/pick',protect((req,res)=>{const {c}=owned(req);if(c.kind!=='local')throw Error('Choose a local connection.');queue.command(c.id,{type:'pick'});res.status(202).json({ok:true});}));
  router.post('/api/repositories/:id/proposals/:proposal',protect(async(req,res)=>{
    const {c}=owned(req),status=JSON.parse(c.status) as RepositoryStatus,proposal=status.proposals.find(p=>p.id===req.params.proposal);
    if(!proposal)throw Error('Proposal not found.');
    if(req.body.action==='apply') {
      if(c.kind==='local')queue.command(c.id,{type:'review',proposal:proposal.id,action:'apply'});
      else {const data=JSON.parse(c.data),reader=await githubSnapshot(await tokenFor(c.owner),data.repo,data.branch,fetcher);await applyRepositoryProposal(hosted.store.adapter(c.workspace),reader,proposal);queue.enqueue(c.id);}
    }else if(req.body.action==='dismiss'){if(c.kind==='local')queue.command(c.id,{type:'review',proposal:proposal.id,action:'dismiss'});else {await discardRepositoryProposal(hosted.store.adapter(c.workspace),proposal.id);queue.enqueue(c.id);}}else throw Error('Invalid review action.');
    queue.update(c.id,{proposals:status.proposals.filter(p=>p.id!==proposal.id)});res.json(view(queue.get(c.id)!));
  }));
  /** What the person is shown before choosing; `version` changes whenever either side does. */
  const conflictOf=async(c:RepositoryConnection,path:string)=>{
    const row=db.query('SELECT folder FROM repository_conflicts WHERE connection=? AND path=?').get(c.id,path) as {folder:string|null}|null;
    const cloud=await hosted.store.adapter(c.workspace).read(path);
    if(!row)return {path,resolved:true as const,text:cloud};
    const folder=row.folder;
    return {path,cloud,folder,version:digest(JSON.stringify([cloud,folder])),whole:!!mergeFile(path,baselineOf(c.id)[path]??null,cloud,folder,'cloud').whole};
  };
  router.get('/api/repositories/:id/conflicts',protect(async(req,res)=>{const {c}=owned(req);const seen=await conflictOf(c,String(req.query.path));res.status(seen.resolved?410:200).json(seen);}));
  router.post('/api/repositories/:id/conflicts',protect(async(req,res)=>{
    const {c}=owned(req),{path,choice,version}=req.body??{};
    if(typeof path!=='string'||(choice!=='cloud'&&choice!=='folder'))throw Error('Invalid conflict choice.');
    const seen=await conflictOf(c,path);
    // Something changed since the person looked: they choose again, between what is there now.
    if(seen.resolved)return res.status(410).json(seen);
    if(version!==seen.version)return res.status(409).json(seen);
    const merged=mergeFile(path,baselineOf(c.id)[path]??null,seen.cloud,seen.folder,choice);
    const cloud=await snapshot(c.workspace);
    if(path===MANIFEST_PATH&&merged.text!==null&&seen.cloud!==null)merged.text=keepListed(merged.text,seen.cloud,main=>Object.hasOwn(cloud,main));
    await writeBatch(hosted.store.adapter(c.workspace),[{path,text:merged.text,expected:seen.cloud}]);
    db.transaction(()=>{
      if(c.kind==='local'){
        if(path===MANIFEST_PATH&&merged.text!==null&&merged.text!==seen.folder)restore(c.id,merged.text,cloud,{});
        if(merged.text!==seen.folder)deliver(c.id,path,merged.text,seen.folder);else dropApplies(c.id,path);
      }
      setBaseline(c.id,path,seen.folder);
      db.query('INSERT OR REPLACE INTO repository_discarded(connection,path,kept,lost,created) VALUES (?,?,?,?,?)').run(c.id,path,merged.text,choice==='cloud'?seen.folder:seen.cloud,now());
      db.query('DELETE FROM repository_conflicts WHERE connection=? AND path=?').run(c.id,path);
    })();
    await relist(c,path,merged.text);
    notify(c.workspace,[path]);if(c.kind==='github')queue.enqueue(c.id);res.json(view(queue.get(c.id)!));
  }));
  /** Swaps the version in use with the one set aside, unless the file changed since. */
  router.post('/api/repositories/:id/conflicts/undo',protect(async(req,res)=>{
    const {c}=owned(req),path=req.body?.path;
    const row=typeof path==='string'?db.query('SELECT kept,lost FROM repository_discarded WHERE connection=? AND path=?').get(c.id,path) as {kept:string|null;lost:string|null}|null:null;
    if(!row)throw Object.assign(Error('Nothing to undo.'),{status:404});
    const storage=hosted.store.adapter(c.workspace);
    if(await storage.read(path)!==row.kept)return res.status(409).json({error:'The file changed after that choice.'});
    await writeBatch(storage,[{path,text:row.lost,expected:row.kept}]);
    db.transaction(()=>{if(c.kind==='local'){const waiting=applies(c.id,path).at(-1);deliver(c.id,path,row.lost,waiting?waiting.expected:row.kept);}db.query('UPDATE repository_discarded SET kept=?,lost=?,created=? WHERE connection=? AND path=?').run(row.lost,row.kept,now(),c.id,path);})();
    await relist(c,path,row.lost);
    notify(c.workspace,[path]);if(c.kind==='github')queue.enqueue(c.id);res.json(view(queue.get(c.id)!));
  }));
  router.post('/api/repositories/:id/disconnect',protect((req,res)=>{const {c}=owned(req);queue.remove(c.id);db.query('DELETE FROM repository_conflicts WHERE connection=?').run(c.id);db.query('DELETE FROM repository_baseline WHERE connection=?').run(c.id);db.query('DELETE FROM repository_replies WHERE connection=?').run(c.id);res.json({ok:true});}));
  router.get('/api/repositories/:id/archive',protect((req,res)=>{const {c}=owned(req),row=db.query('SELECT files FROM repository_archives WHERE workspace=?').get(c.workspace) as {files:string}|null;res.json({files:row?JSON.parse(row.files):{}});}));
  router.post('/api/repositories/webhook',protect((req,res)=>{
    if(!options.repositoryWebhookSecret || !Buffer.isBuffer(req.body))throw Error('Webhook is unavailable.');
    const supplied=req.header('x-hub-signature-256')??'', expected='sha256='+createHmac('sha256',options.repositoryWebhookSecret).update(req.body).digest('hex');
    if(supplied.length!==expected.length||!timingSafeEqual(Buffer.from(supplied),Buffer.from(expected)))return res.sendStatus(403);
    const delivery=req.header('x-github-delivery');if(!delivery||delivery.length>200)throw Error('Invalid webhook delivery.');
    if(db.query('SELECT 1 FROM repository_webhooks WHERE id=?').get(delivery))return res.json({ok:true});
    const body=JSON.parse(req.body.toString('utf8'));db.query('INSERT INTO repository_webhooks(id,created) VALUES (?,?)').run(delivery,now());
    for(const c of queue.list())if(c.kind==='github'){const data=JSON.parse(c.data);if(data.repoId===body.repository?.id && (body.ref===`refs/heads/${data.branch}`||body.pull_request?.head?.ref===data.branch))queue.enqueue(c.id);}res.json({ok:true});
  }));

  let stopping=false, activeJobs=0;
  let projecting=false;
  const notify = (workspace: string,paths:string[]=['strukt.json']) => { projecting=true; try { for(const path of paths)hosted.notify(workspace,path); } finally { projecting=false; } };
  async function runNext() {
    if(stopping || activeJobs>=2)return false;
    const job=queue.claim();if(!job)return false;
    const c=queue.get(job.connection);if(!c)return false; activeJobs++;
    const renew=setInterval(()=>queue.renew(job.id),60_000);renew.unref();
    try{
      if(auth.accounts.get(c.owner)?.session_version!==c.version)throw Error('Repository authorization was revoked.');
      const data=JSON.parse(c.data),token=await tokenFor(c.owner),api=githubApi(token,fetcher);
      const info=await api<{id?:number;full_name?:string;permissions?:{push?:boolean};archived?:boolean;disabled?:boolean}>(`/repos/${data.repo}`);
      if(data.repoId&&info.id&&info.id!==data.repoId)throw problemError('not_found',PROBLEMS.not_found);
      // GitHub redirects a renamed repository: keep publishing to the same one under its new name.
      const renamedFrom=info.full_name&&info.full_name.toLowerCase()!==data.repo.toLowerCase()?data.repo:null;
      if(renamedFrom){data.repo=info.full_name;data.renamedFrom=renamedFrom;patchData(c.id,{repo:data.repo,renamedFrom});}
      for(const problem of ['archived','disabled'] as const)if(info[problem])throw problemError(problem,PROBLEMS[problem]);
      if(info.permissions&&!info.permissions.push)throw problemError('permission',PROBLEMS.permission);
      const source=await githubSnapshot(token,data.repo,data.branch,fetcher).catch(error=>{throw error instanceof GithubHttpError&&error.status===404?problemError('branch_missing',PROBLEMS.branch_missing):error;});
      const pull=await refreshPull(api,queue.get(c.id)!);
      // A finished PR's branch is not merged into again: a new one starts from the base.
      let finished=pull&&pull.branch===data.workBranch&&pull.state!=='open'?pull.state:null;
      if(!finished)try{
        await api(`/repos/${data.repo}/git/ref/heads/${encodeURIComponent(data.workBranch)}`);
        await api(`/repos/${data.repo}/merges`,{method:'POST',body:JSON.stringify({base:data.workBranch,head:source.sha,commit_message:'chore(arch): follows source revision'})});
      }catch(error){
        if(error instanceof GithubHttpError&&error.status===409&&githubProblem(error)!=='protected')throw problemError('conflict','Source and architecture branches conflict.');
        if(!(error instanceof GithubHttpError&&error.status===404))throw error;
        // The work branch was deleted under an open PR.
        if(pull?.branch===data.workBranch)finished='closed';
      }
      const target=await openGithubWorkspace({token,repo:data.repo,userId:0,baseBranch:data.branch,workBranch:data.workBranch,fetch:fetcher,describeUpdates:true,beforeCommit:async()=>{if(!queue.get(c.id))throw Error('Repository disconnected before publication.');const current=await api<{object:{sha:string}}>(`/repos/${data.repo}/git/ref/heads/${encodeURIComponent(data.branch)}`);if(current.object.sha!==source.sha)throw transient('Source revision changed during analysis.');if(auth.accounts.get(c.owner)?.session_version!==c.version)throw Error('Authorization revoked.');}});
      // It was closed or merged between the two looks.
      if(!finished&&pull?.branch===data.workBranch&&target.branch!==data.workBranch)finished=(await refreshPull(api,queue.get(c.id)!))?.state==='merged'?'merged':'closed';
      const read=async(files:{list():Promise<string[]>;read(path:string):Promise<string|null>})=>Object.fromEntries(await Promise.all((await files.list()).map(async path=>[path,await files.read(path)] as const))) as Record<string,string>;
      const storage=hosted.store.adapter(c.workspace),cloud=await snapshot(c.workspace),remote=await read(target),saved=baselineOf(c.id);
      // What the cloud and GitHub last had equal. A PR closed without merging never reached the base branch,
      // so there it is the base branch as the cloud last read it.
      const lastMain=data.mainSha??JSON.parse(c.status).analyzedRevision;
      const base=finished!=='closed'?saved:lastMain?await read(await openGithubWorkspace({token,repo:data.repo,userId:0,fetch:fetcher,snapshot:lastMain})):{};
      const ours={...cloud};
      // Connecting: a repository that already has an architecture keeps its name; otherwise the workspace's name stays.
      if(!data.mainSha&&!Object.keys(saved).length&&ours['strukt.json']){
        const mine=JSON.parse(ours['strukt.json']),theirs=remote['strukt.json']?JSON.parse(remote['strukt.json']).name:mine.name===DEFAULT_WORKSPACE_NAME?data.repo.split('/')[1]:mine.name;
        if(theirs!==mine.name)ours['strukt.json']=JSON.stringify({...mine,name:theirs},null,2)+'\n';
      }
      // What earlier attempts committed but never confirmed: finding it on GitHub is not someone else's change.
      const sent=(data.sent??{}) as Record<string,string[]>,mark=(text:string|null)=>text===null?'':digest(text);
      const paths=[...new Set([...Object.keys(cloud),...Object.keys(base),...Object.keys(remote)])],merged:Record<string,string>={},clashes:string[]=[],budget={cells:40_000_000};
      for(const path of paths){
        const mine=own(ours,path),theirs=own(remote,path);
        const before=!finished&&Object.hasOwn(sent,path)&&sent[path]!.includes(mark(theirs))?theirs:own(base,path);
        let text=mine;
        if(mine!==theirs){
          if(mine===before||(generated(path)&&theirs!==before))text=theirs;
          else if(theirs!==before&&!generated(path)){const both=mergeFile(path,before,mine,theirs,'cloud',budget);if(both.conflict)clashes.push(path);else text=both.text;}
        }
        if(text!==null)merged[path]=text;
      }
      const adapter=createMemoryAdapter(merged), analyzer=await analyzerFor(c.owner);
      const result=await withAccessPlan(auth.beta.accountPlan(c.owner),()=>new RepositoryEngine(source,adapter,analyzer).run({name:data.repo.split('/')[1],locale:repositoryLocale(data.locale),
        // "Ready" is only said once the architecture is in the workspace, after the writes below.
        progress:({persistedRevision:_,problem:__,...s})=>{if(!['ready','paused','review'].includes(s.phase))queue.update(c.id,s);}}));
      if(data.renamedFrom)result.status.pending.push(`The repository was renamed on GitHub to ${data.repo}. Publication continues there.`);
      const instructions=target.syncAgentInstructions();
      if(instructions.conflicts.length){result.status.pending.push('Agent instructions need review: '+instructions.conflicts.join(', '));result.status.phase='review';}
      const latest=await snapshot(c.workspace);if(JSON.stringify(latest)!==JSON.stringify(cloud))throw transient('Editor changed during analysis. Retry against the new revision.','edit');
      // A clashing file stays as each side has it until the person chooses.
      const files=Object.fromEntries([...adapter.files]),toCloud={...files},toGithub={...files};
      for(const path of clashes)for(const [out,side] of [[toCloud,cloud],[toGithub,remote]] as const){if(Object.hasOwn(side,path))out[path]=side[path]!;else delete out[path];}
      const agreed=(now:Record<string,string>)=>{
        db.query('DELETE FROM repository_baseline WHERE connection=?').run(c.id);
        for(const path of new Set([...paths,...Object.keys(now)])){const text=own(clashes.includes(path)?base:now,path);if(text!==null)setBaseline(c.id,path,text);}
      };
      // First the cloud receives what came from GitHub, so that nothing is published that the cloud does not have.
      const mutations=[...new Set([...Object.keys(toCloud),...Object.keys(cloud)])].filter(path=>toCloud[path]!==cloud[path]).map(path=>({path,text:toCloud[path]??null,expected:cloud[path]??null}));
      await withAccessPlan(auth.beta.accountPlan(c.owner),()=>writeBatch(storage,mutations)).catch(error=>{throw error instanceof StorageConflict?transient(error.message,'edit'):error;});
      db.transaction(()=>{
        agreed(remote);
        db.query('DELETE FROM repository_conflicts WHERE connection=?').run(c.id);
        for(const path of clashes)db.query('INSERT INTO repository_conflicts(connection,path,folder) VALUES (?,?,?)').run(c.id,path,own(remote,path));
      })();
      // `updatedWorkspace` tells open tabs to read the workspace again, even if publishing fails below.
      if(mutations.some(change=>!change.path.startsWith('context/')))queue.update(c.id,{updatedWorkspace:job.id});
      notify(c.workspace,mutations.map(change=>change.path));
      for(const [path,text] of Object.entries(toGithub))await target.write(path,text);
      for(const path of await target.list())if(!Object.hasOwn(toGithub,path))await target.remove(path);
      // Remembered before writing: a lost answer or a failed PR must find its own commit and branch next time.
      const published=[...new Set([...Object.keys(toGithub),...Object.keys(remote)])].filter(path=>toGithub[path]!==remote[path]);
      for(const path of published)sent[path]=[...new Set([...(sent[path]??[]),mark(own(toGithub,path))])].slice(-5);
      patchData(c.id,{sent,mainSha:source.sha,workBranch:target.branch});
      const before=target.commit,pullRequest=await target.flush();
      if(!queue.get(c.id))throw Error('Repository was disconnected during synchronization.');
      // A PR merged or closed while this run wrote does not have the commit: publish it again in a new one.
      if(pullRequest&&target.commit!==before){
        const after=await api<{state?:string;head?:{sha?:string}}>(`/repos/${data.repo}/pulls/${pullRequest.split('/').at(-1)}`);
        if(after.state==='closed'&&after.head?.sha!==target.commit)throw transient('The pull request was finished during publication.');
      }
      db.transaction(()=>agreed(toGithub))();
      patchData(c.id,{failures:0,busy:undefined,retryAt:undefined,sent:undefined,...(pullRequest?{pullRequest,pr:{url:pullRequest,state:pull?.url===pullRequest?pull.state:'open',branch:target.branch}}:{})});
      queue.update(c.id,{...result.status,id:c.id,...(clashes.length?{phase:'conflict' as const}:{}),persistedRevision:target.commit,error:undefined,problem:result.status.problem??undefined});
      queue.finish(job.id,'done');
    }catch(error){queue.finish(job.id,'failed');failed(c.id,/^Repository changed during analysis/.test((error as Error)?.message)?transient((error as Error).message):error);
      const left=queue.get(c.id);
      if(left&&githubProblem(error)==='protected')try{patchData(c.id,{blocked:await protection(githubApi(await tokenFor(c.owner),fetcher),JSON.parse(left.data))});}catch{/* The first check then tries once more. */}
    }
    finally{clearInterval(renew);activeJobs--;}return true;
  }
  let lastReconcile=0;
  const checkAll=async()=>{
    for(const c of queue.list()){
      if(c.kind!=='github'||queue.pending(c.id))continue;
      const data=JSON.parse(c.data),status=JSON.parse(c.status);
      if(data.retryAt){
        if(now()<data.retryAt)continue;
        if(status.problem&&await stillStopped(c,data,status.problem))patchData(c.id,{failures:data.failures+1,retryAt:now()+retryDelay(data.failures+1)});
        else queue.enqueue(c.id);
        continue;
      }
      try{
        const token=await tokenFor(c.owner),api=githubApi(token,fetcher);
        const ref=await api<{object:{sha:string}}>(`/repos/${data.repo}/git/ref/heads/${encodeURIComponent(data.branch)}`);
        await refreshPull(api,c);
        if(ref.object.sha!==status.analyzedRevision)queue.enqueue(c.id);
      }catch{queue.enqueue(c.id);} // The job finds out what is wrong and says it.
    }
  };
  const tick=async()=>{if(now()-lastReconcile>60_000){lastReconcile=now();await checkAll();}await runNext();};
  const timer=options.repositoryWorker?setInterval(()=>void tick().catch(()=>{}),1000):undefined;timer?.unref();
  /** Connections of this account whose advanced MCP token still works (`/mcp/repositories/:id`). */
  const tokenConnections=(owner:number)=>queue.list().filter(c=>c.owner===owner&&!!JSON.parse(c.data).mcp&&auth.accounts.get(owner)?.session_version===c.version);
  const agentTokens=(owner:number)=>tokenConnections(owner).map(c=>{const data=JSON.parse(c.data);return {id:`repository:${c.id}`,name:'Token MCP (avançado)',target:c.workspace,cloud:true,readOnly:false,repositoryToken:true,authorizedAt:(data.mcpAt??null) as number|null,usedAt:(data.mcpUsedAt??null) as number|null};});
  const revokeAgentToken=(owner:number,id:string)=>{
    const c=tokenConnections(owner).find(c=>`repository:${c.id}`===id);if(!c)return false;
    patchData(c.id,{mcp:null,mcpAt:null,mcpUsedAt:null});return true;
  };
  return {router,queue,runNext,checkAll,issuePairing,agentTokens,revokeAgentToken,connectorAccount,close(){stopping=true;clearInterval(timer);},async drained(){while(activeJobs)await new Promise(done=>setTimeout(done,100));},changed(workspace:string,path:string){if(projecting)return;const c=queue.forWorkspace(workspace);if(!c||path.startsWith('context/'))return;if(c.kind==='github')queue.enqueue(c.id);else if(!conflicts(c.id).includes(path))void (async()=>{const storage=hosted.store.adapter(workspace);const baseline=db.query('SELECT text FROM repository_baseline WHERE connection=? AND path=?').get(c.id,path) as {text:string}|null;const prior=queue.commands(c.id).flatMap(command=>{const data=JSON.parse(command.data);return data.type==='apply'?(data.changes as {path:string;text:string|null}[]):[];}).filter(change=>change.path===path).at(-1);queue.command(c.id,{type:'apply',changes:[{path,text:await storage.read(path),expected:prior?prior.text:baseline?.text??null}]});})().catch(()=>queue.update(c.id,{phase:'error'}));}};
}
