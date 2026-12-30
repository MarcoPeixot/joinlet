import { serve, file } from 'bun';
import { existsSync, watch } from 'node:fs';
import { mkdir, readFile, writeFile, stat, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { say, NO_CODE } from './terminal';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app';
import { createRepositoryService, chooseRepositoryFolder } from './repositories';
import { localRepositoryAi } from './localRepositoryAi';
import { createFsAdapter } from '@strukt/workspace/fs';
import { digest, pendingList, renamedOut, scanArch, terminalLine, type ArchScan, type Sent } from './connectorScan';
import { writeBatch } from '@strukt/workspace/repository-transaction';
import type { RepositoryAnalyzer, RepositoryStatus } from '@strukt/workspace/repository-contracts';
import { REPOSITORY_STATE, RepositoryProviderNotConfigured, repositoryLocale } from '@strukt/workspace/repository-contracts';
import { loadConnectorCredentials, saveConnectorCredentials, saveConnectorStatus, readConnectorStatus, loadSentMemory, saveSentMemory, type ConnectorCredentials, type ConnectorStatus, type SentMemory } from './connectorCredentials';
import { authorizeInBrowser, openInBrowser } from './connectorAuthorize';
import { command } from '@strukt/workspace/repository-reader';
import { remoteIdentity } from '@strukt/workspace/repository-remote';
import { BUSY_STATUSES, createGivenUp, retryWhileBusy } from './connectorRetry';

interface Io { out(text: string): void; err(text: string): void }
/** The port each folder's editor used last: the same address keeps the open tab and the configured agent working. */
const portsFile=()=>join(process.env.STRUKT_CONFIG_DIR?.trim()||join(homedir(),'.config','strukt'),'editor-ports.json');
const savedPorts=async():Promise<Record<string,number>>=>{try{return JSON.parse(await readFile(portsFile(),'utf8'));}catch{return {};}};

/** The local editor, no account (`joinlet open`). */
export async function openEditor(options: { dir?: string; io: Io }) {
  const { settings }=await localRepositoryAi();
  const directory=options.dir ?? await chooseRepositoryFolder();
  let root:string|null=null;
  const origins: string[] = [];
  const app=createApp({settings,allowedOrigins:origins,selectedRepo:{get:()=>root,set:async value=>{root=value;}}});
  const dist=process.env.JOINLET_WEB_DIST || (/joinlet(?:\.exe)?$/.test(process.execPath)?join(dirname(process.execPath),'web'):fileURLToPath(new URL('../../web/dist/',import.meta.url)));
  const listen=(port:number)=>serve({hostname:'127.0.0.1',port,fetch:async request=>{
    const url=new URL(request.url);
    if(url.pathname.startsWith('/api/')||url.pathname.startsWith('/mcp'))return app.fetch(request);
    const path=resolve(dist,'.'+(url.pathname==='/'||url.pathname==='/app/'?'/app/index.html':url.pathname));
    if(!path.startsWith(resolve(dist)+sep))return new Response('Not found',{status:404});
    const asset=file(path);return await asset.exists()?new Response(asset):new Response('Build the Joinlet editor with bun run build.',{status:404});
  }});
  const key=directory?resolve(directory):'',ports=await savedPorts(),wanted=ports[key];
  let server:ReturnType<typeof listen>,busy:number|undefined;
  try{server=listen(wanted??0);}
  catch(error){if(!wanted||(error as NodeJS.ErrnoException).code!=='EADDRINUSE')throw error;busy=wanted;server=listen(0);}
  if(busy)options.io.err(say(`A porta ${busy}, usada por esta pasta, está ocupada (outro programa ou outro "joinlet open"). Abri em outro endereço. A aba antiga e o agente configurado usam a porta ${busy}: feche o que a ocupa e rode "joinlet open" de novo.`,
    `Port ${busy}, used by this folder, is taken (another program or another "joinlet open"). Opened on another address. The old tab and the configured agent use port ${busy}: close what holds it and run "joinlet open" again.`));
  else if(wanted===undefined){await mkdir(dirname(portsFile()),{recursive:true,mode:0o700});await writeFile(portsFile(),JSON.stringify({...await savedPorts(),[key]:server.port}),{mode:0o600}).catch(()=>{});}
  const origin=`http://127.0.0.1:${server.port}`;
  origins.push(origin, `http://localhost:${server.port}`);
  let connection: string | undefined;
  if(directory){
    const response=await app.request('/api/repositories',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({dir:directory,locale:repositoryLocale(Intl.DateTimeFormat().resolvedOptions().locale)})});
    const job=await response.json() as {id:string;error?:string};
    if(!response.ok)throw Error(job.error);
    connection=job.id;
    // The tab and the agent from before a restart keep working without opening the project again.
    const listed=await(await app.request('/api/repositories')).json() as {connections:{id:string;root:string}[]};
    root=listed.connections.find(c=>c.id===job.id)?.root??null;
    let warned=false;
    const check=setInterval(async()=>{const status=await(await app.request(`/api/repositories/${job.id}`)).json() as RepositoryStatus;if(status.problem==='no_code'&&!warned){warned=true;options.io.out(NO_CODE());}if(status.persistedRevision)clearInterval(check);},500);
    check.unref?.();
    options.io.out(`Joinlet preparing repository: ${job.id}`);
  }
  const query=new URLSearchParams({...(connection?{connection}:{}),...(busy?{'busy-port':String(busy)}:{})}).toString();
  const editorUrl=`${origin}/app/${query?'?'+query:''}`;
  options.io.out(`Joinlet editor: ${editorUrl}`);
  openInBrowser(editorUrl);
  await new Promise<void>(done=>{const stop=()=>{server.stop(true);done();};process.once('SIGINT',stop);process.once('SIGTERM',stop);});
}

