import { beforeLocaleChange, uiText } from './i18n';
import { errorText } from './i18n/errors';
import { workspace } from './workspace/appWorkspace';
import { emptyModel } from '@strukt/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './styles/fonts';
import './styles/app.css';
import './styles/diagram.css';
import { App } from './App';
import { arriving } from './app/postVisit';
import { askForIcons } from './diagram/icons/registry';
import { diagramStore } from './state/appStore';
import { createRouteRunner } from './state/routeRunner';
import { startRouting } from './state/routing';
import { bootWorkspace, guardUnsavedChanges, getBootPhase, collaborationSession, createBrowserWorkspace, pristineExamples } from './workspace/boot';
import { isBrowserPreview } from './settings/publicAccess';
import { showToast } from './ui/uiStore';
import { startAnalytics, analyticsEditorReady, analyticsEdit, trackAnalytics } from './analytics/client';

beforeLocaleChange(async () => {
  const { flushCodeEdits, hasUnappliedCodeEdits } = await import('./code/registry');
  const { flushSketchEdits } = await import('./sketch/registry');
  await flushCodeEdits();
  if (hasUnappliedCodeEdits()) throw new Error(uiText('Corrija o código antes de trocar o idioma.'));
  flushSketchEdits();
  const { chatStore } = await import('./chat/session');
  chatStore.getState().stop();
  await workspace.flush();
});

const route = createRouteRunner();
startRouting(diagramStore, route);
startAnalytics();
diagramStore.subscribe((next, previous) => {
  if (next.model !== previous.model && next.past !== previous.past && next.past.length > 0) analyticsEdit('diagram', next.model.order.length > 0);
});
guardUnsavedChanges();
void bootWorkspace().then(async () => {
  if (getBootPhase().kind === 'ready') analyticsEditorReady();
  else if (getBootPhase().kind === 'failed') trackAnalytics('editor_failed', true);
  const url = new URL(location.href);
  if (url.searchParams.get('settings') === 'ai' && getBootPhase().kind === 'ready') {
    (await import('./settings/store')).openSettings('ai');
    url.searchParams.delete('settings'); history.replaceState(null, '', url);
  }
  if (url.searchParams.get('example') !== 'orders' || getBootPhase().kind !== 'ready' || collaborationSession()) return;
  const { modelFor, POSITIONS } = await import('./landing/model');
  const applied = url.searchParams.get('stage') === 'applied';
  const source = modelFor(applied ? 'applied' : 'idle');
  const elements = Object.fromEntries(Object.entries(source.elements).map(([id, element]) => [id, { ...element, label: uiText(element.label ?? id) }]));
  let inNewWorkspace = false;
  const { openingExample } = await import('./auth/drafts');
  await openingExample(async () => {
  if (!isBrowserPreview()) {
    try {
      await createBrowserWorkspace(uiText('Exemplo do Joinlet'));
      inNewWorkspace = true;
    } catch (error) {
      if ((error as { code?: unknown })?.code !== 'WORKSPACE_LIMIT_REACHED') throw error;
    }
  }
  await workspace.create('diagram', uiText('Pedidos'), { model: { ...source, elements }, layout: { nodes: Object.fromEntries(Object.entries(POSITIONS).filter(([id]) => id in elements)), edges: {} } });
  await workspace.flush();
  }, pristineExamples());
  url.searchParams.delete('example'); url.searchParams.delete('stage');
  history.replaceState(null, '', url);
  showToast(inNewWorkspace ? uiText('Exemplo aberto em um novo workspace.') : uiText('Exemplo aberto no workspace atual.'));
}).catch(error => showToast(errorText(error)));
// A post's link: what the lines and the icons are drawn with comes along, not after the first drawing. These three files are
// large and a server sends in the order it was asked: 50 ms put them behind what the drawing waits for and the text's font.
if (arriving()) setTimeout(() => { route(emptyModel(), {}).catch(() => {}); askForIcons(); }, 50);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
