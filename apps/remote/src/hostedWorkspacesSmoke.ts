import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRemoteApp } from './app';

const dir=await mkdtemp(join(tmpdir(),'joinlet-multiple-workspaces-'));
const options={deploymentMode:'cloud' as const,publicUrl:'http://127.0.0.1',databasePath:join(dir,'remote.sqlite'),encryptionKey:'4'.repeat(64)};
let remote=createRemoteApp(options);
const account=remote.auth.accounts.register('workspaces@example.test','synthetic')!;
const session=remote.auth.createWebSession(account.id);
const first=remote.hosted.store.workspaceFor(account.id);
await remote.hosted.store.adapter(first).write('docs/manual.md','# Preserve this document\n');
await remote.hosted.store.adapter(first).remove('context/ARCHITECTURE.md');
remote.hosted.store.createInvite(remote.hosted.store.access(session),{name:'Existing invitation',role:'edit',ttl:'never'});
const invitation=remote.hosted.store.invites(first,options.publicUrl)[0]!;
const revision=remote.hosted.store.revision(first);
remote.drain();remote.auth.close();
// Reproduce a database from the single-workspace release, including files, sessions and invitations.
const legacy=new Database(options.databasePath);
legacy.exec(`ALTER TABLE hosted_workspaces RENAME TO hosted_workspaces_new;
 CREATE TABLE hosted_workspaces(id TEXT PRIMARY KEY, owner INTEGER NOT NULL UNIQUE, created INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
 INSERT INTO hosted_workspaces SELECT id,owner,created,revision FROM hosted_workspaces_new;
 DROP TABLE hosted_workspaces_new;`);