const alive=(pid:number)=>{try{process.kill(pid,0);return true;}catch{return false;}};

/** The commit and how many times HEAD has moved: a folder that left and came back to a commit did not stand still. */
const gitPosition=async(dir:string):Promise<{head:string|null;moves:number}>=>{
  const head=await command('git',['rev-parse','HEAD'],dir);
  if(head.code)return {head:null,moves:0};
  return {head:head.stdout.trim(),moves:Number((await command('git',['rev-list','--walk-reflogs','--count','HEAD'],dir)).stdout)||0};
};
/** Which `.arch` folder this is: one created again (wiped, generated anew, cloned over) is another, and says nothing about what was deleted. */
const archIdentity=async(root:string)=>{try{const info=await stat(join(root,'.arch'));return `${info.ino}:${info.birthtimeMs}`;}catch{return '';}};
/** Items Joinlet writes by itself: a `.arch` made again has them again, so they prove nothing survived. */
const generatedItems=async(dir:string):Promise<Set<string>>=>{
  try{
    const state=JSON.parse(await readFile(join(dir,'.arch',REPOSITORY_STATE),'utf8'));
    const docs=[state.document,...Object.values<{slug:string}>(state.knowledge?.documents??{})];
    return new Set([`diagrams/${state.diagram}.strukt.json`,...docs.map(doc=>`docs/${doc?.slug}.md`)]);
  }catch{return new Set();}
};
/**
 * The files sent before that the person deleted while the connector was off. With HEAD untouched (or without Git)
 * whatever is missing was deleted; on the same or a newer commit after moving, what the new commits or the working tree deleted. An older
 * commit or another branch deletes nothing: those files were never there. Every item of the person gone at once deletes nothing either:
 * that reads as a lost folder, whatever the cause.
 */
async function deletedWhileOff(dir:string,memory:SentMemory,scan:ArchScan,{head,moves}:{head:string|null;moves:number}):Promise<string[]> {
  const gone=memory.paths.filter(path=>!scan.isLeftOut(path)&&!existsSync(join(dir,'.arch',path)));
  const generated=await generatedItems(dir);
  const item=(path:string)=>/^(diagrams\/[^/]+\.strukt\.json$|docs\/|sketches\/)/.test(path)&&!generated.has(path);
  if(!gone.length||(gone.some(item)&&gone.filter(item).length===memory.paths.filter(item).length))return [];
  if(head===memory.head&&moves===memory.moves)return gone;
  const git=(...args:string[])=>command('git',['-c','core.quotepath=false',...args],dir);
  if(!head||!memory.head||(await git('merge-base','--is-ancestor',memory.head,head)).code)return [];
  const list=['--no-renames','--diff-filter=D','--name-only','--relative'];
  const removed=new Set([await git('log',...list,'--format=',`${memory.head}..${head}`,'--','.arch'),await git('diff',...list,head,'--','.arch')].flatMap(result=>result.stdout.split('\n')));
  return gone.filter(path=>removed.has('.arch/'+path));
}

