import type { Token, Tokens } from 'marked';
import type { RichBlock, RichDoc, RichTone } from '@strukt/core';

/**
 * The basic visual form of a document, read from its Markdown structure with no AI: the first title and
 * paragraph become the hero, an ordered list becomes steps, a list of bold names becomes cards, a quote
 * becomes a callout, a table stays a table. Everything else is kept as the Markdown it was, so nothing is lost.
 */
const TONE_WORDS: Record<string, RichTone> = {
  nota: 'info', note: 'info', info: 'info', importante: 'info', important: 'info',
  dica: 'success', tip: 'success', sucesso: 'success', success: 'success',
  aviso: 'warning', warning: 'warning', atencao: 'warning', cuidado: 'warning', risco: 'warning', riscos: 'warning', risk: 'warning',
  perigo: 'danger', danger: 'danger', critico: 'danger', critical: 'danger', caution: 'danger',
};
const ALERTS: Record<string, RichTone> = { NOTE: 'info', TIP: 'success', IMPORTANT: 'info', WARNING: 'warning', CAUTION: 'danger' };
const plain = (word: string) => word.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function callout(quote: Tokens.Blockquote): RichBlock {
  let body = quote.text.trim();
  const alert = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\n?/i.exec(body);
  if (alert) return { type: 'callout', tone: ALERTS[alert[1]!.toUpperCase()]!, markdown: body.slice(alert[0].length).trim() || body };
  const lead = /^\*\*([^*\n]{1,40}?)[:.]?\*\*[:.]?[ \t]*/.exec(body);
  const tone = lead && TONE_WORDS[plain(lead[1]!)];
  if (lead && tone) {
    body = body.slice(lead[0].length).trim();
    return { type: 'callout', tone, title: lead[1]!, markdown: body || quote.text.trim() };
  }
  return { type: 'callout', tone: 'info', markdown: body };
}

const firstLine = (text: string) => { const at = text.indexOf('\n'); return at < 0 ? [text.trim(), ''] as const : [text.slice(0, at).trim(), text.slice(at + 1).trim()] as const; };
const LEAD = /^(?:\*\*([^*\n]{1,80})\*\*|(`[^`\n]{1,80}`))[ \t]*(?:[:\-–—][ \t]*)?([\s\S]*)$/;

function list(token: Tokens.List): RichBlock {
  const raw: RichBlock = { type: 'text', markdown: token.raw.trim() };
  if (token.items.some((item) => item.task)) return raw;
  if (token.ordered) {
    const items = token.items.map((item) => firstLine(item.text));
    if (items.length < 2 || items.some(([title]) => !title || title.length > 120)) return raw;
    return { type: 'steps', items: items.map(([title, markdown]) => ({ title, markdown })) };
  }
  const items = token.items.map((item) => LEAD.exec(item.text.trim()));
  if (items.length < 3 || items.some((match) => !match)) return raw;
  return { type: 'cards', items: items.map((match) => ({ title: (match![1] ?? match![2])!, markdown: match![3]!.trim() })) };
}

function push(blocks: RichBlock[], block: RichBlock) {
  const last = blocks[blocks.length - 1];
  if (last?.type === 'text' && block.type === 'text') last.markdown += `\n\n${block.markdown}`;
  else blocks.push(block);
}

export function richDocFromTokens(tokens: readonly Token[]): RichDoc {
  const blocks: RichBlock[] = [];
  const items = tokens.filter((token) => token.type !== 'space');
  for (let i = 0; i < items.length; i++) {
    const token = items[i]!;
    switch (token.type) {
      case 'heading': {
        const heading = token as Tokens.Heading;
        const next = items[i + 1];
        if (blocks.length === 0 && heading.depth === 1 && next?.type === 'paragraph') {
          blocks.push({ type: 'hero', title: heading.text, markdown: next.raw.trim() });
          i++;
        } else if (heading.depth <= 3) blocks.push({ type: 'heading', text: heading.text, level: heading.depth as 1 | 2 | 3 });
        else push(blocks, { type: 'text', markdown: token.raw.trim() });
        break;
      }
      case 'paragraph': {
        const only = /^\[\[diagram:([^\]\s]+)\]\]$/.exec(token.raw.trim());
        if (only) blocks.push({ type: 'diagram', slug: only[1]! });
        else push(blocks, { type: 'text', markdown: token.raw.trim() });
        break;
      }
      case 'list': push(blocks, list(token as Tokens.List)); break;
      case 'table': {
        const table = token as Tokens.Table;
        blocks.push({ type: 'table', columns: table.header.map((cell) => cell.text), rows: table.rows.map((row) => row.map((cell) => cell.text)) });
        break;
      }
      case 'blockquote': blocks.push(callout(token as Tokens.Blockquote)); break;
      case 'code': {
        const code = token as Tokens.Code;
        blocks.push({ type: 'code', ...(code.lang ? { language: code.lang.split(/\s/)[0]! } : {}), code: code.text });
        break;
      }
      case 'hr': break;
      default: if (token.raw.trim()) push(blocks, { type: 'text', markdown: token.raw.trim() });
    }
  }
  return { blocks };
}