legacy.close();
remote=createRemoteApp(options);
const server=remote.app.listen(0,'127.0.0.1');
await new Promise<void>(done=>server.once('listening',done));
const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
const request=(path:string,body?:unknown,scope?:string,cookie=`joinlet_session=${session.token}`)=>fetch(base+path,{redirect:'manual',method:body===undefined?'GET':'POST',headers:{cookie,'content-type':'application/json','x-strukt-csrf':session.csrf,...(scope?{'x-joinlet-workspace':scope}:{})},body:body===undefined?undefined:JSON.stringify(body)});
try {
 assert.equal(remote.hosted.store.workspaceFor(account.id),first);
 assert.equal(remote.hosted.store.revision(first),revision);
 assert.equal((await request('/api/remote/session')).status,200);
 assert.match((await remote.hosted.store.adapter(first).read('context/ARCHITECTURE.md'))!,/Arquitetura/);
 const creation=await request('/api/remote/workspaces',{name:'Second project'});
 assert.equal(creation.status,201,await creation.clone().text());
 const second=(await creation.json() as {id:string}).id;
 assert.notEqual(first,second);
 const catalog=await (await request('/api/remote/workspaces',undefined,second)).json() as {activeId:string;workspaces:{id:string;name:string}[]};
 assert.equal(catalog.activeId,second);
 assert.deepEqual(catalog.workspaces.map(w=>w.id).sort(),[first,second].sort());
 const secondSession=await (await request('/api/remote/session?workspace='+encodeURIComponent(second))).json() as {repo:string;plan:{limits:{workspaces:number|null}}};
 assert.equal(secondSession.repo,second);
 assert.equal(remote.auth.beta.accountPlan(account.id).limits.workspaces,null);
 assert.equal(remote.hosted.store.workspaceFor(account.id),first);
 assert.equal(await remote.hosted.store.adapter(first).read('docs/manual.md'),'# Preserve this document\n');
 assert.equal(await remote.hosted.store.adapter(second).read('docs/manual.md'),null);
 assert.equal((await request('/api/remote/workspace',{repo:second,path:'docs/manual.md',text:'# Second\n',expected:null},second)).status,200);
 assert.equal(await remote.hosted.store.adapter(first).read('docs/manual.md'),'# Preserve this document\n');
 assert.equal((await request('/api/remote/workspace',{repo:first,path:'docs/manual.md',text:'wrong workspace',expected:'# Preserve this document\n'},second)).status,403);
 const other=remote.auth.accounts.register('other-workspaces@example.test','synthetic')!,otherSession=remote.auth.createWebSession(other.id);
 assert.equal((await request('/api/remote/session',undefined,second,`joinlet_session=${otherSession.token}`)).status,403);
 assert.equal((await fetch(base+'/api/remote/workspaces',{method:'POST',headers:{cookie:`joinlet_session=${session.token}`,'content-type':'application/json'},body:'{"name":"No CSRF"}'})).status,403);
 const joinResponse=await request(new URL(invitation.url).pathname);
 assert.equal(joinResponse.status,302);
 const guest=joinResponse.headers.getSetCookie().find(c=>c.startsWith('joinlet_guest='))!.split(';')[0]!;
 assert.equal((await request('/api/remote/session',undefined,undefined,guest)).status,200);
 assert.equal((await request('/api/remote/session',undefined,second,guest)).status,403);
 assert.equal((await request('/api/remote/workspaces',undefined,undefined,guest)).status,403);
 assert.equal(remote.hosted.store.invites(first,options.publicUrl)[0]!.url,invitation.url);
 // A session editing a GitHub repository still lists its Cloud workspaces, and listing never creates one.
 const editRepo=(userId:number)=>remote.auth.database.query(`UPDATE records SET value=json_set(value,'$.repo','octo/apontech') WHERE kind='web-session' AND json_extract(value,'$.userId')=?`).run(userId);
 editRepo(account.id);
 const fromGithub=await (await request('/api/remote/workspaces')).json() as {activeId:null;workspaces:{id:string}[]};
 assert.equal(fromGithub.activeId,null);
 assert.deepEqual(fromGithub.workspaces.map(w=>w.id).sort(),[first,second].sort());
 const githubOnly=remote.auth.accounts.register('github-only@example.test','synthetic')!,githubOnlySession=remote.auth.createWebSession(githubOnly.id);
 editRepo(githubOnly.id);
 assert.deepEqual((await (await request('/api/remote/workspaces',undefined,undefined,`joinlet_session=${githubOnlySession.token}`)).json() as {workspaces:unknown[]}).workspaces,[]);
 assert.equal(remote.auth.database.query('SELECT 1 FROM hosted_workspaces WHERE owner=?').get(githubOnly.id),null);
 remote.auth.database.query(`UPDATE records SET value=json_remove(value,'$.repo') WHERE kind='web-session' AND json_extract(value,'$.userId')=?`).run(account.id);
 const connectors=new Map<string,{id:string;token:string}>();
 for(const scope of [first,second]) {
   const pairing=await (await request('/api/connectors/pairing',{locale:'pt-BR'},scope)).json() as {code:string};
   const claim=await fetch(base+'/api/repository-connector/claim',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:pairing.code})});
   assert.equal(claim.status,200);
   connectors.set(scope,await claim.json() as {id:string;token:string});
 }
 const one=await (await request('/api/repositories',undefined,first)).json() as {connections:{id:string}[]};
 const two=await (await request('/api/repositories',undefined,second)).json() as {connections:{id:string}[]};
 assert.equal(one.connections.length,1);assert.equal(two.connections.length,1);assert.notEqual(one.connections[0]!.id,two.connections[0]!.id);
 assert.equal((await request(`/api/repositories/${one.connections[0]!.id}/pick`,{},second)).status,404);
 assert.equal((await request(`/api/repositories/${one.connections[0]!.id}/pick`,{},first)).status,202);
 for(const scope of [first,second]) {
   const polled=await fetch(base+'/api/repository-connector/poll',{method:'POST',headers:{authorization:`Bearer ${connectors.get(scope)!.token}`,'content-type':'application/json'},body:'{}'});
   const data=await polled.json() as {commands:{type:string}[]};assert.deepEqual(data.commands.map(c=>c.type),scope===first?['pick']:[]);
 }
 // A browser draft: one new workspace with exactly its files, however many times it is sent; nothing else changes.
 const draft={draft:'a'.repeat(64),files:{'strukt.json':(await remote.hosted.store.adapter(second).read('strukt.json'))!,'docs/draft.md':'# Local draft\n'}};
 const importer=remote.auth.accounts.register('import@example.test','synthetic')!,importing=remote.auth.createWebSession(importer.id);
 const bring=(body:unknown,csrf=importing.csrf)=>fetch(base+'/api/remote/import',{method:'POST',headers:{cookie:`joinlet_session=${importing.token}`,'content-type':'application/json','x-strukt-csrf':csrf},body:JSON.stringify(body)});
 const home=remote.hosted.store.workspaceFor(importer.id,'pt-BR,pt;q=0.9'),untouched=await remote.hosted.store.adapter(home).list();
 assert.match((await remote.hosted.store.adapter(home).read('strukt.json'))!,/Meu workspace/);
 assert.equal((await bring(draft,'wrong')).status,403);
 assert.equal((await bring({...draft,files:{...draft.files,'../escape':'x'}})).status,400);
 assert.equal((await bring({...draft,files:{'docs/draft.md':'no manifest'}})).status,400);
 assert.equal(remote.hosted.store.listWorkspaces(importer.id,false).length,1);
 const brought=await (await bring(draft)).json() as {id:string};
 const again=await (await bring(draft)).json() as {id:string};
 assert.equal(again.id,brought.id);
 assert.equal(remote.hosted.store.listWorkspaces(importer.id,false).length,2);
 assert.deepEqual((await remote.hosted.store.adapter(brought.id).list()).sort(),['docs/draft.md','strukt.json']);
 assert.deepEqual(await remote.hosted.store.adapter(home).list(),untouched);
 // The same name twice would be indistinguishable in the list.
 const named=remote.hosted.store.importWorkspace(importer.id,'b'.repeat(64),{'strukt.json':(await remote.hosted.store.adapter(home).read('strukt.json'))!},'pt-BR');
 assert.match((await remote.hosted.store.adapter(named).read('strukt.json'))!,/Meu workspace \(deste navegador\)/);
 // A request above 1 MB (a ZIP import, a large draft) is accepted from a signed-in person, never from a stranger.
 const big={draft:'c'.repeat(64),files:{'strukt.json':draft.files['strukt.json'],'docs/a.md':'a'.repeat(900_000),'docs/b.md':'b'.repeat(900_000)}};
 assert.equal((await bring(big)).status,201);
 assert.equal((await fetch(base+'/api/remote/import',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(big)})).status,413);
 // The connector route takes folder snapshots, only from a connected connector.
 for(const headers of [{'content-type':'application/json'},{'content-type':'application/json',authorization:'Bearer nobody'}] as Record<string,string>[])
   assert.equal((await fetch(base+'/api/repository-connector/update',{method:'POST',headers,body:JSON.stringify(big)})).status,413);
 const connector=[...connectors.values()][0]!;
 const send=(files:Record<string,string>)=>fetch(base+'/api/repository-connector/update',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${connector.token}`},body:JSON.stringify({status:{phase:'ready'},files})});
 assert.equal((await send({'docs/a.md':'a'.repeat(900_000),'docs/b.md':'b'.repeat(900_000)})).status,200);
 // The worst legitimate workspace at the limit: sketches are JSON inside JSON, so their text doubles on the way.
 const sketches=(mark:string)=>Object.fromEntries(Array.from({length:26},(_,i)=>[`sketches/s${i}.excalidraw`,`{"${mark}":[${'"",'.repeat(300_000)}""]}`]));
 assert.equal((await send(sketches('a'))).status,200);
 // Replacing all of it (a ZIP import) sends the new text and the hash of the old one, in one write.
 const target=remote.hosted.store.createWorkspace(importer.id,'Full'),full=remote.hosted.store.adapter(target);
 const old=sketches('b'),next=sketches('c');
 await full.batch!(Object.entries(old).map(([path,text])=>({path,text,expected:null})));
 const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
 const replace=(changes:unknown[])=>fetch(base+'/api/remote/workspace',{method:'POST',headers:{cookie:`joinlet_session=${importing.token}`,'content-type':'application/json','x-strukt-csrf':importing.csrf},body:JSON.stringify({repo:target,changes,merges:true})});
 const changes=Object.entries(next).map(([path,text])=>({path,text,expectedHash:hash(old[path]!)}));
 assert.equal((await replace([...changes.slice(1),{...changes[0],expectedHash:hash('stale')}])).status,409);
 assert.equal(await full.read('sketches/s1.excalidraw'),old['sketches/s1.excalidraw'],'all or nothing');
 assert.equal((await replace(changes)).status,200);
 assert.equal(await full.read('sketches/s25.excalidraw'),next['sketches/s25.excalidraw']);
 // A previous version deletes the account's workspaces without knowing the import records: none stay.
 const imports=()=>remote.auth.database.query('SELECT * FROM hosted_imports WHERE owner=?').all(importer.id);
 assert.ok(imports().length);
 remote.auth.database.query('DELETE FROM hosted_workspaces WHERE owner=?').run(importer.id);
 assert.deepEqual(imports(),[]);
 console.log('Joinlet multiple workspaces smoke passed: legacy migration, existing identity and invitations, scoped connections, isolated writes, CSRF and guest restrictions.');
} finally {
 remote.drain();server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));remote.auth.close();await rm(dir,{recursive:true,force:true});
}
