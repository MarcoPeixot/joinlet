import { Info, Loader2, OctagonAlert, Sparkles, TriangleAlert, CircleCheck } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import type { RichBlock, RichDoc, RichTone } from '@strukt/core';
import { requestRichDoc } from '../../ai/client';
import { linkCitations } from '../../chat/citations';
import type { CitationResolver } from '../../chat/citations';
import { parseReferenceHref } from '../../chat/citationAddress';
import { goToCitation } from '../../chat/reveal';
import { uiText } from '../../i18n';
import { Button } from '../../ui/Button';
import { showToast } from '../../ui/uiStore';
import { useCitationResolver } from '../../workspace/useCitationResolver';
import { useWorkspace } from '../../workspace/appWorkspace';
import { Preview } from '../../workspace/DiagramReferences';
import { lexMarkdown, renderMarkdown, useMarkdownReady } from '../markdown';
import { presentDocument } from '../presentation';
import { loadRichDoc, richKey, saveRichDoc } from './cache';
import { richDocFromTokens } from './fromMarkdown';
import { ErrorText } from '../../ui/ErrorText';
import './rich.css';

const Resolve = createContext<CitationResolver>(() => null);

/** A Markdown field, sanitized like every other document; `inline` drops the paragraph around a one-line value. */
function Md({ text, inline = false }: { text: string; inline?: boolean }) {
  const resolve = useContext(Resolve);
  const ready = useMarkdownReady();
  const html = useMemo(() => {
    const out = presentDocument(renderMarkdown(linkCitations(text, resolve), { citations: (href) => parseReferenceHref(href) !== null })).html;
    return inline ? out.replace(/^<p>([\s\S]*)<\/p>\s*$/, (whole, inner: string) => (inner.includes('<p>') ? whole : inner)) : out;
  }, [text, resolve, inline, ready]);
  return inline ? <span className="sk-rich-inline" dangerouslySetInnerHTML={{ __html: html }} /> : <div className="sk-doc-prose sk-rich-md" dangerouslySetInnerHTML={{ __html: html }} />;
}

const TONES: Record<RichTone, { icon: ReactNode; label: () => string }> = {
  info: { icon: <Info size={16} />, label: () => uiText("Nota") },
  success: { icon: <CircleCheck size={16} />, label: () => uiText("Dica") },
  warning: { icon: <TriangleAlert size={16} />, label: () => uiText("Atenção") },
  danger: { icon: <OctagonAlert size={16} />, label: () => uiText("Perigo") },
};

function Block({ block }: { block: RichBlock }) {
  const diagrams = useWorkspace((s) => s.data?.manifest.diagrams);
  switch (block.type) {
    case 'hero':
      return (
        <header className="sk-rich-hero">
          <h1><Md inline text={block.title} /></h1>
          <Md text={block.markdown} />
          {block.tags && <ul className="sk-rich-tags">{block.tags.map((tag, i) => <li key={i}>{tag}</li>)}</ul>}
        </header>
      );
    case 'heading': {
      // The hero is the page's h1, so a section is never above h2 (a `#` after the hero is an h2 drawn bigger).
      const Tag = `h${Math.max(2, block.level)}` as 'h2' | 'h3';
      return <Tag className="sk-rich-heading" data-level={block.level}><Md inline text={block.text} /></Tag>;
    }
    case 'text':
      return <Md text={block.markdown} />;
    case 'callout': {
      const tone = TONES[block.tone];
      return (
        <aside className="sk-rich-callout" data-tone={block.tone}>
          <div className="sk-rich-callout-head">{tone.icon}<strong>{block.title ? <Md inline text={block.title} /> : tone.label()}</strong></div>
          <Md text={block.markdown} />
        </aside>
      );
    }
    case 'stats':
      return (
        <dl className="sk-rich-stats">
          {block.items.map((item, i) => (
            <div key={i}>
              <dt><Md inline text={item.label} /></dt>
              <dd><Md inline text={item.value} /></dd>
              {item.hint && <small><Md inline text={item.hint} /></small>}
            </div>
          ))}
        </dl>
      );
    case 'cards':
      return (
        <section>
          {block.title && <h3 className="sk-rich-title"><Md inline text={block.title} /></h3>}
          <ul className="sk-rich-cards">
            {block.items.map((item, i) => (
              <li key={i}>
                <div className="sk-rich-card-head"><strong><Md inline text={item.title} /></strong>{item.tag && <span>{item.tag}</span>}</div>
                {item.markdown && <Md text={item.markdown} />}
              </li>
            ))}
          </ul>
        </section>
      );
    case 'steps':
      return (
        <section>
          {block.title && <h3 className="sk-rich-title"><Md inline text={block.title} /></h3>}
          <ol className="sk-rich-steps">
            {block.items.map((item, i) => (
              <li key={i}>
                <strong><Md inline text={item.title} /></strong>
                {item.markdown && <Md text={item.markdown} />}
              </li>
            ))}
          </ol>
        </section>
      );
    case 'table':
      return (
        <section>
          {block.title && <h3 className="sk-rich-title"><Md inline text={block.title} /></h3>}
          <div className="sk-rich-table">
            <table>
              <thead><tr>{block.columns.map((column, i) => <th key={i}><Md inline text={column} /></th>)}</tr></thead>
              <tbody>{block.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c}><Md inline text={cell} /></td>)}</tr>)}</tbody>
            </table>
          </div>
        </section>
      );
    case 'code':
      return (
        <section>
          {block.title && <h3 className="sk-rich-title"><Md inline text={block.title} /></h3>}
          <div className="sk-rich-code">
            <div><span>{block.language ?? uiText("Código")}</span><button type="button" data-copy-code aria-label={uiText("Copiar código")}>{uiText("Copiar")}</button></div>
            <pre><code>{block.code}</code></pre>
          </div>
        </section>
      );
    case 'diagram': {
      const title = diagrams?.find((d) => d.slug === block.slug)?.title;
      return (
        <figure className="sk-rich-diagram">
          {title ? <Preview slug={block.slug} title={title} large /> : <div className="sk-rich-missing">{uiText("Diagrama indisponível")}</div>}
          {block.caption && <figcaption><Md inline text={block.caption} /></figcaption>}
        </figure>
      );
    }
  }
}

