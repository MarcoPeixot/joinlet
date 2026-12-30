import {problemMessage,repositoryMessage} from './repositoryMessages';
import {githubReturn,PullRequestLink,syncCloudRepository} from './repositoryWatch';
import { useEffect, useState, useRef } from 'react';
import { zipFiles } from '@strukt/workspace/zip';
import { downloadBlob } from '../export/png';
import { Check, FolderOpen, GitBranch, LoaderCircle, RefreshCw } from 'lucide-react';
import type { RepositoryStatus } from '@strukt/workspace/repository-contracts';
import { fromServer, getLocale, uiText, loadServerMessages } from '../i18n';
import { agentMcpUrl } from '../chat/ConnectAgent';
import { Button } from '../ui/Button';
import { CopyCode } from '../ui/CopyCode';
import { inputClass } from '../ui/controls';
import { Select } from '../ui/Select';
import { AgentNextStep } from './AgentNextStep';
import { InstallConnector } from './InstallConnector';
import { dismissFolderImport, runFolderImport, useFolderImport } from './folderImport';
import type { AnalyzeProgress } from '../workspace/analyzeFolder.worker';
import { catalogStore } from '../workspace/catalog';
import { requestAuthHeaders } from '../workspace/requestAuth';
import { openConnectedRepository, openFolderPicker } from '../workspace/boot';
import { canPickFolder, pickFolder } from '../workspace/folder';
import { errorText } from '../i18n/errors';
import { ErrorText } from '../ui/ErrorText';

// Its messages may come from the server or a shared package: have both languages at hand.
void loadServerMessages();

