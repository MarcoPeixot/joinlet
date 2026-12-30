import { serve, file } from 'bun';
import { watch } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app';
import { createRepositoryService, chooseRepositoryFolder } from './repositories';
import { localRepositoryAi } from './localRepositoryAi';
import { createFsAdapter } from '@strukt/workspace/fs';
import { writeBatch } from '@strukt/workspace/repository-transaction';
import type { RepositoryAnalyzer, RepositoryStatus } from '@strukt/workspace/repository-contracts';
import { RepositoryProviderNotConfigured, repositoryLocale } from '@strukt/workspace/repository-contracts';
import { loadConnectorCredentials, saveConnectorCredentials, saveConnectorStatus, type ConnectorCredentials, type ConnectorStatus } from './connectorCredentials';
import { authorizeInBrowser, openInBrowser } from './connectorAuthorize';
import { BUSY_STATUSES, createGivenUp, retryWhileBusy } from './connectorRetry';

interface Io { out(text: string): void; err(text: string): void }
/** The local editor, no account (`joinlet open`). */
export async function openEditor(options: { dir?: string; io: Io }) {
  const { settings }=await localRepositoryAi();
  const directory=options.dir ?? await chooseRepositoryFolder();
  let root:string|null=null;
  const origins: string[] = [];
  const app=createApp({settings,allowedOrigins:origins,selectedRepo:{get:()=>root,set:async value=>{root=value;}}});
  const dist=process.env.JOINLET_WEB_DIST || (/joinlet(?:\.exe)?$/.test(process.execPath)?join(dirname(process.execPath),'web'):fileURLToPath(new URL('../../web/dist/',import.meta.url)));
  const server=serve({hostname:'127.0.0.1',port:0,fetch:async request=>{
    const url=new URL(request.url);
    if(url.pathname.startsWith('/api/')||url.pathname.startsWith('/mcp'))return app.fetch(request);
    const path=resolve(dist,'.'+(url.pathname==='/'||url.pathname==='/app/'?'/app/index.html':url.pathname));
    if(!path.startsWith(resolve(dist)+sep))return new Response('Not found',{status:404});
    const asset=file(path);return await asset.exists()?new Response(asset):new Response('Build the Joinlet editor with bun run build.',{status:404});
  }});
  const origin=`http://127.0.0.1:${server.port}`;
  origins.push(origin, `http://localhost:${server.port}`);
  let connection: string | undefined;
  if(directory){
    const response=await app.request('/api/repositories',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({dir:directory,locale:repositoryLocale(Intl.DateTimeFormat().resolvedOptions().locale)})});
    const job=await response.json() as {id:string;error?:string};
    if(!response.ok)throw Error(job.error);
    connection=job.id;
    options.io.out(`Joinlet preparing repository: ${job.id}`);
  }
  const editorUrl=`${origin}/app/${connection?'?connection='+encodeURIComponent(connection):''}`;
  options.io.out(`Joinlet editor: ${editorUrl}`);
  openInBrowser(editorUrl);
  await new Promise<void>(done=>{const stop=()=>{server.stop(true);done();};process.once('SIGINT',stop);process.once('SIGTERM',stop);});
}

