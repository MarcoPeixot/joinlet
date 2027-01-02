import {it,expect,vi} from 'vitest';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {chmod,link,mkdir,mkdtemp,readdir,readFile,realpath,rm,stat,utimes,writeFile} from 'node:fs/promises';
import {Worker} from 'node:worker_threads';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createFsAdapter} from '../fs';
import {StorageConflict} from '../storage';
import {journaledBatch} from './journal';

vi.mock('node:fs/promises',async original=>{const fs=await original<{link:typeof link}>();return {...fs,link:vi.fn(fs.link)};});
vi.mock('node:fs',async original=>{const fs=await original<{statSync:typeof statSync}>();return {...fs,statSync:vi.fn(fs.statSync)};});

/** A batch during which another program writes `b`, after every file was compared and before `b` is replaced. */
async function writtenInBetween(run:(root:string,batch:ReturnType<typeof journaledBatch>)=>Promise<void>) {
 const root=await mkdtemp(join(tmpdir(),'joinlet-between-')),config=await mkdtemp(join(tmpdir(),'joinlet-between-config-'));
 vi.stubEnv('STRUKT_CONFIG_DIR',config);
 try {
  const adapter=createFsAdapter(root);await adapter.write('a','old');await adapter.write('b','old');
  let once=true;
  await run(root,journaledBatch(adapter,root,async path=>{if(once&&path===join(root,'b')){once=false;await writeFile(path,'human');}}));
 } finally {vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});await rm(config,{recursive:true,force:true});}
}

it('does not write over what another program wrote between the comparison and the swap, for a write and a removal',async()=>{
 for(const text of ['new',null])await writtenInBetween(async(root,batch)=>{
  await expect(batch([{path:'b',text,expected:'old'}])).rejects.toThrow('changed while');
  expect(await readFile(join(root,'b'),'utf8')).toBe('human');
 });
});

it('undoes what the batch had written when a later file changed, and leaves no journal in the way',async()=>{
 await writtenInBetween(async(root,batch)=>{
  await expect(batch([{path:'a',text:'new',expected:'old'},{path:'b',text:'new',expected:'old'}])).rejects.toThrow('changed while');
  expect([await readFile(join(root,'a'),'utf8'),await readFile(join(root,'b'),'utf8')]).toEqual(['old','human']);
  await batch([{path:'a',text:'next',expected:'old'},{path:'b',text:'next',expected:'human'}]);
  expect(await readFile(join(root,'b'),'utf8')).toBe('next');
 });
});

async function inRepository(run:(root:string,journals:string)=>Promise<void>) {
 const root=await mkdtemp(join(tmpdir(),'joinlet-crash-')),config=await mkdtemp(join(tmpdir(),'joinlet-crash-config-'));
 vi.stubEnv('STRUKT_CONFIG_DIR',config);
 const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
 try {await run(root,join(config,'repository-journals'));}
 finally {warn.mockRestore();vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});await rm(config,{recursive:true,force:true});}
}

it('undoes a batch stopped by a read-only file, and the next batch is not refused',async()=>{
 await inRepository(async(root,journals)=>{
  const adapter=createFsAdapter(root);for(const path of ['a','b','c'])await adapter.write(path,'old');
  await chmod(join(root,'b'),0o444);
  await expect(adapter.batch!(['a','b','c'].map(path=>({path,text:'new',expected:'old'})))).rejects.toThrow('EACCES');
  expect(await adapter.read('a')).toBe('old');
  expect(await readdir(journals)).toEqual([]);
  await adapter.batch!([{path:'c',text:'next',expected:'old'}]);
  expect(await adapter.read('c')).toBe('next');
 });
});

