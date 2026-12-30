import { createFocused } from '../app/createFocus';
import { Columns2, FileText, Plus } from 'lucide-react';
import { DocView } from '../docs/DocView';
import { ExportPdf } from '../docs/DocumentsWorkspace';
import { Menu, MenuItem, MenuLabel } from '../ui/Menu';
import { workspace, useWorkspace } from '../workspace/appWorkspace';
import { isViewOnly } from '../workspace/boot';
import { uiText } from '../i18n';
import { activateEditor, keepEditor, splitWithEditor, withoutOpening } from './session';
import { showToast } from '../ui/uiStore';

export default function DocumentEditor({ slug, active, group }: { slug: string; active: boolean; group: string }) {
  const docs = useWorkspace(s => s.data?.manifest.docs ?? []);
  const title = docs.find(d => d.slug === slug)?.title ?? slug;
  const activate = () => activateEditor(group, {kind:'doc',slug});
  return <div className="sk-doc-workspace"><div className="sk-doc-pane" data-active={active} role="region" aria-label={uiText('Documento: {0}',[title])}>
    <DocView slug={slug} active={active} activate={activate} onEdit={() => keepEditor({kind:'doc',slug})} actions={<><ExportPdf slug={slug} title={title} /><Menu label={uiText('Dividir documentos')} trigger={<button type="button" className="sk-doc-action" aria-label={uiText('Dividir documentos')}><Columns2 size={14}/><span>{uiText('Dividir')}</span></button>}>
      <MenuLabel>{uiText('Abrir ao lado')}</MenuLabel>
      {docs.filter(d=>d.slug!==slug).map(d=><MenuItem key={d.slug} icon={<FileText size={14}/>} onSelect={()=>{void splitWithEditor(group,{kind:'doc',slug:d.slug});}}>{d.title}</MenuItem>)}
      {!isViewOnly() && <MenuItem icon={<Plus size={14}/>} onSelect={()=>{void createFocused('doc',()=>withoutOpening(()=>workspace.create('doc',uiText('Sem título'),''))).then(slug=>splitWithEditor(group,{kind:'doc',slug})).catch(()=>showToast(uiText('Não foi possível criar o documento.')));}}>{uiText('Criar documento ao lado')}</MenuItem>}
    </Menu></>}/>
  </div></div>;
}