const PHASE: Record<string,string> = { queued:'Aguardando análise',folder:'Escolha a pasta no computador',git:'Verificando Git',files:'Lendo arquivos',architecture:'Analisando arquitetura',sync:'Gravando arquitetura',ready:'Arquitetura atualizada',review:'Revisão necessária',paused:'Análise pendente',conflict:'Conflito encontrado',disconnected:'Conector desconectado',error:'Não foi possível sincronizar' };
type Connection = RepositoryStatus & {kind?:'local'|'github';repo?:string;branch?:string;updated?:number;pendingWrites?:number;pullRequest?:{url:string;state:string}};
/** The first architecture has been written; later syncs and AI refinement may still be pending. */
const settled=(c:Connection)=>!!c.persistedRevision&&['ready','paused','review'].includes(c.phase);
// "Paused" with a written architecture only means the optional AI pass has not run: the diagram exists.
const phaseLabel=(c:Connection)=>c.problem==='no_code'?'Sem código para ler: pasta vazia ou ignorada pelo Git':c.phase==='paused'&&c.persistedRevision?'Arquitetura criada':PHASE[c.phase]??c.phase;
/** What the analysis in this browser is doing: a slow connection downloads the parsers and saves for a while. */
function FolderProgress({progress}:{progress?:AnalyzeProgress}) {
  const reading=progress?.phase==='files'&&progress.total>0;
  const label=!progress?uiText('Preparando o analisador…'):reading?uiText('Lendo arquivos: {0} de {1}',[String(progress.completed),String(progress.total)]):progress.phase==='save'?uiText('Salvando no workspace…'):uiText('Lendo e analisando a pasta…');
  return <><p role="status" className="flex items-center gap-2 text-caption text-muted"><LoaderCircle size={12} className="shrink-0 animate-spin"/>{label}</p>{reading&&<progress className="w-full" aria-label={label} max={progress.total} value={progress.completed}/>}<p className="text-caption text-muted">{uiText('A análise roda neste navegador: não recarregue nem troque de workspace até terminar. Fechar este painel não a interrompe.')}</p></>;
}
export function RepositoryConnection({ cloud = false }: { cloud?: boolean }) {
  const [connections,setConnections]=useState<Connection[]>([]),[available,setAvailable]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[path,setPath]=useState(''),[pair,setPair]=useState<string|null>(null),[repos,setRepos]=useState<{name:string;branch:string}[]>([]),[repo,setRepo]=useState(''),[branch,setBranch]=useState(''),[branches,setBranches]=useState<string[]>([]);
  const folderImport=useFolderImport(state=>state.byWorkspace[catalogStore.getState().activeId??'']);
  const analyzing=folderImport?.analyzing??false,imported=folderImport?.files??null;
  const [instructions,setInstructions]=useState(false),[mcp,setMcp]=useState<{url:string;token?:string}|null>(null);
  const [githubConfigured,setGithubConfigured]=useState(false),[githubInstallUrl,setGithubInstallUrl]=useState<string|null>(null),[reposLoaded,setReposLoaded]=useState(false),[githubConnected,setGithubConnected]=useState(false),[connecting,setConnecting]=useState(false);
  const pendingOpen=useRef<string|null>(null);
  const opening=useRef<string|null>(null);
  const autoListed=useRef(false);
  const request=async(path:string,body?:unknown)=>{const response=await fetch(path,body===undefined?{headers:requestAuthHeaders(),signal:AbortSignal.timeout(20_000)}:{method:'POST',headers:{'content-type':'application/json',...requestAuthHeaders()},body:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error ? await fromServer(data.error) : uiText('Não foi possível conectar o repositório.')),{status:response.status,code:data.code});return data;};
  useEffect(()=>{let active=true;const poll=async()=>{try{const data=await request('/api/repositories');const shown=cloud?await syncCloudRepository<Connection>(data.connections):data.connections;if(active){setAvailable(true);setConnections(shown);setGithubConfigured(data.githubConfigured===true);setGithubInstallUrl(data.githubInstallUrl??null);setGithubConnected(data.githubConnected===true);}}catch{if(active)setAvailable(false);}};void poll();const timer=setInterval(()=>void poll(),1500);return()=>{active=false;clearInterval(timer);};},[]);
  const run=async(work:()=>Promise<void>)=>{setBusy(true);setError(null);try{await work();}catch(error){setError(errorText(error));}finally{setBusy(false);}};
  const connect=async(dir:string)=>{const job=await request('/api/repositories',{dir,locale:getLocale()});pendingOpen.current=job.id;setConnections([job]);};
  useEffect(()=>{
    const job=connections.find(c=>c.id===pendingOpen.current&&c.persistedRevision&&['ready','paused','review'].includes(c.phase));
    if(cloud||!job||opening.current)return;
    opening.current=job.id;
    void run(async()=>{
      try{
        let opened;
        try{opened=await request(`/api/repositories/${job.id}/open`,{});}
        catch(error){
          // A stale poll may precede a new analysis; retry only after another completed status.
          if((error as {status?:number}).status===409)return;
          pendingOpen.current=null;throw error;
        }
        if(pendingOpen.current!==job.id)return;
        pendingOpen.current=null;
        await openConnectedRepository(opened.root);
      }finally{opening.current=null;}
    });
  },[connections,cloud]);
  // Already authorized (now or earlier): list the repositories without another click; if that fails the button offers authorization again.
  useEffect(()=>{
    if(!cloud||!githubConfigured||!githubConnected||reposLoaded||connections.length>0||autoListed.current)return;
    autoListed.current=true;
    void listRepos().catch(error=>{setGithubConnected(false);setError(errorText(error));});
  },[cloud,githubConfigured,githubConnected,reposLoaded,connections.length]);
  const pick=()=>run(async()=>{if(!available){setInstructions(true);return;}const result=await request('/api/repositories/pick',{});if(result.path){setPath(result.path);await connect(result.path);}});
  // The picker needs the click's user gesture: it is the first thing the handler does.
  const analyzeFolder=()=>run(async()=>{const handle=await pickFolder('read');if(!handle)return;await runFolderImport(handle);});
  const listRepos=async()=>{const data=await request('/api/repositories/github/repos');setRepos(data.repos);setReposLoaded(true);if(data.repos.length===1)await chooseRepo(data.repos[0].name,data.repos);};
  const authorize=()=>run(async()=>{const auth=await request('/api/repositories/github/authorize',{});window.location.assign(auth.url);});
  const loadRepos=()=>run(async()=>{try{await listRepos();}catch(error){if(!['github_authorization_required','github_authorization_expired'].includes((error as {code?:string}).code??''))throw error;const auth=await request('/api/repositories/github/authorize',{});window.location.assign(auth.url);}});
  const chooseRepo=async(name:string,list=repos)=>{setRepo(name);setBranch(list.find(r=>r.name===name)?.branch??'');const data=await request(`/api/repositories/github/branches?repo=${encodeURIComponent(name)}`);setBranches(data.branches);};
  return <section className="flex flex-col gap-3 rounded-panel border border-line bg-panel p-3">
    <h2 className="text-title font-semibold">{uiText('Repositório e sincronização')}</h2>
    <p className="text-caption text-muted">{uiText('Abra a arquitetura existente ou gere .arch a partir do código e dos documentos do projeto.')}</p>
    {!cloud&&<>
      <Button disabled={busy} icon={<FolderOpen size={14}/>} onClick={()=>void pick()}>{uiText('Conectar pasta')}</Button>
      {available&&<form className="flex gap-2" onSubmit={event=>{event.preventDefault();void run(()=>connect(path));}}><input className={`${inputClass} min-w-0 flex-1`} aria-label={uiText('Pasta local')} value={path} onChange={event=>setPath(event.target.value)} placeholder={uiText('Selecione uma pasta ou informe o caminho')}/><Button type="submit" disabled={busy||!path.trim()}>{uiText('Conectar')}</Button></form>}
      {instructions&&<><InstallConnector/><CopyCode text="joinlet open" label={uiText('Copiar comando de conexão')}/></>}
      {!available&&canPickFolder()&&<Button variant="secondary" onClick={()=>void openFolderPicker()}>{uiText('Abrir pasta no navegador (limitado)')}</Button>}
      {!available&&<p className="text-caption text-muted">{canPickFolder()?uiText('Acesso direto do navegador: salva .arch; Git e acompanhamento em segundo plano exigem o conector.'):uiText('Execute joinlet open no computador para habilitar pasta, Git e análise do projeto.')}</p>}
      {!available&&!instructions&&<InstallConnector/>}
    </>}
    {cloud&&(githubReturn()==='denied'||githubReturn()==='failed')&&<div role="alert" className="flex flex-col items-start gap-2 text-caption"><p>{uiText(githubReturn()==='denied'?'Você cancelou a autorização no GitHub. Nada mudou.':'O GitHub não concluiu a autorização. Nada mudou.')}</p><Button size="sm" disabled={busy} onClick={()=>void authorize()}>{uiText('Tentar de novo')}</Button></div>}
    {cloud&&available&&connections.length===0&&<>
      {canPickFolder()&&<>
        <Button variant="primary" disabled={busy||analyzing} icon={<FolderOpen size={14}/>} onClick={()=>void analyzeFolder()}>{uiText('Escolher pasta do projeto')}</Button>
        <p className="text-caption text-muted">{uiText('O código é analisado neste computador e não é enviado. Vão para o workspace o diagrama, os documentos do projeto e as linhas citadas como evidência.')}</p>
        {analyzing&&<FolderProgress progress={folderImport?.progress}/>}
        {imported!==null&&<><p role="status" className="flex items-center gap-2 text-caption"><Check size={12} className="shrink-0"/>{uiText('Arquitetura criada a partir de {0} arquivos. Para atualizar, escolha a pasta de novo.',[String(imported)])}</p><AgentNextStep url={agentMcpUrl()??window.location.origin+'/mcp'}/><Button size="sm" variant="ghost" className="self-start" onClick={()=>dismissFolderImport()}>{uiText('Fechar aviso')}</Button></>}
      </>}
      <p className="text-caption text-muted">{canPickFolder()?uiText('Para manter a pasta sincronizada sozinha, use o conector do Joinlet.'):uiText('Este navegador não abre pastas: use o conector do Joinlet.')}</p>
      <InstallConnector/>
      <p className="text-caption text-muted">{uiText('Depois, na pasta do projeto, rode este comando e autorize no navegador:')}</p>
      <CopyCode text={window.location.origin==='https://app.joinlet.co'?'joinlet connect':`joinlet connect --cloud-url ${window.location.origin}`} label={uiText('Copiar comando')}/>
      {!canPickFolder()&&<p className="flex items-center gap-2 text-caption text-muted"><LoaderCircle size={12} className="shrink-0 animate-spin"/>{uiText('Aguardando o comando. Esta tela avança sozinha quando a pasta conectar.')}</p>}
      <Button variant="secondary" disabled={busy} icon={<FolderOpen size={14}/>} onClick={()=>void run(async()=>{const result=await request('/api/connectors/pairing',{locale:getLocale()});setPair(result.code);})}>{uiText('Computador sem navegador: gerar código')}</Button>
      {pair&&<div className="text-caption"><p>{uiText('Execute no computador. O código expira em dez minutos.')}</p><CopyCode text={`joinlet connect --cloud-url ${window.location.origin} --pair ${pair}`} label={uiText('Copiar comando de conexão')}/></div>}
      {repos.length===0&&(githubConnected&&!reposLoaded?<p className="flex items-center gap-2 text-caption text-muted"><LoaderCircle size={12} className="shrink-0 animate-spin"/>{uiText('Carregando seus repositórios…')}</p>:<Button variant="secondary" disabled={busy||!githubConfigured} icon={<GitBranch size={14}/>} onClick={()=>void loadRepos()}>{uiText('Conectar repositório GitHub')}</Button>)}
      {!githubConfigured&&<p className="text-caption text-muted">{uiText('A conexão com GitHub ainda não foi habilitada pelo administrador do Joinlet.')}</p>}
      {githubConfigured&&reposLoaded&&repos.length===0&&<p className="text-caption text-muted">{uiText('Nenhum repositório com acesso de escrita foi encontrado. Instale a GitHub App nos repositórios desejados e confira suas permissões.')}</p>}
      {githubInstallUrl&&<a href={githubInstallUrl} target="_blank" rel="noreferrer" className="text-caption underline">{uiText('Instalar ou configurar a GitHub App')}</a>}
      {repos.length>0&&<><Select label={uiText('Repositório GitHub')} placeholder={uiText('Escolher repositório')} value={repo} options={repos.map(r=>r.name)} onChange={name=>void run(()=>chooseRepo(name))}/><Select label={uiText('Branch do repositório')} value={branch} options={branches} onChange={setBranch} disabled={!repo}/><Button variant="primary" disabled={busy||!repo||!branch} icon={connecting?<LoaderCircle size={14} className="animate-spin"/>:undefined} onClick={()=>void run(async()=>{setConnecting(true);try{const result=await request('/api/repositories/github',{repo,branch,locale:getLocale()});setConnections([result]);}finally{setConnecting(false);}})}>{connecting?uiText('Conectando ao GitHub…'):uiText('Analisar e conectar')}</Button></>}
    </>}
    {connections.map(connection=><div key={connection.id} className="flex flex-col gap-2 border-t border-line pt-3">
      <p role="status" className="flex items-center gap-2 font-medium">{['queued','files','architecture','sync'].includes(connection.phase)&&<LoaderCircle size={14} className="animate-spin"/>}{settled(connection)&&connection.phase!=='review'&&<Check size={14} className="text-accent"/>}{uiText(phaseLabel(connection))}</p>
      {(connection.repo||connection.root)&&<p className="break-all font-mono text-caption">{connection.repo??connection.root}{connection.branch?` · ${connection.branch}`:''}</p>}
      {connection.total>0&&<progress className="w-full" max={connection.total} value={connection.completed}/>}
      {connection.analyzedRevision&&<p className="text-caption text-muted">{uiText('Revisão analisada')}: {connection.analyzedRevision.slice(0,12)}</p>}
      {cloud&&connection.pendingWrites!==undefined&&connection.pendingWrites>0&&<p className="text-caption text-muted">{uiText(connection.kind==='local'?'Alterações salvas no cloud; aguardando gravação na pasta.':'Alterações salvas no cloud; publicação no Git pendente.')}</p>}
      {connection.persistedRevision&&<p className="text-caption text-muted">{uiText(connection.kind==='github'?'Último commit publicado':'Arquivos gravados na pasta')}: {connection.persistedRevision.slice(0,12)}</p>}
      {connection.git&&<p className="text-caption text-muted">{connection.git.version}{connection.git.branch?' · '+connection.git.branch:''}{connection.git.upstream?` · ↑${connection.git.ahead??'?'} ↓${connection.git.behind??'?'}`:''}{connection.git.repository&&!connection.git.remoteFresh?' · '+uiText('Atualidade do remoto não confirmada'):''}</p>}
      {connection.git&&!connection.git.repository&&<p className="text-caption text-muted">{uiText(connection.git.available?'Pasta sem Git; a sincronização local continua disponível.':'Git não está instalado; a sincronização da pasta continua disponível.')}</p>}
      <p className="text-caption text-muted">{uiText('Cobertura parcial: fontes reconhecidas e evidências verificadas.')}</p>
      {connection.pending.map(p=><p key={p} className="text-caption text-muted">{repositoryMessage(p)}</p>)}
      {connection.error&&<p role="alert" className="text-caption text-danger">{problemMessage(connection)}</p>}
      {connection.problem==='authorization'&&<Button size="sm" disabled={busy} onClick={()=>void authorize()}>{uiText('Autorizar GitHub de novo')}</Button>}
      {connection.pullRequest&&<PullRequestLink pull={connection.pullRequest}/>}
      {connection.proposals.map(p=><details key={p.id} className="text-caption"><summary>{p.summary}</summary><p>{p.reason}</p><div className="flex gap-2 py-2">{p.ops.length>0&&<Button size="sm" disabled={busy} onClick={()=>void run(async()=>{await request(`/api/repositories/${connection.id}/proposals/${p.id}`,{action:'apply'});})}>{uiText('Aplicar proposta')}</Button>}<Button size="sm" variant="ghost" disabled={busy} onClick={()=>void run(async()=>{await request(`/api/repositories/${connection.id}/proposals/${p.id}`,{action:'dismiss'});})}>{uiText('Dispensar')}</Button></div>{p.refs.map(r=><code className="block" key={`${r.path}:${r.line}`}>{r.path}:{r.line}</code>)}</details>)}
      {settled(connection)&&<AgentNextStep url={agentMcpUrl()??window.location.origin+'/mcp'}/>}
      <div className="flex flex-wrap gap-2">
        {!cloud&&connection.persistedRevision&&<Button size="sm" onClick={()=>void run(async()=>{const opened=await request(`/api/repositories/${connection.id}/open`,{});await openConnectedRepository(opened.root);})}>{uiText('Abrir arquitetura')}</Button>}
        {cloud&&connection.kind==='local'&&<Button size="sm" onClick={()=>void run(async()=>{await request(`/api/repositories/${connection.id}/pick`,{});})}>{uiText('Escolher pasta')}</Button>}
        {cloud&&<Button size="sm" variant="ghost" onClick={()=>void run(async()=>{const archive=await request(`/api/repositories/${connection.id}/archive`);downloadBlob(new Blob([zipFiles(archive.files)],{type:'application/zip'}),'joinlet-previous-workspace.zip');})}>{uiText('Exportar workspace anterior')}</Button>}
        <Button size="sm" variant="secondary" icon={<RefreshCw size={13}/>} onClick={()=>void run(async()=>{await request(`/api/repositories/${connection.id}/sync`,{});})}>{uiText('Sincronizar')}</Button>
        <Button size="sm" variant="ghost" onClick={()=>void run(async()=>{setMcp(cloud?await request(`/api/repositories/${connection.id}/mcp`,{}):{url:window.location.origin+'/mcp'});})}>{uiText('Token MCP (avançado)')}</Button>
        <Button size="sm" variant="ghost" onClick={()=>void run(async()=>{await request(`/api/repositories/${connection.id}/disconnect`,{});setConnections(connections.filter(c=>c.id!==connection.id));})}>{uiText('Desconectar')}</Button>
      </div>
    </div>)}
    {mcp&&<div className="text-caption"><p>{uiText('Para agentes sem login: use esta URL e o token. Guarde o token fora do repositório.')}</p><CopyCode text={mcp.url} label={uiText('Copiar URL MCP')}/>{mcp.token&&<CopyCode text={`Authorization: Bearer ${mcp.token}`} label={uiText('Copiar autorização MCP')}/>}</div>}
    {error&&<p role="alert" className="text-caption text-danger"><ErrorText text={repositoryMessage(errorText(error))} /></p>}
  </section>;
}