it.each([
 // name, what each file holds after the crash, what recovery leaves, whether the journal is set aside
 ['a file not yet written stays',{a:'new',b:'old'},{a:'old',b:'old'},false],
 ['a file written from outside stays',{a:'new',b:'old',c:'human'},{a:'old',b:'old',c:'human'},true],
 ['a finished batch is not undone',{a:'new',b:'human'},{a:'new',b:'human'},true],
 ['a finished batch with an unchanged entry is not undone',{a:'new',same:'old'},{a:'new',same:'old'},false],
] as const)('recovery after a kill never refuses: %s',async(_name,onDisk,after,aside)=>{
 await inRepository(async(root,journals)=>{
  const adapter=createFsAdapter(root);
  for(const [path,text] of Object.entries(onDisk))await adapter.write(path,text);
  const key=createHash('sha256').update(await realpath(root)).digest('hex');
  const journal=JSON.stringify(Object.keys(onDisk).map(path=>({path,text:path==='same'?'old':'new',expected:'old'})));
  await mkdir(journals,{recursive:true});
  // The latest one replaces what an earlier recovery set aside.
  await writeFile(join(journals,key+'.kept'),'earlier');
  await writeFile(join(journals,key+'.json'),journal,{mode:0o600});
  await adapter.batch!([{path:'other',text:'x',expected:null}]);
  for(const [path,text] of Object.entries(after))expect(await adapter.read(path)).toBe(text);
  expect(await adapter.read('other')).toBe('x');
  expect((await readdir(journals))).toEqual([key+'.kept']);
  expect(await readFile(join(journals,key+'.kept'),'utf8')).toBe(aside?journal:'earlier');
  if(aside)expect((await stat(join(journals,key+'.kept'))).mode&0o777).toBe(0o600);
 });
});

it('recover removes the temporaries a crash left, not one being written now',async()=>{
 await inRepository(async(root,journals)=>{
  for(const folder of [join(root,'docs'),journals]){
   await mkdir(folder,{recursive:true});
   const old=join(folder,`.joinlet-${crypto.randomUUID()}.tmp`),fresh=join(folder,`.joinlet-${crypto.randomUUID()}.tmp`);
   await writeFile(old,'x');await writeFile(fresh,'x');
   const past=new Date(Date.now()-120_000);await utimes(old,past,past);
   await createFsAdapter(root).recover();
   await expect(stat(old)).rejects.toThrow('ENOENT');
   expect((await stat(fresh)).isFile()).toBe(true);
  }
 });
});

/** A folder whose two files count the batches stored, and its lock. */
async function counted(run:(add:()=>Promise<void>,lock:string,count:()=>Promise<number[]>)=>Promise<void>) {
 await inRepository(async(root,journals)=>{
  const adapter=createFsAdapter(root);for(const path of ['a','b'])await adapter.write(path,'0');
  await mkdir(journals,{recursive:true});
  const add=async()=>{const now=await adapter.read('a');await adapter.batch!(['a','b'].map(path=>({path,text:String(Number(now)+1),expected:now})));};
  await run(add,join(journals,createHash('sha256').update(await realpath(root)).digest('hex')+'.lock'),async()=>[Number(await adapter.read('a')),Number(await adapter.read('b'))]);
 });
}
/** A process that is running, other than this one, and one that has already ended. */
const livePid=String(process.ppid),deadPid=String(spawnSync(process.execPath,['--version']).pid);

it('whoever looks at the lock always finds who is writing',async()=>{
 await counted(async(add,lock)=>{
  const looks=new Int32Array(new SharedArrayBuffer(8));
  const watcher=new Worker(`const {readFileSync}=require('node:fs'),{workerData:{lock,looks},parentPort}=require('node:worker_threads'),seen=new Set();
   while(!Atomics.load(looks,1))try{seen.add(readFileSync(lock,'utf8'));Atomics.add(looks,0,1);}catch{}
   parentPort.postMessage([...seen]);`,{eval:true,workerData:{lock,looks}});
  const seen=new Promise(done=>watcher.once('message',done));
  while(Atomics.load(looks,0)<300)await add();
  Atomics.store(looks,1,1);
  expect(await seen).toEqual([String(process.pid)]);
 });
});

it('two writers are never in together, even when both find a lock left by a process that died',async()=>{
 await counted(async(add,lock,count)=>{
  let stored=0;
  for(let round=0;round<60;round++){
   if(round%2)await writeFile(lock,deadPid);
   for(const result of await Promise.allSettled([add(),add(),add()]))if(result.status==='fulfilled')stored++;else expect(result.reason).toBeInstanceOf(StorageConflict);
   expect(await count()).toEqual([stored,stored]);
  }
  expect(stored).toBeGreaterThanOrEqual(60);
 });
});

it.each([
 // name, what the lock holds, seconds since it was made, whether the folder can be written
 ['a process that is writing',livePid,0,false],
 ['an older version, which has just created it and not yet written its number','',0,false],
 ['an older version that stopped right there','',3,true],
 ['the same, and the clock was set back since','',-3600,true],
 ['a process that died',deadPid,0,true],
 ['a process that died, whose number another program has now',livePid,660,true],
 ['someone it cannot read, so that may be writing',null,3,false],
] as const)('a lock left by %s',async(_name,text,age,free)=>{
 await counted(async(add,lock,count)=>{
  await writeFile(lock,text??livePid);if(text===null)await chmod(lock,0);const made=new Date(Date.now()-age*1000);await utimes(lock,made,made);
  if(free)await add();else await expect(add()).rejects.toThrow(StorageConflict);
  expect(await count()).toEqual(free?[1,1]:[0,0]);
  expect(await readdir(join(lock,'..'))).toHaveLength(free?0:1);
 });
});

