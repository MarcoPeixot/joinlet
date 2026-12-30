import assert from 'node:assert/strict';
import { createRemoteApp } from './app';
import { createMemoryAdapter, newWorkspace, workspaceFiles } from '@strukt/workspace';
import { RepositoryEngine } from '@strukt/workspace/repository';
import { digest } from '@strukt/workspace/repository-reader';
import { Database } from 'bun:sqlite';
import { repositoryQueue } from './repositoryQueue';

// Existing installations keep valid pairing codes when the language column is added.
const legacy=new Database(':memory:');
try {
  legacy.exec('CREATE TABLE repository_pairing(code TEXT PRIMARY KEY, owner INTEGER NOT NULL, workspace TEXT NOT NULL, expires INTEGER NOT NULL, version INTEGER NOT NULL)');
  legacy.query('INSERT INTO repository_pairing VALUES (?,?,?,?,?)').run('existing-code',1,'cloud:legacy',Date.now()+600000,1);
  repositoryQueue(legacy);repositoryQueue(legacy);
  assert.equal((legacy.query('SELECT locale FROM repository_pairing WHERE code=?').get('existing-code') as {locale:string}).locale,'en');
} finally { legacy.close(); }

const remote=createRemoteApp({publicUrl:'http://127.0.0.1',encryptionKey:'0'.repeat(64),databasePath:':memory:'});
const account=remote.auth.accounts.register('repository@example.test','synthetic-hash')!;
const session=remote.auth.createWebSession(account.id),other=remote.auth.createWebSession(remote.auth.accounts.register('other-repository@example.test','synthetic')!.id);
const server=remote.app.listen(0,'127.0.0.1');await new Promise<void>(done=>server.once('listening',done));const address=server.address() as {port:number},base=`http://127.0.0.1:${address.port}`;
async function request(path:string,body?:unknown,credentials=session,token?:string){return fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(token?{authorization:`Bearer ${token}`}:{cookie:`joinlet_session=${credentials.token}`,'x-strukt-csrf':credentials.csrf}),...(body!==undefined?{'content-type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body)});}
try{
  const pair=await(await request('/api/connectors/pairing',{})).json() as {code:string};assert.equal(pair.code.length,24);
  const claim=await(await request('/api/repository-connector/claim',{code:pair.code})).json() as {id:string;token:string};assert.ok(claim.token);
  assert.notEqual((await request('/api/repository-connector/claim',{code:pair.code})).status,200);
  const adapter=createMemoryAdapter();const result=await new RepositoryEngine({list:async()=>[{path:'src/api.ts',revision:'1'}],revision:async()=>'code-revision',read:async()=>'export const api=true;'},adapter).run();
  const update=await request('/api/repository-connector/update',{status:result.status,files:Object.fromEntries(adapter.files)},session,claim.token);assert.equal(update.status,200,await update.text());
  const list=await(await request('/api/repositories')).json() as {connections:{id:string;persistedRevision:string}[]};assert.equal(list.connections[0]!.persistedRevision,'code-revision');
  assert.notEqual((await request(`/api/repositories/${claim.id}`,undefined,other)).status,200);
  const poll=await request('/api/repository-connector/poll',{},session,'invalid-token');assert.notEqual(poll.status,200);
  const workspace=remote.hosted.store.workspaceFor(account.id),storage=remote.hosted.store.adapter(workspace);
  const prior=await storage.read('docs/repository-architecture.md');
  assert.equal((await request('/api/remote/workspace',{repo:workspace,path:'docs/repository-architecture.md',text:'# Edited in cloud\n',expected:prior})).status,200);
  const commands=await(await request('/api/repository-connector/poll',{},session,claim.token)).json() as {commands:{id:string;type:string;changes:{path:string;text:string}[]}[]};
  assert.equal(commands.commands.at(-1)!.type,'apply');assert.equal(commands.commands.at(-1)!.changes[0]!.text,'# Edited in cloud\n');
  // The connector wrote what was sent and stopped before it could send its files: coming back, that is no edit of theirs.
  const note='docs/repository-architecture.md';
  const connections=async()=>(await(await request(`/api/repositories/${claim.id}`)).json() as {conflicts:string[]});
  assert.equal((await request('/api/repository-connector/update',{status:result.status,files:{},ack:commands.commands.at(-1)!.id},session,claim.token)).status,200);
  assert.equal((await request('/api/remote/workspace',{repo:workspace,path:note,text:'# Edited again\n',expected:'# Edited in cloud\n'})).status,200);
  assert.equal((await request('/api/repository-connector/update',{status:result.status,files:{[note]:'# Edited in cloud\n'}},session,claim.token)).status,200);
  assert.deepEqual((await connections()).conflicts,[]);assert.equal(await storage.read(note),'# Edited again\n');
  const stale=await request('/api/repository-connector/update',{status:result.status,files:{'docs/repository-architecture.md':'# Stale local edit\n'}},session,claim.token);assert.equal(stale.status,200);assert.equal(await storage.read('docs/repository-architecture.md'),'# Edited again\n');
  assert.deepEqual((await(await request(`/api/repositories/${claim.id}`)).json() as {conflicts:string[]}).conflicts,['docs/repository-architecture.md']);
  // Deleted on one side and edited on the other: keeping the document, by choice or by going back, lists it again where it was.
  type Listed={slug:string;title:string;folder?:string};
  const manifest=async()=>JSON.parse((await storage.read('strukt.json'))!) as {docs:Listed[]};
  const upload=async(files:Record<string,string|null>)=>assert.equal((await request('/api/repository-connector/update',{status:result.status,files},session,claim.token)).status,200);
  const decide=async(path:string,choice:string)=>{const seen=await(await request(`/api/repositories/${claim.id}/conflicts?path=${encodeURIComponent(path)}`)).json() as {version:string};assert.equal((await request(`/api/repositories/${claim.id}/conflicts`,{path,choice,version:seen.version})).status,200);};
  const goBack=async(path:string)=>assert.equal((await request(`/api/repositories/${claim.id}/conflicts/undo`,{path})).status,200);
  for(const deletedIn of ['folder','cloud'] as const){
    const slug=`kept-${deletedIn}`,path=`docs/${slug}.md`,entry={slug,title:`Kept ${deletedIn}`,folder:'Notes'};
    const without=(await storage.read('strukt.json'))!,parsed=JSON.parse(without);parsed.docs.splice(1,0,entry);const listed=JSON.stringify(parsed,null,2)+'\n';
    await storage.write(path,'# First\n');await storage.write('strukt.json',listed);await upload({[path]:'# First\n','strukt.json':listed});
    if(deletedIn==='folder'){await storage.write(path,'# Edited\n');await upload({[path]:null,'strukt.json':without});}
    else{await storage.remove(path);await storage.write('strukt.json',without);await upload({[path]:'# Edited\n'});}
    const at=async()=>(await manifest()).docs.findIndex(doc=>doc.slug===slug);
    assert.equal(await at(),-1,`${deletedIn}: the deletion took it off the list`);
    const [keep,drop]=deletedIn==='folder'?['cloud','folder']:['folder','cloud'];
    await decide(path,keep!);
    assert.equal(await at(),1);assert.deepEqual((await manifest()).docs[1],entry);assert.equal(await storage.read(path),'# Edited\n');
    await goBack(path);assert.equal(await at(),-1,`${drop}: the deleted version lists nothing`);
    await goBack(path);assert.deepEqual((await manifest()).docs[1],entry);
  }
  // The status is merged into the stored one: fields that pile up over several requests are refused, an ordinary report is not.
  const grow=async(key:string)=>(await request('/api/repository-connector/update',{status:{...result.status,[key]:'x'.repeat(700_000)}},session,claim.token)).status;
  assert.deepEqual([await grow('k1'),await grow('k2'),await grow('k3')],[200,200,400]);
  assert.ok((remote.auth.database.query('SELECT length(status) AS n FROM repository_connections WHERE id=?').get(claim.id) as {n:number}).n<=2_000_000);
  assert.equal((await request('/api/repository-connector/update',{status:result.status},session,claim.token)).status,200);
  // A reply is stored only while somebody waits for it, and one left behind does not stay.
  const replies=()=>(remote.auth.database.query('SELECT id FROM repository_replies').all() as {id:string}[]).map(row=>row.id);
  const reply=async(type:string)=>{const id=remote.repositories.queue.command(claim.id,{type});assert.equal((await request('/api/repository-connector/reply',{id,result:{large:'x'.repeat(1000)}},session,claim.token)).status,200);return id;};
  remote.auth.database.query('INSERT INTO repository_replies(id,connection,value,created) VALUES (?,?,?,?)').run('left-behind',claim.id,'old',0);
  for(const type of ['sync','apply','pick','review'])await reply(type);
  assert.deepEqual(replies(),[]);
  const asked=await reply('inspect');assert.deepEqual(replies(),[asked]);
  await request(`/api/repositories/${claim.id}/disconnect`,{});
  assert.notEqual((await request('/api/repository-connector/poll',{},session,claim.token)).status,200);
  console.log('Joinlet repository smoke passed: pairing, isolation, initialization, cloud outbox, conflicts and revocation.');
}finally{remote.drain();server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));remote.auth.close();}
