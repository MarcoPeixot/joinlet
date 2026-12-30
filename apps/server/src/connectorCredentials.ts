import { mkdir, readFile, readdir, writeFile, chmod, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest } from '@strukt/workspace/repository-reader';
import type { Sent } from './connectorScan';
import { say } from './terminal';

export interface ConnectorCredentials { id:string;token:string;root?:string;locale?:string;workspaceName?:string }
/** What `joinlet status` reads: written by the running connector, holds no secrets. */
export interface ConnectorStatus { seenAt:number;syncedAt?:number;phase?:string;pending?:string[];proposals?:number;error?:string;pid?:number }
const connectorsDirectory=()=>join(process.env.STRUKT_CONFIG_DIR?.trim()||join(homedir(),'.config','strukt'),'connectors');
const paths=(origin:string)=>{
  const directory=connectorsDirectory();
  const prefix=digest(origin).slice(0,16);
  return {directory,prefix,current:join(directory,prefix+'.json'),saved:(id:string)=>join(directory,`${prefix}-${digest(id).slice(0,16)}.json`)};
};
async function read(path:string,origin:string):Promise<ConnectorCredentials|null> {
  try{const value=JSON.parse(await readFile(path,'utf8'));return value.origin===origin&&typeof value.id==='string'&&typeof value.token==='string'&&(value.root===undefined||typeof value.root==='string')?value:null;}catch{return null;}
}
async function save(path:string,origin:string,value:ConnectorCredentials) {
  const pending=path+'.'+randomUUID()+'.tmp';
  try {await writeFile(pending,JSON.stringify({...value,origin}),{mode:0o600});await chmod(pending,0o600);await rename(pending,path);}
  finally {await rm(pending,{force:true});}
}
/** Keep each paired workspace independently; the legacy file remains the last-used connection. */
export async function saveConnectorCredentials(origin:string,value:ConnectorCredentials) {
  const p=paths(origin);await mkdir(p.directory,{recursive:true,mode:0o700});
  const previous=await read(p.current,origin);
  if(previous&&previous.id!==value.id)await save(p.saved(previous.id),origin,previous);
  await save(p.saved(value.id),origin,value);await save(p.current,origin,value);
}
export async function loadConnectorCredentials(origin:string,root?:string|null):Promise<ConnectorCredentials> {
  const p=paths(origin),current=await read(p.current,origin);
  if(!root){if(current)return current;throw Error(say('Pareie este computador antes, com um código gerado no Joinlet.','Pair this computer with a code from Joinlet first.'));}
  const saved=await readdir(p.directory).catch(()=>[]),matches=new Map<string,ConnectorCredentials>();
  for(const path of saved.filter(path=>path.startsWith(p.prefix)&&path.endsWith('.json'))) {
    const value=await read(join(p.directory,path),origin);
    if(value?.root&&resolve(value.root)===resolve(root))matches.set(value.id,value);
  }
  if(matches.size===1)return [...matches.values()][0]!;
  if(matches.size>1)throw Error(say('Esta pasta está pareada com vários workspaces. Gere um código novo no workspace que você quer abrir.','This folder is paired with several workspaces. Use a new pairing code from the workspace you want to open.'));
  if(current&&!current.root)return current;
  throw Error(say('Esta pasta não está pareada com o Joinlet. Use o comando de pareamento do workspace dela.','This folder is not paired with Joinlet. Use the pairing command from its workspace.'));
}

/** Origins this folder was already connected to. */
export async function connectorOrigins(root:string):Promise<string[]> {
  const directory=connectorsDirectory(),found=new Set<string>();
  for(const name of await readdir(directory).catch(()=>[] as string[])) {
    if(!name.endsWith('.json'))continue;
    try{const value=JSON.parse(await readFile(join(directory,name),'utf8'));if(typeof value.origin==='string'&&typeof value.root==='string'&&resolve(value.root)===resolve(root))found.add(value.origin);}catch{/* unreadable files are not connections */}
  }
  return [...found].sort();
}
/** What the connector last sent and where the folder's Git was, so that a later run can tell what was deleted while it was off. */
export interface SentMemory { root:string;arch:string;head:string|null;moves:number;paths:string[];seen?:Record<string,Sent> }
const sentPath=(origin:string,id:string)=>{const p=paths(origin);return join(p.directory,`${p.prefix}-${digest(id).slice(0,16)}.sent`);};
export async function saveSentMemory(origin:string,id:string,memory:SentMemory) {
  await mkdir(connectorsDirectory(),{recursive:true,mode:0o700});
  const path=sentPath(origin,id),pending=path+'.'+randomUUID()+'.tmp';
  try {await writeFile(pending,JSON.stringify(memory),{mode:0o600});await rename(pending,path);}
  finally {await rm(pending,{force:true});}
}
export async function loadSentMemory(origin:string,id:string):Promise<SentMemory|null> {
  try{const value=JSON.parse(await readFile(sentPath(origin,id),'utf8'));return typeof value.root==='string'&&Array.isArray(value.paths)&&value.paths.every((path:unknown)=>typeof path==='string')?value:null;}catch{return null;}
}
const statusPath=(origin:string,id:string)=>{const p=paths(origin);return join(p.directory,`${p.prefix}-${digest(id).slice(0,16)}.status`);};
export async function saveConnectorStatus(origin:string,id:string,status:ConnectorStatus) {
  await mkdir(connectorsDirectory(),{recursive:true,mode:0o700});
  const path=statusPath(origin,id),pending=path+'.'+randomUUID()+'.tmp';
  try {await writeFile(pending,JSON.stringify(status),{mode:0o600});await rename(pending,path);}
  finally {await rm(pending,{force:true});}
}
export async function readConnectorStatus(origin:string,id:string):Promise<ConnectorStatus|null> {
  try{const value=JSON.parse(await readFile(statusPath(origin,id),'utf8'));return typeof value.seenAt==='number'?value:null;}catch{return null;}
}
