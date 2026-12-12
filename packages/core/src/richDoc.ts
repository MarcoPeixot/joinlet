/**
 * The "visual" form of a Markdown document: a flat list of blocks from a closed catalog. The Markdown stays
 * the file in the repository; this is only how the app draws it. Two producers fill it (a deterministic
 * reader in the app, the AI on the server) and one renderer draws it, so the model never ships markup or code,
 * only choices from this catalog. Every text field is Markdown the app sanitizes when it draws it.
 */
export type RichTone = 'info' | 'success' | 'warning' | 'danger';
export const RICH_TONES: readonly RichTone[] = ['info', 'success', 'warning', 'danger'];

export type RichBlock =
  | { type: 'hero'; title: string; markdown: string; tags?: string[] }
  | { type: 'heading'; text: string; level: 1 | 2 | 3 }
  | { type: 'text'; markdown: string }
  | { type: 'callout'; tone: RichTone; title?: string; markdown: string }
  | { type: 'stats'; items: { label: string; value: string; hint?: string }[] }
  | { type: 'cards'; title?: string; items: { title: string; markdown: string; tag?: string }[] }
  | { type: 'steps'; title?: string; items: { title: string; markdown: string }[] }
  | { type: 'table'; title?: string; columns: string[]; rows: string[][] }
  | { type: 'code'; title?: string; language?: string; code: string }
  | { type: 'diagram'; slug: string; caption?: string };
export interface RichDoc { blocks: RichBlock[] }

export const RICH_LIMITS = { blocks: 300, title: 300, markdown: 20_000, items: 60, columns: 12, rows: 200, cell: 2_000, code: 50_000, tags: 8 };

const ctrl = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;
function text(v: unknown, max: number, required = true): string | null | undefined {
  if (v === undefined && !required) return undefined;
  if (typeof v !== 'string' || ctrl.test(v) || v.length > max || (required && !v.trim())) return null;
  return v;
}
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const list = (v: unknown, max: number): unknown[] | null => (Array.isArray(v) && v.length > 0 && v.length <= max ? v : null);

function readBlock(raw: unknown): RichBlock | null {
  const v = obj(raw);
  if (!v) return null;
  const L = RICH_LIMITS;
  switch (v.type) {
    case 'hero': {
      const title = text(v.title, L.title), markdown = text(v.markdown, L.markdown), tags = v.tags === undefined ? [] : Array.isArray(v.tags) && v.tags.length <= L.tags ? v.tags.map((t) => text(t, 60)) : null;
      if (!title || !markdown || !tags || tags.some((t) => !t)) return null;
      return { type: 'hero', title, markdown, ...(tags.length ? { tags: tags as string[] } : {}) };
    }
    case 'heading': {
      const t = text(v.text, L.title);
      if (!t || (v.level !== 1 && v.level !== 2 && v.level !== 3)) return null;
      return { type: 'heading', text: t, level: v.level };
    }
    case 'text': {
      const markdown = text(v.markdown, L.markdown);
      return markdown ? { type: 'text', markdown } : null;
    }
    case 'callout': {
      const markdown = text(v.markdown, L.markdown), title = text(v.title, L.title, false);
      if (!markdown || title === null || !RICH_TONES.includes(v.tone as RichTone)) return null;
      return { type: 'callout', tone: v.tone as RichTone, ...(title ? { title } : {}), markdown };
    }
    case 'stats': {
      const items = list(v.items, 12);
      if (!items) return null;
      const out: { label: string; value: string; hint?: string }[] = [];
      for (const item of items) {
        const i = obj(item);
        const label = i && text(i.label, 80), value = i && text(i.value, 80), hint = i && text(i.hint, 200, false);
        if (!label || !value || hint === null) return null;
        out.push({ label, value, ...(hint ? { hint } : {}) });
      }
      return { type: 'stats', items: out };
    }
    case 'cards': {
      const items = list(v.items, L.items), title = text(v.title, L.title, false);
      if (!items || title === null) return null;
      const out: { title: string; markdown: string; tag?: string }[] = [];
      for (const item of items) {
        const i = obj(item);
        const t = i && text(i.title, L.title), markdown = i && text(i.markdown, L.markdown, false), tag = i && text(i.tag, 60, false);
        if (!t || markdown === null || tag === null) return null;
        out.push({ title: t, markdown: markdown ?? '', ...(tag ? { tag } : {}) });
      }
      return { type: 'cards', ...(title ? { title } : {}), items: out };
    }
    case 'steps': {
      const items = list(v.items, L.items), title = text(v.title, L.title, false);
      if (!items || title === null) return null;
      const out: { title: string; markdown: string }[] = [];
      for (const item of items) {
        const i = obj(item);
        const t = i && text(i.title, L.title), markdown = i && text(i.markdown, L.markdown, false);
        if (!t || markdown === null) return null;
        out.push({ title: t, markdown: markdown ?? '' });
      }
      return { type: 'steps', ...(title ? { title } : {}), items: out };
    }
    case 'table': {
      const columns = list(v.columns, L.columns), rows = list(v.rows, L.rows), title = text(v.title, L.title, false);
      if (!columns || !rows || title === null) return null;
      const head = columns.map((c) => text(c, L.cell));
      if (head.some((c) => c === null)) return null;
      const body: string[][] = [];
      for (const row of rows) {
        if (!Array.isArray(row) || row.length !== head.length) return null;
        const cells = row.map((c) => text(c, L.cell, false));
        if (cells.some((c) => c === null)) return null;
        body.push(cells.map((c) => c ?? ''));
      }
      return { type: 'table', ...(title ? { title } : {}), columns: head as string[], rows: body };
    }
    case 'code': {
      const code = text(v.code, L.code), title = text(v.title, L.title, false), language = text(v.language, 40, false);
      if (!code || title === null || language === null) return null;
      return { type: 'code', ...(title ? { title } : {}), ...(language ? { language } : {}), code };
    }
    case 'diagram': {
      const slug = text(v.slug, 120), caption = text(v.caption, L.title, false);
      if (!slug || slug === '__proto__' || caption === null) return null;
      return { type: 'diagram', slug, ...(caption ? { caption } : {}) };
    }
    default:
      return null;
  }
}

