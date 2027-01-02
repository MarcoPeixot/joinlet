import { createHash } from 'node:crypto';
import { constants, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { access, chmod, stat, mkdir, readFile, writeFile, rm, link, realpath, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import type { StorageAdapter } from '../storage';
import { StorageConflict } from '../storage';
import type { FileMutation } from './transaction';

export const journalFolder=()=>join(process.env.STRUKT_CONFIG_DIR?.trim()||join(homedir(),'.config','strukt'),'repository-journals');
async function journalPaths(root:string) {
  const canonical=await realpath(root).catch(()=>resolve(root));
  const directory=journalFolder();
  const prefix=join(directory,createHash('sha256').update(canonical).digest('hex'));
  return {directory,lock:prefix+'.lock',journal:prefix+'.json'};
}
/** Explicit recovery before a mutating connection/init. Read-only checks never invoke it. */
export async function recoverJournal(adapter:StorageAdapter,root:string,guard:(path:string)=>Promise<void>) {
  const {journal}=await journalPaths(root);
  if(await readFile(journal,'utf8').catch(()=>null))await journaledBatch(adapter,root,guard)([]);
}

/** As `adapter.read`, without yielding. */
function readNow(target:string):string|null {
  try{return readFileSync(target,'utf8');}
  catch(error){const code=(error as NodeJS.ErrnoException).code;if(code==='ENOENT'||code==='EISDIR')return null;throw error;}
}

/**
 * Replaces `target` whole (`null` removes it) through a temporary file, so a reader never sees it half written. With
 * `expected`, only while it still holds that text: `false` leaves it as someone else wrote it. Keeps the file's mode,
 * refuses a read-only one and writes through a link. The caller checks that `target` may be written; `mine` says, at the
 * last moment, whether it still may.
 */
export async function swapFile(target:string,text:string|null,expected?:string|null,newMode=0o666,mine=()=>true):Promise<boolean> {
  const info=await stat(target).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;});
  if(info)await access(target,constants.W_OK);
  const destination=info&&text!==null?await realpath(target):target;
  if(text!==null)await mkdir(dirname(destination),{recursive:true});
  const temporary=join(dirname(destination),`.joinlet-${crypto.randomUUID()}.tmp`);
  try{
    if(text!==null){
      await writeFile(temporary,text,{mode:info?info.mode&0o777:newMode});
      if(info)await chmod(temporary,info.mode&0o777);
    }
    // No `await` from the comparison to the swap: what another program writes meanwhile is not written over.
    if(expected!==undefined&&readNow(target)!==expected||!mine())return false;
    if(text===null)rmSync(target,{force:true,recursive:true});else renameSync(temporary,destination);
    return true;
  }finally{await rm(temporary,{force:true});}
}

const errno=(error:unknown)=>(error as NodeJS.ErrnoException).code;
const taken=()=>new StorageConflict('Another Joinlet process is writing this repository.');

/** Whether whoever made the lock may still be writing; `null` when it is already gone. */
function isHeld(lock:string):boolean|null {
  let text:string|undefined,made=0;
  try{made=statSync(lock).mtimeMs;text=readFileSync(lock,'utf8');}
  catch(error){if(errno(error)==='ENOENT')return null;}
  const pid=Number(text);
  // Older versions create it empty and write their number right after. No batch takes ten minutes: by then the number is another program's.
  // One that cannot be read may be anyone's.
  if(Math.abs(Date.now()-made)>(pid>0||text===undefined?600_000:2_000))return false;
  if(!(pid>0))return true;
  try{process.kill(pid,0);return true;}catch{return false;}
}

/**
 * Takes the lock, or refuses. It is born with this process's number: found empty, it would pass for abandoned. The result
 * says whether it is still this batch's: a computer that slept in the middle wakes up with a lock others may have taken.
 */
