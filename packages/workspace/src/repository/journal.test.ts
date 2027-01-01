import {it,expect,vi} from 'vitest';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createFsAdapter} from '../fs';
import {journaledBatch} from './journal';

it('recovers an interrupted filesystem batch after reopening and preserves later human edits',async()=>{
 const root=await mkdtemp(join(tmpdir(),'joinlet-recovery-')),config=await mkdtemp(join(tmpdir(),'joinlet-recovery-config-'));
 vi.stubEnv('STRUKT_CONFIG_DIR',config);
 try {
  const adapter=createFsAdapter(root);await adapter.write('a','old');await adapter.write('b','old');
  const interrupted=journaledBatch(adapter,root,async path=>{if(path===join(root,'b'))throw Error('interrupted');});
  await expect(interrupted([{path:'a',text:'new',expected:'old'},{path:'b',text:'new',expected:'old'}])).rejects.toThrow('interrupted');
  expect(await readFile(join(root,'a'),'utf8')).toBe('new');
  await createFsAdapter(root).recover();expect(await adapter.read('a')).toBe('old');expect(await adapter.read('b')).toBe('old');
  await expect(interrupted([{path:'a',text:'new',expected:'old'},{path:'b',text:'new',expected:'old'}])).rejects.toThrow();
  await writeFile(join(root,'a'),'human');
  await expect(createFsAdapter(root).recover()).rejects.toThrow('external edit');
  expect(await adapter.read('a')).toBe('human');
 } finally {vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});await rm(config,{recursive:true,force:true});}
});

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