// Microseconds between two processes: forced here, because they are too short to come up by themselves.
it('a lock that was gone when it was looked at, and that someone took right after, is not removed',async()=>{
 await counted(async(add,lock,count)=>{
  await writeFile(lock,livePid);
  vi.mocked(statSync).mockImplementationOnce(()=>{throw Object.assign(new Error('gone'),{code:'ENOENT'});});
  await expect(add()).rejects.toThrow(StorageConflict);
  expect([await readFile(lock,'utf8'),await count()]).toEqual([livePid,[0,0]]);
 });
});

it('an abandoned lock is removed in the same step it is looked at: the next one there is someone else\'s',async()=>{
 await counted(async(add,lock)=>{
  let next:string|undefined;await writeFile(lock,deadPid);
  vi.mocked(statSync).mockImplementationOnce(()=>{queueMicrotask(()=>{try{next=readFileSync(lock,'utf8');}catch{}});return {mtimeMs:Date.now()} as ReturnType<typeof statSync>;});
  await add();
  expect(next).not.toBe(deadPid);
 });
});

it('where the disk has no links, the folder is still locked and released',async()=>{
 vi.mocked(link).mockRejectedValue(Object.assign(new Error('not supported'),{code:'ENOTSUP'}));
 try {await counted(async(add,lock,count)=>{
  await add();await add();
  expect(await count()).toEqual([2,2]);
  await writeFile(lock,livePid);
  await expect(add()).rejects.toThrow(StorageConflict);
 });} finally {vi.mocked(link).mockReset();}
});

// A computer that sleeps in the middle of a batch for over ten minutes: another program takes the lock before it goes on.
it.each([
 // when it slept, what an interrupted batch had left there
 ['while it undid an interrupted one','read',[{path:'b',text:'new',expected:'older'}]],
 ['while it compared the files','read',null],
 ['between two files','guard',null],
] as const)('a batch that wakes up after another program took the folder touches nothing more: %s',async(_name,at,left)=>{
 await inRepository(async(root,journals)=>{
  const disk=createFsAdapter(root),prefix=join(journals,createHash('sha256').update(await realpath(root)).digest('hex'));
  for(const path of ['a','b'])await disk.write(path,'old');
  await mkdir(journals,{recursive:true});if(left)await writeFile(prefix+'.json',JSON.stringify(left));
  // The other one undid what was half done and is writing now.
  const sleep=async(path:string)=>{
   if(!path.endsWith('b'))return;
   await writeFile(join(root,'a'),'old');await writeFile(prefix+'.json','theirs');
   await writeFile(prefix+'.lock',livePid);const later=new Date(Date.now()+660_000);await utimes(prefix+'.lock',later,later);
  };
  const adapter=at==='read'?{...disk,read:async(path:string)=>{await sleep(path);return disk.read(path);}}:disk;
  await expect(journaledBatch(adapter,root,at==='guard'?sleep:async()=>{})(['a','b'].map(path=>({path,text:'new',expected:'old'})))).rejects.toThrow(StorageConflict);
  expect([await disk.read('a'),await disk.read('b')]).toEqual(['old','old']);
  expect([await readFile(prefix+'.json','utf8'),await readFile(prefix+'.lock','utf8')]).toEqual(['theirs',livePid]);
  expect(await readdir(journals)).toHaveLength(2);
 });
});

it('a disk that rounds the time of the lock afterwards does not stop the batch, nor keep the folder locked',async()=>{
 await inRepository(async(root,journals)=>{
  await createFsAdapter(root).write('a','old');
  const lock=join(journals,createHash('sha256').update(await realpath(root)).digest('hex')+'.lock');
  await journaledBatch(createFsAdapter(root),root,async()=>{const rounded=new Date(Math.floor(statSync(lock).mtimeMs/2000)*2000-2000);await utimes(lock,rounded,rounded);})([{path:'a',text:'new',expected:'old'}]);
  expect(await readFile(join(root,'a'),'utf8')).toBe('new');
  expect(await readdir(journals)).toEqual([]);
 });
});