async function takeLock(directory:string,lock:string):Promise<()=>boolean> {
  const mine=join(directory,`.joinlet-${crypto.randomUUID()}.tmp`),pid=String(process.pid);
  try{
    await writeFile(mine,pid,{mode:0o600});
    for(let tries=0;tries<5;tries++){
      try{
        // Where the disk has no links (FAT) it is born empty, as in older versions.
        await link(mine,lock).catch(error=>{if(errno(error)==='EEXIST')throw error;return writeFile(lock,pid,{mode:0o600,flag:'wx'});});
        const made=statSync(lock).mtimeMs;
        // Another lock of this same process is over ten minutes younger. Not to the millisecond: some disks round the time later on.
        return ()=>{try{return readFileSync(lock,'utf8')===pid&&Math.abs(statSync(lock).mtimeMs-made)<300_000;}catch{return false;}};
      }catch(error){if(errno(error)!=='EEXIST')throw error;}
      const held=isHeld(lock);
      if(held)break;
      // No `await` since it was read: two processes that find the same abandoned lock do not remove each other's.
      if(held===false)rmSync(lock,{force:true});
    }
    throw taken();
  }finally{await rm(mine,{force:true}).catch(()=>{});}
}

/** Per-repository durable journal outside Git. CAS recovery never overwrites a subsequent user edit nor refuses. */
export function journaledBatch(adapter: StorageAdapter, root: string, guard: (path: string) => Promise<void>) {
  return async (changes: FileMutation[]) => {
    const {directory,lock,journal}=await journalPaths(root);
    await mkdir(directory,{recursive:true,mode:0o700});
    const mine=await takeLock(directory,lock);
    /** Whoever took the lock undid what was half done and has a journal of its own: from then on nothing here is touched. */
    const drop=(path:string)=>{if(mine())rmSync(path,{force:true});};
    /** Replaces `path` only while it still holds `expected`; `false` leaves it as someone else wrote it. */
    const replace=async(path:string,text:string|null,expected:string|null)=>{
      const target=join(root,path);await guard(target);
      return swapFile(target,text,expected,0o600,mine);
    };
    /** Never refuses: puts back what an interrupted batch wrote, leaves what someone else wrote, and drops the journal. */
    const recover=async(pending:string)=>{
      let entries:FileMutation[]=[];
      // A journal cut short was never followed by a write.
      try{entries=(JSON.parse(pending) as FileMutation[]).filter(change=>change.text!==change.expected);}catch{}
      const found=await Promise.all(entries.map(change=>adapter.read(change.path).catch(()=>undefined)));
      let kept=found.some((text,i)=>text!==entries[i]!.expected&&text!==entries[i]!.text);
      // With no file left as before, the batch had finished: there is nothing to undo.
      if(found.some((text,i)=>text===entries[i]!.expected))for(let i=entries.length-1;i>=0;i--){
        const change=entries[i]!;
        if(found[i]===change.text&&!await replace(change.path,change.expected,change.text).catch(()=>false))kept=true;
      }
      if(!kept||!mine())return drop(journal);
      // The journal is the only copy of what some file held before: set aside, the latest one only.
      const aside=journal.replace(/json$/,'kept');
      await rename(journal,aside);
      console.warn(`Um arquivo mudou por fora durante uma gravação interrompida. O texto anterior está em ${aside}`);
    };
    try{
      const pending=await readFile(journal,'utf8').catch(()=>null);
      if(pending!==null)await recover(pending);
      if(!changes.length)return;
      for(const change of changes)if(await adapter.read(change.path)!==change.expected)throw new StorageConflict(`${change.path} changed before the batch was committed.`);
      if(!await swapFile(journal,JSON.stringify(changes),undefined,0o600,mine))throw taken();
      const applied:FileMutation[]=[];
      try{
        for(const change of changes){
          if(!await replace(change.path,change.text,change.expected))throw new StorageConflict(`${change.path} changed while the batch was being written.`);
          applied.push(change);
        }
      }catch(error){
        // Undone here, journal included; if undoing fails too, the journal stays for the next recovery.
        for(const done of applied.reverse())await replace(done.path,done.expected,done.text);
        drop(journal);
        throw error;
      }
      drop(journal);
    }finally{drop(lock);}
  };
}