/** Keeps `directory` and one Cloud workspace in sync while the process runs (`joinlet connect`). */
export async function connectCloud(cloud:string,pair:string|undefined,directory:string|null,io:Io) {
  const origin=new URL(cloud);
  if(origin.origin!==cloud.replace(/\/$/,'')|| (origin.protocol!=='https:' && !(process.env.NODE_ENV!=='production'&&origin.protocol==='http:'&&['localhost','127.0.0.1'].includes(origin.hostname))))throw Error('Choose an HTTPS Joinlet origin.');
  const claim=async(body:{code:string;verifier?:string}):Promise<ConnectorCredentials>=>{
    const response=await fetch(`${origin.origin}/api/repository-connector/claim`,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok)throw Error('Pairing was refused or expired.'); return await response.json() as ConnectorCredentials;
  };
  // A saved connection the server no longer accepts is authorized again; being offline is not a reason to.
  const revoked=async(saved:ConnectorCredentials)=>{
    const response=await fetch(`${origin.origin}/api/repository-connector/poll`,{method:'POST',redirect:'error',headers:{'content-type':'application/json',authorization:`Bearer ${saved.token}`},body:'{}',signal:AbortSignal.timeout(15_000)}).catch(()=>null);
    return response?.status===401||response?.status===403;
  };
  let credentials:ConnectorCredentials;
  if(pair)credentials=await claim({code:pair});
  else {
    const saved=await loadConnectorCredentials(origin.origin,directory).catch(error=>{if(String(error).includes('several workspaces'))throw error;return null;});
    if(saved&&!await revoked(saved))credentials=saved;
    else {
      if(!directory)throw Error('Rode joinlet connect na pasta do projeto, ou informe --dir <pasta>.');
      // A server without the page answers anything but 400 to a request with no parameters: say so instead of waiting.
      const page=await fetch(`${origin.origin}/connect`,{redirect:'manual',signal:AbortSignal.timeout(15_000)});
      if(page.status!==400)throw Error(`${origin.origin} ainda não autoriza pelo navegador. Gere um código no painel do workspace e use --cloud-url ${origin.origin} --pair <código>.`);
      const locale=repositoryLocale(Intl.DateTimeFormat().resolvedOptions().locale);
      credentials=await claim(await authorizeInBrowser(origin.origin,{name:basename(directory),locale},io));
    }
  }
  const saveCredentials=()=>saveConnectorCredentials(origin.origin,credentials);
  await saveCredentials();
  directory=directory??credentials.root??await chooseRepositoryFolder();
  const stopping=new AbortController();
  class GaveUp extends Error {}
  let stopped=false, current:string|null=null, lastStatus:RepositoryStatus|null=null, archStop:(()=>void)|undefined;
  const post=async(path:string,body:unknown)=>{
    const text=JSON.stringify(body);
    const response=await retryWhileBusy(()=>fetch(origin.origin+path,{method:'POST',redirect:'error',headers:{'content-type':'application/json',authorization:`Bearer ${credentials.token}`},body:text,signal:AbortSignal.timeout(240_000)}),stopping.signal,seconds=>{
      const message=`O Joinlet está ocupado; o envio será repetido em ${seconds} s. / Joinlet is busy; sending again in ${seconds} s.`;
      io.err(message);void report({error:message});
    });
    if(response.status===401||response.status===403){stopped=true;throw Error('Connector authorization was revoked.');}
    if(response.status===409 && path==='/api/repository-connector/analyze')throw new RepositoryProviderNotConfigured();
    if(BUSY_STATUSES.includes(response.status)&&!stopped)throw new GaveUp(response.status===408
      ?'O envio não terminou a tempo depois de várias tentativas: confira a conexão. Nada foi perdido; o conector tenta de novo sozinho. / The upload did not finish in time after several tries: check the connection. Nothing was lost; the connector tries again by itself.'
      :response.status===503
      ?'O Joinlet está reiniciando ou fora do ar. Nada foi perdido; o conector tenta de novo sozinho. / Joinlet is restarting or unavailable. Nothing was lost; the connector tries again by itself.'
      :'O Joinlet recusou o pedido várias vezes (429): confira a cota do provedor de IA. Nada foi perdido; o conector tenta de novo sozinho. / Joinlet refused the request several times (429): check the AI provider quota. Nothing was lost; the connector tries again by itself.');
    if(!response.ok)throw Error(`Joinlet connector request failed (${response.status}).`);
    return response.json();
  };
  const analyzer:RepositoryAnalyzer={overview:true,analyze:input=>post('/api/repository-connector/analyze',input)};
  let state:ConnectorStatus={seenAt:0},reporting:Promise<void>=Promise.resolve();
  const report=(patch:Partial<ConnectorStatus>)=>{reporting=reporting.then(()=>{state={...state,...patch};return saveConnectorStatus(origin.origin,credentials.id,state);}).catch(()=>{});return reporting;};
  const service=createRepositoryService(()=>analyzer), uploaded=new Map<string,string>();
  let uploading:Promise<void>=Promise.resolve();
  const upload=(ack?:string)=>{
    uploading=uploading.catch(()=>{}).then(async()=>{
      if(!current||!lastStatus)return;
      const storage=createFsAdapter(join(current,'.arch')),files:Record<string,string|null>={};
      const stable=lastStatus.persistedRevision && ['ready','review','paused'].includes(lastStatus.phase);
      const paths=stable?await storage.list():[];
      for(const path of paths){const text=await storage.read(path);if(text!==null&&uploaded.get(path)!==text)files[path]=text;}
      if(stable)for(const path of uploaded.keys())if(!paths.includes(path))files[path]=null;
      const sending=JSON.stringify([lastStatus.phase,files]);
      if(givenUp.holds(sending))return;
      await post('/api/repository-connector/update',{status:lastStatus,files,ack}).catch(error=>{if(!stopped&&(error instanceof GaveUp||givenUp.active))givenUp.failed(sending);throw error;});
      givenUp.clear();
      for(const[path,text]of Object.entries(files)){if(text===null)uploaded.delete(path);else uploaded.set(path,text);}
      await report({seenAt:Date.now(),phase:lastStatus.phase,pending:lastStatus.pending,proposals:lastStatus.proposals?.length??0,error:undefined,...(stable?{syncedAt:Date.now()}:{})});
    });
    return uploading;
  };
  let uploadTimer:ReturnType<typeof setTimeout>|undefined;
  const scheduleUpload=()=>{if(!uploadTimer)uploadTimer=setTimeout(()=>{uploadTimer=undefined;void upload().catch(error=>io.err(String(error)));},250);};
  const givenUp=createGivenUp(scheduleUpload);
  const select=async(dir:string)=>{
    if(current)for(const job of service.list())service.disconnect(job.id);
    archStop?.();uploaded.clear();current=resolve(dir);credentials.root=current;await saveCredentials();
    const job=await service.connect(current,repositoryLocale(credentials.locale ?? Intl.DateTimeFormat().resolvedOptions().locale));
    service.subscribe(job.id,status=>{lastStatus=status;scheduleUpload();});
    let timer:ReturnType<typeof setTimeout>;
    const watcher=watch(current,{recursive:true},(_event,path)=>{if(String(path??'').replaceAll('\\','/').startsWith('.arch/')){clearTimeout(timer);timer=setTimeout(()=>void upload().catch(error=>io.err(String(error))),1000);}});
    archStop=()=>{watcher.close();clearTimeout(timer);};
  };
  if(directory)await select(directory);
  io.out(`Joinlet conectado a ${credentials.workspaceName?`"${credentials.workspaceName}" em `:''}${origin.origin}. Deixe este processo rodando; "joinlet status" mostra o andamento.`);
  await report({seenAt:Date.now()});
  const stop=()=>{stopped=true;stopping.abort();clearTimeout(uploadTimer);givenUp.clear();service.close();archStop?.();};process.once('SIGINT',stop);process.once('SIGTERM',stop);
  try{
    while(!stopped){
      try{
        const result=await post('/api/repository-connector/poll',{}) as {analysisIdentity?:string;commands:Array<{id:string;type:string;proposal?:string;action?:string;path?:string;options?:{prefix?:string;offset?:number;limit?:number};start?:number;count?:number;revision?:string;changes?:{path:string;text:string|null;expected:string|null}[]}>};
        if(Date.now()-state.seenAt>10_000||(state.error&&!givenUp.active))await report({seenAt:Date.now(),...(givenUp.active?{}:{error:undefined})});
        if(result.analysisIdentity)analyzer.identity=result.analysisIdentity;
        for(const command of result.commands){
          if(['source_context','source_revision','source_list','source_page'].includes(command.type)){
            const job=service.list()[0];let result:unknown;
            try{if(!job)throw Error('Choose a folder first.');result=command.type==='source_context'?await service.sourceContext(job.id):command.type==='source_revision'?await service.sourceRevision(job.id):command.type==='source_list'?await service.sourceList(job.id,command.options??{}):await service.sourcePage(job.id,command.path??'',command.start,command.count,command.revision);}catch(error){result={error:String(error)};}
            await post('/api/repository-connector/reply',{id:command.id,result});continue;
          }
          if(command.type==='source_read'){const job=service.list()[0];await post('/api/repository-connector/reply',{id:command.id,result:job&&command.path?await service.readSource(job.id,command.path):null});continue;}
          if(command.type==='inspect'){const job=service.list()[0];await post('/api/repository-connector/reply',{id:command.id,result:job?await service.inspect(job.id):{error:'Choose a folder first.'}});continue;}
          if(command.type==='pick'){const path=await chooseRepositoryFolder();if(path)await select(path);}
          else if(command.type==='review'&&command.proposal){const job=service.list()[0];if(job)await service.review(job.id,command.proposal,command.action??'apply');}
          else if(command.type==='sync'){const job=service.list()[0];if(job)service.sync(job.id);}
          else if(command.type==='apply'&&current&&command.changes){const storage=createFsAdapter(join(current,'.arch'));const changes=[];for(const change of command.changes)if(await storage.read(change.path)!==change.text)changes.push(change);await writeBatch(storage,changes);}
          if(current&&lastStatus)await upload(command.id);
          else await post('/api/repository-connector/update',{status:lastStatus??{phase:'folder'},ack:command.id});
        }
      }catch(error){io.err(String(error));await report({error:String(error)});}
      if(!stopped)await new Promise<void>(done=>setTimeout(done,1000));
    }
  }finally{stop();await report({seenAt:0});}
}
