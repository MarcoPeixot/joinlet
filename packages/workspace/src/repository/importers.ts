import { autoLayout } from '@strukt/layout';
import { importArchitecture } from '@strukt/dsl/import';
import type { SourceKind, Source } from '../sources';
import { parseSources, printSources, matchesInclude } from '../sources';
import { parseSyncState, printSyncState } from '../syncState';
import { addItem } from '../workspace';
import type { WorkspaceData } from '../workspace';
import { mergeIntoDiagram, unionModels } from '../syncMerge';
import { applyOps } from '@strukt/core';
import { reconcileBoard } from '../board';
import { slugify, uniqueSlug } from '../slug';
import { digest } from './sourceRules';

/** Keep existing portable mapping slugs, which are identifiers rather than titles. */
function addSourceDiagram(data: WorkspaceData, slug: string): WorkspaceData {
  const added = addItem(data, 'diagram', slug);
  if (added.slug === slug) return added.data;
  const diagrams = { ...added.data.diagrams, [slug]: added.data.diagrams[added.slug]! };
  delete diagrams[added.slug];
  const manifest = { ...added.data.manifest, diagrams: added.data.manifest.diagrams.map(item => item.slug === added.slug ? { ...item, slug } : item) };
  return { ...added.data, manifest, diagrams, board: reconcileBoard(data.board, manifest) };
}

function openapiSourceId(path: string): string {
  const legacy = 'repository-openapi-' + path.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
  // Preserve valid identifiers already used by earlier connectors. Hash only paths
  // whose old identifier would be truncated or changed when used as a title.
  return slugify(legacy) === legacy ? legacy : `${slugify(legacy).slice(0, 43).replace(/-+$/, '')}-${digest(path).slice(0, 12)}`;
}

function availableSourceId(preferred: string, taken: ReadonlySet<string>): string {
  return taken.has(preferred) ? uniqueSlug(preferred.slice(0, 56), taken) : preferred;
}

/** Discover only formats with a matching importer; arbitrary YAML is not treated as Kubernetes. */
export async function synchronizeDiscoveredSources(texts: Map<string,string>, data: WorkspaceData, before: Map<string,string|null>, partial = false) {
  const discovered=new Map<SourceKind,string[]>();
  for(const [path,text]of texts){
    let kind:SourceKind|undefined;
    if(/\.tf$/.test(path))kind='terraform';
    else if(/\.d2$/.test(path))kind='d2';
    else if(/\.(mmd|mermaid)$/.test(path))kind='mermaid';
    else if(/\.(likec4|c4)$/.test(path))kind='likec4';
    else if(/\.dsl$/.test(path)&&/\bworkspace\s*\{/.test(text))kind='structurizr';
    else if(/\.(json|ya?ml)$/.test(path)&&/^[\s{]*(?:["']?openapi["']?\s*:)/m.test(text))kind='openapi';
    else if(/\.ya?ml$/.test(path)&&/^apiVersion:\s*\S+/m.test(text)&&/^kind:\s*\S+/m.test(text))kind='kubernetes';
    if(kind)discovered.set(kind,[...(discovered.get(kind)??[]),path]);
  }
  const configured=parseSources(before.get('sources.json')??null);
  if(configured.diagnostics.length)throw Error('Source mappings need repair before repository synchronization.');
  const sources=[...configured.sources];
  const state=parseSyncState(before.get('sync.json')??null);
  if(state.warnings.length)throw Error('Source synchronization baseline needs repair.');
  const pending:string[]=[];
  const ids=new Set(sources.map(source=>source.id));
  const targets=new Set([...data.manifest.diagrams.map(item=>item.slug),...sources.map(source=>source.diagram)]);
  const register=(preferred:string,kind:SourceKind,include:string[])=>{
    const id=availableSourceId(preferred,ids);
    const baseline=state.state.sources[id];
    const diagram=baseline&&data.diagrams[baseline.diagram]?baseline.diagram:availableSourceId(id,targets);
    if(diagram!==id&&!baseline)pending.push(`Existing diagram preserved: ${id}. Discovered source was assigned to ${diagram}; review .arch/sources.json.`);
    const source:Source={id,kind,diagram,mode:'merge',include};
    sources.push(source);ids.add(id);targets.add(diagram);
  };
  for(const [kind,paths]of discovered){
    const missing=paths.filter(path=>!sources.some(s=>s.kind===kind&&matchesInclude(s.include,path)));
    if(!missing.length)continue;
    if(kind==='openapi') {
      for(const path of missing){
        register(openapiSourceId(path),kind,[path]);
      }
      continue;
    }
    const id=`repository-${kind}`;
    const current=sources.find(s=>s.id===id&&s.kind===kind);
    if(current){current.include=[...new Set([...current.include,...missing])].sort();continue;}
    register(id,kind,missing.sort());
  }
  for(const source of sources){
    const matches=[...texts].filter(([path])=>matchesInclude(source.include,path));
    if(!matches.length){pending.push(`No files matched source ${source.id}.`);continue;}
    const groups=source.kind==='openapi'?matches.map(([,text])=>text):[matches.map(([,text])=>text).join(source.kind==='kubernetes'?'\n---\n':'\n')];
    // OpenAPI sources are registered per file in normal use; avoid merging unrelated ids without review.
    if(groups.length>1){pending.push(`Source ${source.id} has multiple OpenAPI files; split its mapping for review.`);continue;}
    const imported=importArchitecture(groups[0]!,source.kind);
    if(!imported.model.order.length&&imported.diagnostics.length){pending.push(`Importer could not analyze ${source.id}.`);continue;}
    if(!data.diagrams[source.diagram]){
      data=addSourceDiagram(data,source.diagram);
    }
    const snapshot=data.diagrams[source.diagram]!,base=state.state.sources[source.id]?.base;
    const found=partial&&base?unionModels([imported.model,base]):imported.model;
    const merged=mergeIntoDiagram(snapshot.model,found,base,source.mode),applied=applyOps(snapshot.model,merged.ops);
    if(!applied.ok)throw Error(applied.error.message);
    pending.push(...merged.notes.map(note=>note.message));
    const nodes=Object.keys(snapshot.layout.nodes).length?{...snapshot.layout.nodes}:await autoLayout(applied.model);let i=0;
    for(const id of applied.model.order)if(!nodes[id]){nodes[id]={x:(i%4)*300,y:Math.floor(i/4)*180};i++;}
    data={...data,diagrams:{...data.diagrams,[source.diagram]:{model:applied.model,layout:{...snapshot.layout,nodes}}}};
    state.state.sources[source.id]={diagram:source.diagram,base:found};
  }
  const files:Record<string,string>={};if(sources.length){files['sources.json']=printSources(sources);files['sync.json']=printSyncState(state.state);}
  return {data,files,pending};
}
