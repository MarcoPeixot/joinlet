import { A2uiSurface, MarkdownComponentContext } from '@a2ui/react';
import { Catalog, MessageProcessor } from '@a2ui/web_core';
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1';
import { A2UI_COMPONENTS, A2UI_FUNCTIONS } from '@strukt/core';
import { useMemo, useRef } from 'react';
import { uiText } from '../../i18n';
import { renderMarkdown, useMarkdownReady } from '../../docs/markdown';
import { actionMessage } from './action';
import './a2ui.css';

/**
 * The A2UI renderer (Apache-2.0, https://a2ui.org) restricted to the catalog the chat's prompt offers: the basic
 * catalog's layout, text and input components and its pure functions. Image, Video, AudioPlayer, Icon and Modal are
 * not in it, nor is `openUrl`, so nothing the model writes can make the browser fetch a URL or open one.
 */
const components = new Set<string>(A2UI_COMPONENTS);
const functions = new Set<string>(A2UI_FUNCTIONS);
const catalog = new Catalog(
  basicCatalog.id,
  '1.0',
  [...basicCatalog.components.values()].filter((component) => components.has(component.name)),
  [...basicCatalog.functions.values()].filter((fn) => functions.has(fn.name)),
);

/** A `Text`'s Markdown goes through the app's sanitizer, like every other Markdown the app draws. */
function Md({ markdown }: { markdown: string }) {
  const ready = useMarkdownReady();
  const html = useMemo(() => renderMarkdown(markdown), [markdown, ready]);
  return <div className="sk-markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** The interface the model drew, built from messages `readA2uiMessages` already accepted. A click goes to `onAction` as the next turn. */
export default function A2uiView({ messages, interactive, onAction }: { messages: unknown[]; interactive: boolean; onAction: (text: string) => void }) {
  const latest = useRef(onAction);
  latest.current = onAction;
  const built = useMemo(() => {
    const processor = new MessageProcessor([catalog], (action) => { latest.current(actionMessage(action)); });
    const errors = processor.processMessagesWithErrors(messages);
    return { surfaces: [...processor.model.surfacesMap.values()], errors };
  }, [messages]);
  if (built.errors.length || !built.surfaces.length) {
    return <p className="my-2 rounded-control border border-dashed border-line-strong px-3 py-2 text-caption text-muted" role="status">{uiText("Não consegui montar esta interface.")}</p>;
  }
  return (
    // `inert`: an interface from an earlier turn is a record of what was offered, not a control.
    <div className="sk-a2ui" data-interactive={interactive} inert={!interactive}>
      <MarkdownComponentContext.Provider value={Md}>
        {built.surfaces.map((surface) => <A2uiSurface key={surface.id} surface={surface} />)}
      </MarkdownComponentContext.Provider>
    </div>
  );
}