/**
 * The document drawn as blocks. Always available as the basic reading of the Markdown; the AI's layout
 * (generated on request, kept in this browser for exactly this text) replaces it when there is one.
 */
export default function RichDocView({ title, markdown, readOnly }: { title: string; markdown: string; readOnly: boolean }) {
  const ready = useMarkdownReady();
  const resolve = useCitationResolver();
  const diagrams = useWorkspace((s) => s.data?.manifest.diagrams);
  const key = useMemo(() => richKey(title, markdown), [title, markdown]);
  const [ai, setAi] = useState<RichDoc | null>(() => loadRichDoc(key));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const current = useRef(key);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    current.current = key;
    setAi(loadRichDoc(key));
    setNotice('');
  }, [key]);
  useEffect(() => () => abort.current?.abort(), []);
  const basic = useMemo(() => {
    const tokens = ready ? lexMarkdown(markdown) : null;
    return tokens ? richDocFromTokens(tokens) : null;
  }, [markdown, ready]);
  const shown = ai ?? basic;

  const generate = async () => {
    const asked = key;
    abort.current?.abort();
    const controller = (abort.current = new AbortController());
    setBusy(true);
    setNotice('');
    const reply = await requestRichDoc({ title, markdown, diagrams: (diagrams ?? []).map((d) => ({ slug: d.slug, title: d.title })) }, undefined, controller.signal);
    if (controller.signal.aborted) return;
    setBusy(false);
    if (reply.kind !== 'ok') return setNotice(reply.kind === 'offline' ? reply.reason : reply.message);
    saveRichDoc(asked, reply.doc);
    if (current.current === asked) setAi(reply.doc);
  };

  const onClick = (event: MouseEvent) => {
    const target = event.target as Element;
    const reference = parseReferenceHref(target.closest('a')?.getAttribute('href'));
    if (reference) {
      event.preventDefault();
      void goToCitation(reference);
      return;
    }
    const code = target.closest('[data-copy-code]')?.closest('.sk-rich-code, .sk-doc-code')?.querySelector('pre')?.textContent;
    if (code) void navigator.clipboard.writeText(code).then(() => showToast(uiText("Código copiado.")), () => showToast(uiText("Não foi possível copiar o código.")));
  };

  return (
    <Resolve.Provider value={resolve}>
      {/* The page scrolls; tabIndex lets the keyboard scroll it. */}
      <div className="sk-rich" role="region" aria-label={uiText("Visão visual do documento")} tabIndex={0} onClick={onClick}>
        <div className="sk-rich-page">
          <div className="sk-rich-bar">
            <span data-source={ai ? 'ai' : 'basic'}>{ai ? <><Sparkles size={13} />{uiText("Visão gerada por IA")}</> : uiText("Visão básica")}</span>
            {!readOnly && (
              <Button size="sm" variant="secondary" disabled={busy || !markdown.trim()} aria-busy={busy} icon={busy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />} onClick={() => void generate()}>
                {busy ? uiText("Gerando…") : ai ? uiText("Gerar de novo") : uiText("Gerar com IA")}
              </Button>
            )}
          </div>
          {notice && <p className="sk-rich-notice" role="status"><ErrorText text={notice} /></p>}
          {!shown ? <p className="sk-rich-empty">{uiText("Preparando a visão…")}</p> : shown.blocks.length === 0 ? <p className="sk-rich-empty">{uiText("Documento vazio. Escreva no modo Editar.")}</p> : shown.blocks.map((block, i) => <Block key={i} block={block} />)}
        </div>
      </div>
    </Resolve.Provider>
  );
}
