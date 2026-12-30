/** The item lists of `strukt.json` as a folder and the Joinlet synchronize. Each costs no more than the lists' size. */
import { itemPaths, printManifest, type Manifest } from '@strukt/workspace';

const LISTS=[['diagrams','diagram'],['docs','doc'],['sketches','sketch']] as const;
type Entry=Manifest['docs'][number];
/** A list being added to: inserting after an item moves nothing. */
interface Link {entry?:Entry;next?:Link}

/** `next` with the items of `before` it no longer lists although `stays` says their file is still there. */
export function keepListed(next:string,before:string,stays:(main:string)=>boolean):string {
  let out:Manifest,old:Manifest;
  try{out=JSON.parse(next);old=JSON.parse(before);}catch{return next;}
  let kept=false;
  for(const [list,kind] of LISTS){
    const head:Link={},bySlug=new Map<string,Link>();
    let tail=head,added=false;
    for(const entry of out[list]??[]){tail=tail.next={entry};if(!bySlug.has(entry.slug))bySlug.set(entry.slug,tail);}
    let after=head;
    for(const entry of old[list]??[]){
      const at=bySlug.get(entry.slug);
      if(at){after=at;continue;}
      if(!stays(itemPaths(kind,entry.slug)[0]!))continue;
      after=after.next={entry,next:after.next};bySlug.set(entry.slug,after);added=true;
    }
    if(!added)continue;
    const items:Entry[]=[];
    for(let link=head.next;link;link=link.next)items.push(link.entry!);
    out[list]=items;kept=true;
  }
  return kept?printManifest(out):next;
}
/** The manifest without the items whose main file `gone` picks. */
export function unlist(manifest:string,gone:(main:string)=>boolean):string {
  let listed:Manifest;
  try{listed=JSON.parse(manifest);}catch{return manifest;}
  let next=manifest;
  for(const [list,kind] of LISTS){
    const rest=(listed[list]??[]).filter(entry=>!gone(itemPaths(kind,entry.slug)[0]!));
    if(rest.length<(listed[list]??[]).length){listed={...listed,[list]:rest};next=printManifest(listed);}
  }
  return next;
}
/** Every file of the items a manifest lists, among the ones that exist. */
export function listedFiles(manifest:string,existing:string[]):string[] {
  let listed:Manifest;
  try{listed=JSON.parse(manifest);}catch{return [];}
  // A diagram's files are every `diagrams/<slug>.*`: grouped once, under each prefix that ends at a dot.
  const known=new Set(existing),diagrams=new Map<string,string[]>();
  for(const path of existing){
    if(!path.startsWith('diagrams/'))continue;
    for(let dot=path.indexOf('.',9);dot>=0;dot=path.indexOf('.',dot+1)){
      const slug=path.slice(9,dot),files=diagrams.get(slug);
      if(files)files.push(path);else diagrams.set(slug,[path]);
    }
  }
  return LISTS.flatMap(([list,kind])=>(listed[list]??[]).flatMap(entry=>kind==='diagram'?diagrams.get(`${entry.slug}`)??[]:itemPaths(kind,entry.slug).filter(path=>known.has(path))));
}