const parses=(text:string)=>{try{JSON.parse(text);return true;}catch{return false;}};

/** Keeps `directory` and one Cloud workspace in sync while the process runs (`joinlet connect`). */
export async function connectCloud(cloud:string,pair:string|undefined,directory:string|null,io:Io) {
  const origin=new URL(cloud);
  if(origin.origin!==cloud.replace(/\/$/,'')|| (origin.protocol!=='https:' && !(process.env.NODE_ENV!=='production'&&origin.protocol==='http:'&&['localhost','127.0.0.1'].includes(origin.hostname))))throw Error(say('Use um endereço HTTPS do Joinlet, por exemplo https://joinlet.co.','Choose an HTTPS Joinlet origin, for example https://joinlet.co.'));
  const claim=async(body:{code:string;verifier?:string}):Promise<ConnectorCredentials>=>{
    const response=await fetch(`${origin.origin}/api/repository-connector/claim`,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok)throw Error(say('Código de pareamento recusado ou vencido. No Joinlet, gere outro em "Computador sem navegador: gerar código" e rode o comando com o código novo.','Pairing code refused or expired. In Joinlet, generate another one with "Computer without a browser: generate a code" and run the command with it.')); return await response.json() as ConnectorCredentials;
  };
  // A saved connection the server no longer accepts is authorized again; being offline is not a reason to.
  const revoked=async(saved:ConnectorCredentials)=>{
    const response=await fetch(`${origin.origin}/api/repository-connector/poll`,{method:'POST',redirect:'error',headers:{'content-type':'application/json',authorization:`Bearer ${saved.token}`},body:'{}',signal:AbortSignal.timeout(15_000)}).catch(()=>null);
    return response?.status===401||response?.status===403;
  };
  let credentials:ConnectorCredentials;
  if(pair)credentials=await claim({code:pair});
  else {
    const saved=await loadConnectorCredentials(origin.origin,directory).catch(error=>{if(String(error).match(/several workspaces|vários workspaces/))throw error;return null;});
    if(saved&&!await revoked(saved))credentials=saved;
    else {
      if(!directory)throw Error(say('Rode joinlet connect na pasta do projeto, ou informe --dir <pasta>.','Run joinlet connect in the project folder, or pass --dir <folder>.'));
      // A server without the page answers anything but 400 to a request with no parameters: say so instead of waiting.
      const page=await fetch(`${origin.origin}/connect`,{redirect:'manual',signal:AbortSignal.timeout(15_000)});
      if(page.status!==400)throw Error(say(`${origin.origin} ainda não autoriza pelo navegador. Gere um código no painel do workspace e use --cloud-url ${origin.origin} --pair <código>.`,`${origin.origin} does not authorize through the browser yet. Generate a code in the workspace panel and use --cloud-url ${origin.origin} --pair <code>.`));
      const locale=repositoryLocale(Intl.DateTimeFormat().resolvedOptions().locale);
      // Lets the page preselect the workspace drawn from this same repository, and never one that only shares a name.
      const remote=await remoteIdentity((await command('git',['config','--get','remote.origin.url'],directory)).stdout);
      credentials=await claim(await authorizeInBrowser(origin.origin,{name:basename(directory),locale,remote},io));
    }
  }
  const other=await readConnectorStatus(origin.origin,credentials.id);
  if(other?.pid&&other.pid!==process.pid&&Date.now()-other.seenAt<30_000&&alive(other.pid))throw Error(say(`O joinlet connect já está rodando para esta pasta (processo ${other.pid}). Use aquele terminal, ou encerre-o antes de abrir outro.`,`joinlet connect is already running for this folder (process ${other.pid}). Use that terminal, or stop it before starting another.`));
  const saveCredentials=()=>saveConnectorCredentials(origin.origin,credentials);
  await saveCredentials();
  directory=directory??credentials.root??await chooseRepositoryFolder();
  const stopping=new AbortController();
  class GaveUp extends Error {}
  let stopped=false, current:string|null=null, lastStatus:RepositoryStatus|null=null, archStop:(()=>void)|undefined;
  const post=async(path:string,body:unknown)=>{
    const text=JSON.stringify(body);
    const response=await retryWhileBusy(()=>fetch(origin.origin+path,{method:'POST',redirect:'error',headers:{'content-type':'application/json',authorization:`Bearer ${credentials.token}`},body:text,signal:AbortSignal.timeout(240_000)}),stopping.signal,seconds=>{
      const message=say(`O Joinlet está ocupado; o envio será repetido em ${seconds} s.`,`Joinlet is busy; sending again in ${seconds} s.`);
      io.err(message);void report({error:message});
    });
    if(response.status===401||response.status===403){stopped=true;throw Error(say('Este computador foi desconectado do Joinlet (por "Desconectar" ou troca de senha). Os arquivos continuam na pasta. Para reconectar, rode "joinlet connect" de novo nela.','This computer was disconnected from Joinlet ("Disconnect" or a password change). Your files stay in the folder. To reconnect, run "joinlet connect" in it again.'));}
    if(response.status===409 && path==='/api/repository-connector/analyze')throw new RepositoryProviderNotConfigured();
    if(BUSY_STATUSES.includes(response.status)&&!stopped)throw new GaveUp(response.status===408
      ?say('O envio não terminou a tempo depois de várias tentativas: confira a conexão. Nada foi perdido; o conector tenta de novo sozinho.','The upload did not finish in time after several tries: check the connection. Nothing was lost; the connector tries again by itself.')
      :response.status===503
      ?say('O Joinlet está reiniciando ou fora do ar. Nada foi perdido; o conector tenta de novo sozinho.','Joinlet is restarting or unavailable. Nothing was lost; the connector tries again by itself.')
      :say('O Joinlet recusou o pedido várias vezes (429): confira a cota do provedor de IA. Nada foi perdido; o conector tenta de novo sozinho.','Joinlet refused the request several times (429): check the AI provider quota. Nothing was lost; the connector tries again by itself.'));
    if(!response.ok)throw Error(say(`O Joinlet recusou o pedido do conector (${response.status}). Atualize o conector e rode o comando de novo.`,`Joinlet refused the connector request (${response.status}). Update the connector and run the command again.`));
    return response.json();
  };
  const analyzer:RepositoryAnalyzer={overview:true,analyze:input=>post('/api/repository-connector/analyze',input)};
  let state:ConnectorStatus={seenAt:0},reporting:Promise<void>=Promise.resolve();
  const report=(patch:Partial<ConnectorStatus>)=>{reporting=reporting.then(()=>{state={...state,...patch};return saveConnectorStatus(origin.origin,credentials.id,state);}).catch(()=>{});return reporting;};
  const service=createRepositoryService(()=>analyzer,{skipUnreadable:true}), uploaded=new Map<string,string>();
  let uploading:Promise<void>=Promise.resolve(), emptyWarned=false, missing=false, shown='';
  /** Loaded when a folder is selected and used by its first complete upload. */
  let remembered:SentMemory|null=null;
  let known=new Map<string,Sent>();
  /** Reported deleted since the last poll: a command fetched before that must not write them back. */
  const dropped=new Set<string>();
  /** Git appends to this file on every move of HEAD: looking at it costs no process while nothing happens. */
  let headLog:string|null=null, seenHeadLog='';
  const remember=async(root:string,at:{head:string|null;moves:number})=>{await saveSentMemory(origin.origin,credentials.id,{root,arch:await archIdentity(root),...at,paths:[...uploaded.keys()],seen:Object.fromEntries([...known].filter(([path])=>uploaded.has(path)))}).catch(()=>{});};
  /** A commit that touches no diagram uploads nothing, but the memory has to follow it. */
  const followCommit=()=>{uploading=uploading.catch(()=>{}).then(async()=>{
    if(!current||remembered||!uploaded.size||!headLog)return;
    const info=await stat(headLog).catch(()=>null),stamp=info?`${info.mtimeMs}:${info.size}`:'';
    if(stamp===seenHeadLog)return;
    seenHeadLog=stamp;
    // Missing files are for the upload to report first: the new commit alone must not hide them.
    if([...uploaded.keys()].every(path=>existsSync(join(current!,'.arch',path))))await remember(current,await gitPosition(current));
  });return uploading;};
  /** What the terminal was already told, so that each file is said once while nothing changes. */
  let said=new Set<string>(), leftOut:ArchScan['leftOut']=new Map(), leftOutSeen='', staysOut:ArchScan['isLeftOut']=()=>false;
  const tell=({leftOut:found,isLeftOut}:ArchScan)=>{
    const now=new Set<string>();
    for(const[path,reason]of found){const key=reason+' '+path;now.add(key);if(!said.has(key))io.err(terminalLine(path,reason));}
    said=now;leftOut=found;staysOut=isLeftOut;
  };
  /** Permission given back does not always reach the folder watcher: look at what stayed out. */
  const signature=async()=>(await Promise.all([...leftOut.keys()].map(path=>lstat(join(current!,'.arch',path)).then(info=>`${info.mode}:${info.size}:${info.mtimeMs}`,()=>'gone')))).join();
  /** `recheck`: files whose real state the Joinlet must learn now, missing ones included, to redo a write that failed. */
  const upload=(ack?:string,recheck:string[]=[])=>{
    uploading=uploading.catch(()=>{}).then(async()=>{
      // A folder that was moved lists no files: that must never read as "everything was deleted".
      if(!current||!lastStatus||!existsSync(current))return;
      const scan=await scanArch(join(current,'.arch')),files:Record<string,string|null>={};
      for(const[path,why]of await renamedOut(join(current,'.arch'),scan,new Set([...uploaded.keys(),...remembered?.paths??[]]),known,!!remembered))scan.leftOut.set(path,why);
      for(const[path,was]of known)was[0]=scan.inodes.get(path)??was[0];
      for(const[path,text]of scan.texts)known.set(path,[scan.inodes.get(path)!,digest(text)]);
      tell(scan);leftOutSeen=await signature();
      const stable=lastStatus.persistedRevision && ['ready','review','paused'].includes(lastStatus.phase);
      const at=stable?await gitPosition(current):{head:null,moves:0};
      // A .arch that was just generated says nothing about what the person deleted.
      // An analysis stopped by one bad file must not stop the others: what reads well goes, and nothing is deleted.
      const failed=lastStatus.phase==='error';
      const texts=stable?scan.texts:new Map(failed?[...scan.texts].filter(([path,text])=>!/\.(json|excalidraw)$/.test(path)||parses(text)):[]);
      if(stable&&remembered){
        // Sent before and left out now: still remembered, so that deleting it later is noticed.
        for(const path of remembered.paths)if(scan.isLeftOut(path)&&!uploaded.has(path))uploaded.set(path,'\0');
        if(!lastStatus.initialized)for(const path of await deletedWhileOff(current,remembered,scan,at))if(!texts.has(path))files[path]=null;
      }
      for(const[path,text]of texts)if(uploaded.get(path)!==text)files[path]=text;
      if(stable)for(const path of uploaded.keys())if(!texts.has(path)&&!scan.isLeftOut(path))files[path]=null;
      for(const path of recheck)if(!scan.isLeftOut(path))files[path]=scan.texts.get(path)??null;
      const pending=pendingList(scan.leftOut,lastStatus.pending??[]);
      // With the pending list, so that a file newly left out is told even after giving up on this upload.
      const sending=JSON.stringify([lastStatus.phase,files,pending]);
      if(givenUp.holds(sending))return;
      await post('/api/repository-connector/update',{status:{problem:null,...lastStatus,
        // The Joinlet merges the status: an error left out would stay on screen after the repair.
        ...(stable?{error:lastStatus.error??null}:{}),
        pending,
        // The system's own message says nothing to the person: the list below names the files.
        ...(failed&&scan.leftOut.size&&!lastStatus.error?.startsWith('Architecture needs repair')?{error:'A file left out of .arch stopped the diagram update.'}:{})},files,ack}).catch(error=>{if(!stopped&&(error instanceof GaveUp||givenUp.active))givenUp.failed(sending);throw error;});
      givenUp.clear();
      if(lastStatus.problem==='no_code'&&!emptyWarned){emptyWarned=true;io.out(NO_CODE());}
      for(const[path,text]of Object.entries(files)){if(text===null){uploaded.delete(path);dropped.add(path);}else uploaded.set(path,text);}
      if(stable){remembered=null;await remember(current,at);}
      await report({seenAt:Date.now(),phase:lastStatus.phase,pending:pendingList(scan.leftOut,lastStatus.pending??[]),proposals:lastStatus.proposals?.length??0,error:undefined,...(stable?{syncedAt:Date.now()}:{})});
    });
    return uploading;
  };
  let uploadTimer:ReturnType<typeof setTimeout>|undefined;
  const scheduleUpload=()=>{if(!uploadTimer)uploadTimer=setTimeout(()=>{uploadTimer=undefined;void upload().catch(error=>io.err(String(error)));},250);};
  const givenUp=createGivenUp(scheduleUpload);
  const select=async(dir:string)=>{
    if(current)for(const job of service.list())service.disconnect(job.id);
    archStop?.();uploaded.clear();known=new Map();leftOut=new Map();staysOut=()=>false;current=resolve(dir);credentials.root=current;await saveCredentials();
    const memory=await loadSentMemory(origin.origin,credentials.id);
    // Read before connecting, which creates a `.arch` when there is none.
    const arch=await archIdentity(current);
    remembered=arch&&memory?.root===current&&memory.arch===arch?memory:null;
    known=new Map(Object.entries(remembered?.seen??{}));
    const log=await command('git',['rev-parse','--git-path','logs/HEAD'],current);
    headLog=log.code?null:resolve(current,log.stdout.trim());seenHeadLog='';
    const job=await service.connect(current,repositoryLocale(credentials.locale ?? Intl.DateTimeFormat().resolvedOptions().locale));
    service.subscribe(job.id,status=>{lastStatus=status;scheduleUpload();});
    let timer:ReturnType<typeof setTimeout>;
    const watcher=watch(current,{recursive:true},(_event,path)=>{if(String(path??'').replaceAll('\\','/').startsWith('.arch/')){clearTimeout(timer);timer=setTimeout(()=>void upload().catch(error=>io.err(String(error))),1000);}});
    archStop=()=>{watcher.close();clearTimeout(timer);};
  };
  if(directory)await select(directory);
  io.out(`Joinlet conectado a ${credentials.workspaceName?`"${credentials.workspaceName}" em `:''}${origin.origin}. Deixe este processo rodando; "joinlet status" mostra o andamento.`);
  await report({seenAt:Date.now(),pid:process.pid});
  const stop=()=>{stopped=true;stopping.abort();clearTimeout(uploadTimer);givenUp.clear();service.close();archStop?.();};process.once('SIGINT',stop);process.once('SIGTERM',stop);
  try{
    while(!stopped){
      try{
        dropped.clear();
        const result=await post('/api/repository-connector/poll',{}) as {analysisIdentity?:string;commands:Array<{id:string;type:string;proposal?:string;action?:string;path?:string;options?:{prefix?:string;offset?:number;limit?:number};start?:number;count?:number;revision?:string;changes?:{path:string;text:string|null;expected:string|null}[]}>};
        if(Date.now()-state.seenAt>10_000||(state.error&&!givenUp.active))await report({seenAt:Date.now(),...(givenUp.active?{}:{error:undefined})});
        if(result.analysisIdentity)analyzer.identity=result.analysisIdentity;
        shown='';
        await followCommit();
        if(current&&leftOut.size&&await signature()!==leftOutSeen){const job=service.list()[0];if(job)service.sync(job.id);await upload();}
        if(current&&!existsSync(current)){
          if(!missing){
            const message=say(`A pasta ${current} foi movida ou apagada. A sincronização parou: devolva a pasta ao lugar, ou pare este comando (Ctrl+C) e rode "joinlet connect" na pasta nova.`,`The folder ${current} was moved or deleted. Synchronization stopped: put it back, or stop this command (Ctrl+C) and run "joinlet connect" in the new folder.`);
            io.err(message);
            await post('/api/repository-connector/update',{status:{...((lastStatus as RepositoryStatus|null)??{}),phase:'error',problem:'folder_missing'}});
            missing=true;
          }
          // Commands wait in the queue: writing now would recreate the old folder.
          result.commands=result.commands.filter(command=>command.type==='pick');
        }else if(missing){missing=false;await post('/api/repository-connector/update',{status:{...((lastStatus as RepositoryStatus|null)??{phase:'folder'}),problem:null}});const job=service.list()[0];if(current)await select(current);else if(job)service.sync(job.id);}
        const failed:string[]=[];let failure:unknown;
        for(const command of result.commands){
          // One command that fails must not hold back the ones behind it; it stays queued and is tried again.
          try{
          if(['source_context','source_revision','source_list','source_page'].includes(command.type)){
            const job=service.list()[0];let result:unknown;
            try{if(!job)throw Error(say('Escolha uma pasta primeiro.','Choose a folder first.'));result=command.type==='source_context'?await service.sourceContext(job.id):command.type==='source_revision'?await service.sourceRevision(job.id):command.type==='source_list'?await service.sourceList(job.id,command.options??{}):await service.sourcePage(job.id,command.path??'',command.start,command.count,command.revision);}catch(error){result={error:String(error)};}
            await post('/api/repository-connector/reply',{id:command.id,result});continue;
          }
          if(command.type==='source_read'){const job=service.list()[0];await post('/api/repository-connector/reply',{id:command.id,result:job&&command.path?await service.readSource(job.id,command.path):null});continue;}
          if(command.type==='inspect'){const job=service.list()[0];await post('/api/repository-connector/reply',{id:command.id,result:job?await service.inspect(job.id):{error:'Choose a folder first.'}});continue;}
          if(command.type==='pick'){const path=await chooseRepositoryFolder();if(path)await select(path);}
          else if(command.type==='review'&&command.proposal){const job=service.list()[0];if(job)await service.review(job.id,command.proposal,command.action??'apply');}
          else if(command.type==='sync'){const job=service.list()[0];if(job)service.sync(job.id);}
          // Writing over a file that stayed out would lose it, or fail: the command waits for the person.
          else if(command.type==='apply'&&command.changes?.some(change=>staysOut(change.path)||dropped.has(change.path)
            // Gone from the folder and the Joinlet not told yet: writing it now would undo the deletion.
            ||(current&&(uploaded.has(change.path)||remembered?.paths.includes(change.path))&&!existsSync(join(current,'.arch',change.path)))))continue;
          else if(command.type==='apply'&&current&&command.changes){const storage=createFsAdapter(join(current,'.arch'));const changes=[];for(const change of command.changes)if(await storage.read(change.path)!==change.text)changes.push(change);await writeBatch(storage,changes);}
          if(current&&lastStatus)await upload(command.id);
          else await post('/api/repository-connector/update',{status:lastStatus??{phase:'folder'},ack:command.id});
          }catch(error){if(stopped)throw error;failure=error;if(command.type==='apply')failed.push(...(command.changes??[]).map(change=>change.path));}
        }
        // The folder is not what the Joinlet expected (another branch, an edit, a removal): say what is there.
        if(failed.length&&current&&lastStatus)await upload(undefined,failed);
        else if(failure)throw failure;
      }catch(error){
        const message=error instanceof TypeError?say(`Sem conexão com ${origin.origin}; tentando de novo.`,`No connection to ${origin.origin}; trying again.`):error instanceof Error?error.message:String(error);
        if(message!==shown){shown=message;io.err(message);}
        await report({error:message});
      }
      if(!stopped)await new Promise<void>(done=>setTimeout(done,1000));
    }
  }finally{stop();await report({seenAt:0});}
}
