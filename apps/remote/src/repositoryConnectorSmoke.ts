import * as Y from 'yjs';
import {WebSocket} from 'ws';
import {COLLAB_UPDATE,collaborationPacket} from '@strukt/workspace/collaboration';
import {createRemoteCollaboration} from './collaboration';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp,mkdir,writeFile,readFile,rm,rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { RepositoryEngine } from '@strukt/workspace/repository';
import { localReader } from '@strukt/workspace/repository-reader';
import { remoteIdentity } from '@strukt/workspace/repository-remote';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRemoteApp } from './app';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/** Another `joinlet connect` on the same folder, run to its end. */
const run=(args:string[])=>new Promise<{code:number|null;text:string}>(done=>{const other=spawn(process.env.JOINLET_CONNECTOR_EXECUTABLE??'bun',[...(process.env.JOINLET_CONNECTOR_EXECUTABLE?[]:['apps/cli/src/main.ts']),...args],{cwd:new URL('../../../',import.meta.url).pathname,env:{...process.env,NODE_ENV:'test',LANG:'pt_BR.UTF-8',LC_ALL:'',STRUKT_CONFIG_DIR:config},stdio:['ignore','pipe','pipe']});let text='';for(const stream of [other.stdout!,other.stderr!])stream.on('data',chunk=>{text+=String(chunk);});const timer=setTimeout(()=>other.kill('SIGKILL'),10_000);other.once('exit',code=>{clearTimeout(timer);done({code,text});});});
const root=await mkdtemp(join(tmpdir(),'joinlet-connector-smoke-')),config=await mkdtemp(join(tmpdir(),'joinlet-connector-config-'));
await mkdir(join(root,'src'));await writeFile(join(root,'package.json'),'{"name":"connector-project"}');await writeFile(join(root,'src','api.ts'),'export const api=true;\n');await writeFile(join(root,'.env'),'SYNTHETIC_PRIVATE=value');
const options={publicUrl:'http://127.0.0.1',databasePath:join(config,'remote.sqlite'),encryptionKey:'2'.repeat(64)};
const remote=createRemoteApp(options),collaboration=createRemoteCollaboration(options,remote.auth,remote.hosted);
let socket:WebSocket|undefined;
const owner=remote.auth.accounts.register('connector@example.test','synthetic')!,session=remote.auth.createWebSession(owner.id),workspace=remote.hosted.store.workspaceFor(owner.id);
const server=remote.app.listen(0,'127.0.0.1');server.on('upgrade',(request,stream,head)=>void collaboration.upgrade(request,stream,head));await new Promise<void>(done=>server.once('listening',done));const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
const request=(path:string,body?:unknown)=>fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{cookie:`joinlet_session=${session.token}`,'x-strukt-csrf':session.csrf,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
let child:ReturnType<typeof spawn>|undefined,output='';
const wait=async(check:()=>Promise<boolean>)=>{const end=Date.now()+15000;while(Date.now()<end){if(await check())return;await new Promise(done=>setTimeout(done,150));}throw Error('Connector smoke timed out.');};
const start=(pair?:string)=>{child=spawn(process.env.JOINLET_CONNECTOR_EXECUTABLE??'bun',[...(process.env.JOINLET_CONNECTOR_EXECUTABLE?[]:['apps/cli/src/main.ts']),'connect','--dir',root,'--cloud-url',origin,...(pair?['--pair',pair]:[])],{cwd:new URL('../../../',import.meta.url).pathname,env:{...process.env,NODE_ENV:'test',LANG:'pt_BR.UTF-8',LC_ALL:'',STRUKT_CONFIG_DIR:config},stdio:['ignore','pipe','pipe']});output='';for(const stream of [child.stdout!,child.stderr!])stream.on('data',chunk=>{output+=String(chunk);});};
const stop=async()=>{if(!child||child.exitCode!==null)return;child.kill('SIGTERM');await new Promise<void>(done=>{const timer=setTimeout(()=>{child?.kill('SIGKILL');done();},3000);child!.once('exit',()=>{clearTimeout(timer);done();});});};
try{
 const pairing=await(await request('/api/connectors/pairing',{locale:'pt-BR'})).json() as {code:string};start(pairing.code);
 await wait(async()=>!!(await remote.hosted.store.adapter(workspace).read('diagrams/repository.strukt.json'))?.includes('connector-project'));
 const initial=await(await request('/api/repositories')).json() as {connections:{id:string;phase:string;pending:string[]}[]};
 assert.equal(initial.connections[0]!.phase,'paused');
 assert.deepEqual(initial.connections[0]!.pending,['AI provider is not configured; semantic code analysis is pending.']);
 const connectionId=initial.connections[0]!.id;
 const context=await(await request(`/api/repositories/${connectionId}/context`)).json() as {files:{path:string;text:string}[];revision:string};
 assert(context.files.some(file=>file.path==='src/api.ts'&&file.text.includes('api=true')));assert(!context.files.some(file=>file.path==='.env'));
 assert.equal((await(await request(`/api/repositories/${connectionId}/revision`)).json() as {revision:string}).revision,context.revision);
 const access=await(await request(`/api/repositories/${connectionId}/mcp`,{})).json() as {token:string};
 const client=new Client({name:'paired-source-smoke',version:'1'});await client.connect(new StreamableHTTPClientTransport(new URL(origin+`/mcp/repositories/${connectionId}`),{requestInit:{headers:{authorization:'Bearer '+access.token}}}));
 try{
  const inventory=await client.callTool({name:'list_repository_files',arguments:{prefix:'src/',limit:1}});assert(!inventory.isError);const page=JSON.parse((inventory.content as {text:string}[])[0]!.text);assert.equal(page.files[0].path,'src/api.ts');
  const source=await client.callTool({name:'read_repository_file',arguments:{path:'src/api.ts',revision:page.revision}});assert(!source.isError);assert(JSON.parse((source.content as {text:string}[])[0]!.text).lines[0].includes('api=true'));
  const privateSource=await client.callTool({name:'read_repository_file',arguments:{path:'.env'}});assert(privateSource.isError);
  // Deleting through this endpoint seals the live room first, and the copy goes to the trash, never to the computer.
  await client.callTool({name:'write_doc',arguments:{title:'Descartar',markdown:'senha=SENTINELA\n'}});
  const sealed:string[]=[];remote.hosted.onSeal(async(_workspace,item)=>{sealed.push(item);return async()=>{};});
  const removed=await client.callTool({name:'delete_item',arguments:{kind:'doc',slug:'descartar'}});assert(!removed.isError,JSON.stringify(removed));
  assert.deepEqual(sealed,['doc:descartar']);assert((await remote.hosted.store.adapter(workspace).trashFiles!()).some(path=>path.endsWith('docs/descartar.md')));
  await new Promise(done=>setTimeout(done,3000));
  assert.equal(await readFile(join(root,'.arch','.joinlet-trash','.gitignore'),'utf8').catch(()=>null),null,'the trash stays in the cloud');
 }finally{await client.close();}
 const generated=remote.hosted.store.adapter(workspace),manifest=JSON.parse((await generated.read('strukt.json'))!);
 assert.equal(manifest.diagrams.find((d:{slug:string})=>d.slug==='repository').title,`Visão geral — ${basename(root)}`);
 assert.equal(manifest.docs.find((d:{slug:string})=>d.slug==='repository-architecture').title,`Arquitetura — ${basename(root)}`);
 assert.match((await generated.read('docs/repository-architecture.md'))!,/Gerado automaticamente pelo Joinlet/);
 for(const path of ['AGENTS.md','CLAUDE.md'])assert.match(await readFile(join(root,path),'utf8'),/\.arch\/context\/ARCHITECTURE\.md/);
 await writeFile(join(root,'src','api.ts'),'import redis from "redis";\nexport const api=redis;\n');
 await wait(async()=>!!(await remote.hosted.store.adapter(workspace).read('diagrams/repository.strukt.json'))?.includes('redis'));
 const storage=remote.hosted.store.adapter(workspace),path='docs/repository-architecture.md',before=await storage.read(path);
 assert.equal((await request('/api/remote/workspace',{repo:workspace,path,text:'# Cloud edit\n',expected:before})).status,200);
 await wait(async()=>await readFile(join(root,'.arch',path),'utf8').catch(()=>'')==='# Cloud edit\n');
 const doc=new Y.Doc();socket=new WebSocket(origin.replace('http:','ws:')+`/api/collaboration?repo=${encodeURIComponent(workspace)}&kind=doc&slug=repository-architecture`,{headers:{cookie:`joinlet_session=${session.token}`,origin:options.publicUrl}});
 socket.on('message',data=>{const packet=new Uint8Array(data as Buffer);if(packet[0]===COLLAB_UPDATE)Y.applyUpdate(doc,packet.slice(1));});
 await wait(async()=>doc.getText('content').toString()==='# Cloud edit\n');
 const update=await new Promise<Uint8Array>(resolve=>{doc.once('update',resolve);doc.getText('content').insert(doc.getText('content').length,'Collaboration edit\n');});socket.send(collaborationPacket(COLLAB_UPDATE,update));
 await wait(async()=>await readFile(join(root,'.arch',path),'utf8').catch(()=>'')==='# Cloud edit\nCollaboration edit\n');
 // What Finder and editors leave in the folder stays there: it never stops the folder from being sent.
 const junk=['.DS_Store','docs/.DS_Store','docs/.a.md.icloud','docs/._repository-architecture.md','docs/repository-architecture.md~'];
 for(const file of junk)await writeFile(join(root,'.arch',file),'junk');
 // Both sides edit while the connector is off: different places are both kept, the same place is the person's choice.
 const diagram='diagrams/repository.strukt.json',disk=async(file:string)=>readFile(join(root,'.arch',file),'utf8').catch(()=>'');
 const cloud=async(file:string)=>await storage.read(file)??'';
 const edit=(text:string,id:string)=>{const model=JSON.parse(text);model.nodes.push({id});return JSON.stringify(model,null,2)+'\n';};
 const save=async(file:string,text:string)=>assert.equal((await request('/api/remote/workspace',{repo:workspace,path:file,text,expected:await cloud(file)})).status,200);
 const connections=async()=>(await(await request('/api/repositories')).json() as {connections:{id:string;conflicts:string[];pendingWrites:number}[]}).connections;
 await wait(async()=>(await connections())[0]!.pendingWrites===0);
 await stop();
 await save(diagram,edit(await cloud(diagram),'from-the-browser'));
 await writeFile(join(root,'.arch',diagram),edit(await disk(diagram),'from-the-disk'));
 const note='docs/repository-architecture.md';
 await save(note,(await cloud(note)).replace('# Cloud edit','# Browser title'));
 await writeFile(join(root,'.arch',note),(await disk(note)).replace('# Cloud edit','# Disk title'));
 start();
 for(const side of [cloud,disk])await wait(async()=>{const text=await side(diagram);return text.includes('from-the-browser')&&text.includes('from-the-disk');});
 await wait(async()=>(await connections())[0]!.conflicts.includes(note));
 assert.match(await cloud(note),/# Browser title/);assert.match(await disk(note),/# Disk title/);
 const seen=async()=>(await(await request(`/api/repositories/${connectionId}/conflicts?path=${encodeURIComponent(note)}`)).json()) as {version:string};
 const stale=(await seen()).version;
 // The Joinlet's side changes after it was looked at: the choice is refused and the new version shown.
 await save(note,(await cloud(note)).replace('# Browser title','# Browser title again'));
 const refused=await request(`/api/repositories/${connectionId}/conflicts`,{path:note,choice:'folder',version:stale});
 assert.equal(refused.status,409);assert.match(((await refused.json()) as {cloud:string}).cloud,/Browser title again/);
 assert.equal((await request(`/api/repositories/${connectionId}/conflicts`,{path:note,choice:'folder',version:(await seen()).version})).status,200);
 await wait(async()=>(await cloud(note)).includes('# Disk title')&&(await connections())[0]!.pendingWrites===0);
 // The version set aside can be put back, and put aside again.
 assert.equal((await request(`/api/repositories/${connectionId}/conflicts/undo`,{path:note})).status,200);
 await wait(async()=>(await disk(note)).includes('# Browser title again')&&(await connections())[0]!.pendingWrites===0);
 assert.match(await cloud(note),/# Browser title again/);
 // Going back keeps the version that was in use: it can be chosen again.
 assert.equal((await request(`/api/repositories/${connectionId}/conflicts/undo`,{path:note})).status,200);
 await wait(async()=>(await disk(note)).includes('# Disk title')&&(await cloud(note)).includes('# Disk title')&&(await connections())[0]!.pendingWrites===0);
 assert.equal((await request(`/api/repositories/${connectionId}/conflicts/undo`,{path:note})).status,200);
 await wait(async()=>(await disk(note)).includes('# Browser title again')&&(await connections())[0]!.pendingWrites===0);
 // A second screen that still shows the resolved conflict is told how it ended.
 const late=await request(`/api/repositories/${connectionId}/conflicts`,{path:note,choice:'cloud',version:stale});
 assert.equal(late.status,410);assert.match(((await late.json()) as {text:string}).text,/Browser title again/);
 assert.equal((await request(`/api/repositories/${connectionId}/conflicts?path=${encodeURIComponent(note)}`)).status,410);
 await save(note,(await cloud(note)).replace('# Browser title again','# Disk title'));
 await wait(async()=>(await disk(note)).includes('# Disk title'));
 await wait(async()=>(await cloud(note)).includes('# Disk title')&&(await connections())[0]!.conflicts.length===0&&(await connections())[0]!.pendingWrites===0);
 assert.match(await disk(note),/# Disk title/);
 assert.deepEqual((await storage.list()).filter(file=>junk.includes(file)),[]);
 await save(note,'# Cloud edit\nCollaboration edit\n');
 await wait(async()=>await disk(note)==='# Cloud edit\nCollaboration edit\n');
 await stop();start();
 await writeFile(join(root,'src','api.ts'),'import redis from "redis";\nimport pg from "pg";\nexport const api={redis,pg};\n');
 await wait(async()=>!!(await remote.hosted.store.adapter(workspace).read('diagrams/repository.strukt.json'))?.includes('pg'));
 const second=await run(['connect','--dir',root,'--cloud-url',origin]);
 assert.notEqual(second.code,0);assert.match(second.text,/já está rodando/);
 const wrong=await run(['connect','--dir',root,'--cloud-url',origin,'--pair','0'.repeat(24)]);
 assert.match(wrong.text,/Código de pareamento recusado ou vencido/);
 // A moved folder is said on screen, and nothing is taken for deleted.
 const moved=root+'-moved',problem=async()=>(await(await request('/api/repositories')).json() as {connections:{problem?:string|null}[]}).connections[0]!.problem;
 await rename(root,moved);
 await wait(async()=>await problem()==='folder_missing');
 assert(await storage.read(path));assert(!existsSync(root));
 await rename(moved,root);
 await wait(async()=>!(await problem()));
 const list=await(await request('/api/repositories')).json() as {connections:{id:string}[]};await request(`/api/repositories/${list.connections[0]!.id}/disconnect`,{});
 await wait(async()=>child!.exitCode!==null);
 assert.match(output,/foi desconectado do Joinlet/);
 assert.equal(await readFile(join(root,'.arch',path),'utf8'),'# Cloud edit\nCollaboration edit\n');
 await storage.write(path,'# Projection from another process\n');
 await wait(async()=>doc.getText('content').toString()==='# Projection from another process\n');
 const drawn=remote.hosted.store.createWorkspace(owner.id,'Drawn in the browser'),kept=remote.hosted.store.adapter(drawn);
 const folder=await mkdtemp(join(tmpdir(),'joinlet-drawn-'));
 try{
  await writeFile(join(folder,'package.json'),'{"name":"drawn-project"}');await writeFile(join(folder,'api.ts'),'export const api=true;\n');
  await new RepositoryEngine(await localReader(folder),kept).run({name:'Drawn in the browser',locale:'pt-BR'});
  await rm(join(folder,'AGENTS.md'),{force:true});
  await kept.write('repository.json',JSON.stringify({...JSON.parse((await kept.read('repository.json'))!),folder:basename(folder)}));
  const model=JSON.parse((await kept.read(diagram))!);model.nodes.push({id:'drawn-by-hand'});await kept.write(diagram,JSON.stringify(model,null,2)+'\n');
  const connectPage=async(remoteUrl?:string)=>(await fetch(`${origin}/connect?port=4000&state=${'s'.repeat(32)}&challenge=${'a'.repeat(64)}&locale=pt-BR&name=${encodeURIComponent(basename(folder))}${remoteUrl?`&remote=${await remoteIdentity(remoteUrl)}`:''}`,{headers:{cookie:`joinlet_session=${session.token}`}})).text();
  await kept.write('repository.json',JSON.stringify({...JSON.parse((await kept.read('repository.json'))!),remote:await remoteIdentity('git@github.com:client-a/api.git')}));
  // Same folder name, no proof or another repository: the new workspace stays selected.
  for(const other of [await connectPage(),await connectPage('git@github.com:client-b/api.git')]){assert.doesNotMatch(other,/ selected/);assert.match(other,/substituem os de mesmo nome/);}
  assert.match(await connectPage('https://github.com/client-a/api'),new RegExp(`value="${drawn}" selected`));
  const code=remote.repositories.issuePairing(owner.id,drawn,'pt-BR',null).code;
  child=spawn('bun',['apps/cli/src/main.ts','connect','--dir',folder,'--cloud-url',origin,'--pair',code],{cwd:new URL('../../../',import.meta.url).pathname,env:{...process.env,NODE_ENV:'test',STRUKT_CONFIG_DIR:config},stdio:'ignore'});
  await wait(async()=>(await readFile(join(folder,'.arch',diagram),'utf8').catch(()=>'')).includes('drawn-by-hand'));
  assert.match((await kept.read(diagram))!,/drawn-by-hand/);
  assert.deepEqual((await(await fetch(origin+'/api/repositories',{headers:{cookie:`joinlet_session=${session.token}`,'x-joinlet-workspace':drawn}})).json() as {connections:{conflicts:string[]}[]}).connections[0]!.conflicts,[]);
 }finally{await stop();await rm(folder,{recursive:true,force:true});}
 // A previous server knows nothing about conflicts, yet removing a connection (disconnect, account deletion) leaves none.
 const db=remote.auth.database;
 db.query('INSERT INTO repository_connections(id,owner,workspace,kind,data,status,updated,version) VALUES (?,?,?,?,?,?,?,?)').run('old-server',owner.id,'w','local','{}','{}',1,1);
 db.query('INSERT INTO repository_conflicts(connection,path,folder) VALUES (?,?,?)').run('old-server','docs/a.md','text');
 db.query('INSERT INTO repository_discarded(connection,path,kept,lost,created) VALUES (?,?,?,?,?)').run('old-server','docs/b.md','k','lost',1);
 db.query('DELETE FROM repository_connections WHERE id=?').run('old-server');
 for(const table of ['repository_conflicts','repository_discarded','repository_listed'])assert.deepEqual(db.query(`SELECT * FROM ${table} WHERE connection='old-server'`).all(),[]);
 console.log('Joinlet connector process smoke passed: code to Cloud, Cloud to filesystem, restart without a new pairing and revocation.');
}finally{await stop();socket?.terminate();remote.drain();await collaboration.shutdown();server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));remote.auth.close();await rm(root,{recursive:true,force:true});await rm(config,{recursive:true,force:true});}
