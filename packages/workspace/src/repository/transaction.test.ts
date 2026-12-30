import { describe,expect,it } from 'vitest';
import { createMemoryAdapter } from '../storage';
import { writeBatch } from './transaction';

describe('architecture batch coordination',()=>{
 it('checks every expected file before writing any file',async()=>{
  const adapter=createMemoryAdapter({a:'old',b:'human'});
  await expect(writeBatch(adapter,[{path:'a',expected:'old',text:'new'},{path:'b',expected:'old',text:'new'}])).rejects.toThrow('changed');
  expect(await adapter.read('a')).toBe('old');expect(await adapter.read('b')).toBe('human');
 });
 it('rolls back its partial batch while preserving a concurrent external edit',async()=>{
  const adapter=createMemoryAdapter({a:'old',b:'old'}),write=adapter.write;
  adapter.write=async(path,text)=>{if(path==='b'){await write('a','human');throw Error('write failed');}await write(path,text);};
  await expect(writeBatch(adapter,[{path:'a',expected:'old',text:'new'},{path:'b',expected:'old',text:'new'}])).rejects.toThrow('write failed');
  expect(await adapter.read('a')).toBe('human');expect(await adapter.read('b')).toBe('old');
 });
 it('takes removing an already removed file as done, and never writes it back on rollback',async()=>{
  const adapter=createMemoryAdapter({a:'old'}),write=adapter.write;
  adapter.write=async(path,text)=>{if(path==='a')throw Error('write failed');await write(path,text);};
  await expect(writeBatch(adapter,[{path:'gone',expected:'old text',text:null},{path:'a',expected:'old',text:'new'}])).rejects.toThrow('write failed');
  expect(await adapter.read('gone')).toBeNull();
 });
 it('asks a remote adapter for one snapshot instead of one read per file',async()=>{
  const adapter=createMemoryAdapter({a:'old',b:'old'}),read=adapter.read;
  let snapshots=0,reads=0;
  adapter.read=async(path)=>{reads++;return read(path);};
  adapter.snapshot=async()=>{snapshots++;return read;};
  await writeBatch(adapter,[{path:'a',expected:'old',text:'new'},{path:'b',expected:'old',text:'new'}]);
  expect([snapshots,reads]).toEqual([1,0]);
  expect(await read('b')).toBe('new');
 });
});
