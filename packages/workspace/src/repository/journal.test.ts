import {it,expect,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {chmod,mkdir,mkdtemp,readdir,readFile,realpath,rm,stat,utimes,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createFsAdapter} from '../fs';
import {journaledBatch} from './journal';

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
 await inRepository(async root=>{
  await mkdir(join(root,'docs'));
  const old=join(root,'docs',`.joinlet-${crypto.randomUUID()}.tmp`),fresh=join(root,`.joinlet-${crypto.randomUUID()}.tmp`);
  await writeFile(old,'x');await writeFile(fresh,'x');
  const past=new Date(Date.now()-120_000);await utimes(old,past,past);
  await createFsAdapter(root).recover();
  await expect(stat(old)).rejects.toThrow('ENOENT');
  expect((await stat(fresh)).isFile()).toBe(true);
 });
});
