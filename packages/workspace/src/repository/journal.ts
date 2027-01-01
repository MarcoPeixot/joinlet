import { createHash } from 'node:crypto';
import { constants, readFileSync, renameSync, rmSync } from 'node:fs';
import { access, chmod, stat, mkdir, readFile, writeFile, rm, open, realpath, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import type { StorageAdapter } from '../storage';
import { StorageConflict } from '../storage';
import type { FileMutation } from './transaction';

async function journalPaths(root:string) {
  const canonical=await realpath(root).catch(()=>resolve(root));
  const directory=join(process.env.STRUKT_CONFIG_DIR?.trim()||join(homedir(),'.config','strukt'),'repository-journals');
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
 * refuses a read-only one and writes through a link. The caller checks that `target` may be written.
 */
export async function swapFile(target:string,text:string|null,expected?:string|null,newMode=0o666):Promise<boolean> {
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
    if(expected!==undefined&&readNow(target)!==expected)return false;
    if(text===null)rmSync(target,{force:true,recursive:true});else renameSync(temporary,destination);
    return true;
  }finally{await rm(temporary,{force:true});}
}

/** Per-repository durable journal outside Git. CAS recovery never overwrites a subsequent user edit nor refuses. */
export function journaledBatch(adapter: StorageAdapter, root: string, guard: (path: string) => Promise<void>) {
  return async (changes: FileMutation[]) => {
    const {directory,lock,journal}=await journalPaths(root);
    await mkdir(directory,{recursive:true,mode:0o700});
    let handle;
    try{handle=await open(lock,'wx',0o600);await handle.writeFile(String(process.pid));}
    catch(error){
      if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
      const pid=Number(await readFile(lock,'utf8').catch(()=>''));let alive=false;
      if(Number.isSafeInteger(pid)&&pid>0)try{process.kill(pid,0);alive=true;}catch{}
      if(alive)throw new StorageConflict('Another Joinlet process is writing this repository.');
      await rm(lock,{force:true});handle=await open(lock,'wx',0o600);await handle.writeFile(String(process.pid));
    }
    /** Replaces `path` only while it still holds `expected`; `false` leaves it as someone else wrote it. */
    const replace=async(path:string,text:string|null,expected:string|null)=>{
      const target=join(root,path);await guard(target);
      return swapFile(target,text,expected,0o600);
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
      if(!kept)return rm(journal,{force:true});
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
      await swapFile(journal,JSON.stringify(changes),undefined,0o600);
      const applied:FileMutation[]=[];
      try{
        for(const change of changes){
          if(!await replace(change.path,change.text,change.expected))throw new StorageConflict(`${change.path} changed while the batch was being written.`);
          applied.push(change);
        }
      }catch(error){
        // Undone here, journal included; if undoing fails too, the journal stays for the next recovery.
        for(const done of applied.reverse())await replace(done.path,done.expected,done.text);
        await rm(journal,{force:true});
        throw error;
      }
      await rm(journal,{force:true});
    }finally{await handle.close();await rm(lock,{force:true});}
  };
}