/** Reads a wire value (the AI's answer, a cached copy) into a `RichDoc`; any block that does not fit rejects the whole document, so nothing is dropped silently. */
export function readRichDoc(raw: unknown): RichDoc | null {
  const v = obj(raw);
  if (!v || !Array.isArray(v.blocks) || !v.blocks.length || v.blocks.length > RICH_LIMITS.blocks) return null;
  const blocks: RichBlock[] = [];
  for (const item of v.blocks) {
    const block = readBlock(item);
    if (!block) return null;
    blocks.push(block);
  }
  return { blocks };
}

const str = (extra: Record<string, unknown> = {}) => ({ type: 'string', ...extra });
const block = (type: string, properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties: { type: { const: type }, ...properties }, required: ['type', ...required], additionalProperties: false });

/** The JSON Schema of `RichDoc` (the server hands it to the model as the tool's input). */
export const RICH_DOC_SCHEMA = {
  type: 'object',
  properties: {
    blocks: {
      type: 'array',
      items: {
        anyOf: [
          block('hero', { title: str(), markdown: str(), tags: { type: 'array', items: str() } }, ['title', 'markdown']),
          block('heading', { text: str(), level: { type: 'integer', enum: [1, 2, 3] } }, ['text', 'level']),
          block('text', { markdown: str() }, ['markdown']),
          block('callout', { tone: { type: 'string', enum: [...RICH_TONES] }, title: str(), markdown: str() }, ['tone', 'markdown']),
          block('stats', { items: { type: 'array', items: { type: 'object', properties: { label: str(), value: str(), hint: str() }, required: ['label', 'value'], additionalProperties: false } } }, ['items']),
          block('cards', { title: str(), items: { type: 'array', items: { type: 'object', properties: { title: str(), markdown: str(), tag: str() }, required: ['title'], additionalProperties: false } } }, ['items']),
          block('steps', { title: str(), items: { type: 'array', items: { type: 'object', properties: { title: str(), markdown: str() }, required: ['title'], additionalProperties: false } } }, ['items']),
          block('table', { title: str(), columns: { type: 'array', items: str() }, rows: { type: 'array', items: { type: 'array', items: str() } } }, ['columns', 'rows']),
          block('code', { title: str(), language: str(), code: str() }, ['code']),
          block('diagram', { slug: str(), caption: str() }, ['slug']),
        ],
      },
    },
  },
  required: ['blocks'],
  additionalProperties: false,
} as const;
