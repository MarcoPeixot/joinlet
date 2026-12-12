/**
 * A2UI in the chat. The model may put a UI in its answer as a fenced block (```a2ui) holding A2UI v1.0
 * messages (https://a2ui.org); the app draws it with the A2UI renderer, restricted to the catalog below.
 * Everything here is pure: it splits an answer into text and interfaces and checks an interface before the
 * (heavy, lazy) renderer is loaded. The renderer's own validation is the second line, not the only one.
 */
export const A2UI_FENCE = 'a2ui';
export const A2UI_VERSION = '1.0';
export const A2UI_CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';

/**
 * What the model may use: layout, text and inputs only. No Image/Video/AudioPlayer (a URL the model picks must not
 * make the browser fetch anything), no Icon (an icon font), no Modal; no `openUrl` function (links go through Markdown,
 * which the app sanitizes).
 */
export const A2UI_COMPONENTS = ['Text', 'Row', 'Column', 'List', 'Card', 'Tabs', 'Divider', 'Button', 'TextField', 'CheckBox', 'ChoicePicker', 'Slider', 'DateTimeInput'] as const;
export const A2UI_FUNCTIONS = ['required', 'regex', 'length', 'numeric', 'email', 'formatString', 'formatNumber', 'formatCurrency', 'formatDate', 'pluralize', 'and', 'or', 'not', '@index'] as const;
const MESSAGES = ['createSurface', 'updateComponents', 'updateDataModel', 'deleteSurface'] as const;
export const A2UI_LIMITS = { source: 60_000, messages: 24, components: 120, depth: 24 };

export type ChatSegment = { type: 'text'; text: string } | { type: 'a2ui'; source: string; complete: boolean };

const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)/;

/**
 * An answer as text and interfaces, in order. Only a fence whose info string is `a2ui` opens an interface, and a fence
 * of another language (even one that quotes an a2ui block) stays text. An interface still being written (no closing
 * fence yet, as in a stream) is `complete: false`.
 */
export function splitA2ui(content: string): ChatSegment[] {
  const out: ChatSegment[] = [];
  let text: string[] = [];
  const flush = () => {
    const joined = text.join('\n');
    if (joined.trim()) out.push({ type: 'text', text: joined });
    text = [];
  };
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE.exec(lines[i]!);
    if (!open) { text.push(lines[i]!); continue; }
    const marker = open[1]!;
    const closes = (line: string) => { const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line); return !!m && m[1]![0] === marker[0] && m[1]!.length >= marker.length; };
    const ui = marker[0] === '`' && open[2]!.toLowerCase() === A2UI_FENCE;
    const body: string[] = [];
    let end = i + 1;
    while (end < lines.length && !closes(lines[end]!)) body.push(lines[end++]!);
    const complete = end < lines.length;
    if (ui) {
      flush();
      out.push({ type: 'a2ui', source: body.join('\n'), complete });
    } else {
      text.push(lines[i]!, ...body);
      if (complete) text.push(lines[end]!);
    }
    i = end;
  }
  flush();
  return out;
}

/** The answer without its interfaces: what is worth copying or saving as a document (empty when the answer was only an interface). */
export function stripA2ui(content: string): string {
  return splitA2ui(content).flatMap((segment) => (segment.type === 'text' ? [segment.text.trim()] : [])).filter(Boolean).join('\n\n');
}

export type A2uiRead = { ok: true; messages: unknown[] } | { ok: false; error: string };

const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Walks every value once with a depth cap, so a hostile nesting cannot exhaust the stack. */
function scan(v: unknown, depth: number, visit: (key: string, value: unknown) => string | null): string | null {
  if (depth > A2UI_LIMITS.depth) return 'estrutura funda demais';
  if (Array.isArray(v)) {
    for (const item of v) { const bad = scan(item, depth + 1, visit); if (bad) return bad; }
  } else if (obj(v)) {
    for (const [key, value] of Object.entries(v)) {
      if (key === '__proto__') return 'chave proibida';
      const bad = visit(key, value) ?? scan(value, depth + 1, visit);
      if (bad) return bad;
    }
  }
  return null;
}

/** Checks the source of an interface (JSON, one message or a list) against the app's catalog and limits. */
export function readA2uiMessages(source: string): A2uiRead {
  if (source.length > A2UI_LIMITS.source) return { ok: false, error: 'interface grande demais' };
  let parsed: unknown;
  try { parsed = JSON.parse(source); } catch { return { ok: false, error: 'JSON inválido' }; }
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  if (!messages.length || messages.length > A2UI_LIMITS.messages) return { ok: false, error: 'quantidade de mensagens inválida' };
  let components = 0;
  for (const message of messages) {
    if (!obj(message) || message.version !== A2UI_VERSION) return { ok: false, error: `cada mensagem precisa ter "version": "${A2UI_VERSION}"` };
    const kinds = Object.keys(message).filter((k) => k !== 'version');
    if (kinds.length !== 1 || !(MESSAGES as readonly string[]).includes(kinds[0]!)) return { ok: false, error: 'tipo de mensagem não permitido' };
    const list = (message.createSurface as { components?: unknown } | undefined)?.components ?? (message.updateComponents as { components?: unknown } | undefined)?.components;
    if (list !== undefined) {
      if (!Array.isArray(list)) return { ok: false, error: '"components" precisa ser uma lista' };
      components += list.length;
      for (const item of list) {
        if (!obj(item) || typeof item.id !== 'string' || !(A2UI_COMPONENTS as readonly string[]).includes(item.component as string)) return { ok: false, error: `componente não permitido: ${String(obj(item) ? item.component : item).slice(0, 40)}` };
      }
    }
    const bad = scan(message, 0, (key, value) => (key === '@call' && !(A2UI_FUNCTIONS as readonly string[]).includes(value as string) ? `função não permitida: ${String(value).slice(0, 40)}` : null));
    if (bad) return { ok: false, error: bad };
  }
  if (components > A2UI_LIMITS.components) return { ok: false, error: 'componentes demais' };
  return { ok: true, messages };
}
