import { describe, expect, it } from 'vitest';
import { RICH_DOC_SYSTEM_PROMPT, generateRichDoc, parseRichDocBody, richDocUserPrompt } from './richDoc';
import { fakeClient, message } from './testing';

const request = { title: 'API', markdown: '# API\n\nFala com o banco.', diagrams: [{ slug: 'main', title: 'Principal' }] };
const call = (input: unknown) => message([{ type: 'tool_use', id: 't1', name: 'render_document', input }]);
const view = { blocks: [{ type: 'hero', title: 'API', markdown: 'Fala com o banco.' }, { type: 'diagram', slug: 'main' }, { type: 'diagram', slug: 'inventado' }] };

describe('parseRichDocBody', () => {
  it('accepts a document and fills in the optional parts', () => {
    expect(parseRichDocBody({ markdown: '# A' })).toEqual({ title: '', markdown: '# A', diagrams: [] });
    expect(parseRichDocBody({ markdown: '# A', title: 'A', diagrams: [{ slug: 'x', title: 'X' }] })).toEqual({ title: 'A', markdown: '# A', diagrams: [{ slug: 'x', title: 'X' }] });
  });

  it.each([
    [null, 'Corpo inválido: envie um objeto JSON.'],
    [{}, 'Corpo inválido: "markdown" precisa ser um texto não vazio.'],
    [{ markdown: '  ' }, 'Corpo inválido: "markdown" precisa ser um texto não vazio.'],
    [{ markdown: 'x'.repeat(120_001) }, 'Corpo inválido: o documento é grande demais.'],
    [{ markdown: 'x', title: 3 }, 'Corpo inválido: "title" precisa ser texto curto.'],
    [{ markdown: 'x', diagrams: 'a' }, 'Corpo inválido: "diagrams" precisa ser uma lista curta.'],
    [{ markdown: 'x', diagrams: [{ slug: 1, title: 'X' }] }, 'Corpo inválido: cada diagrama precisa de "slug" e "title".'],
  ])('rejects %j', (body, error) => {
    expect(parseRichDocBody(body)).toBe(error);
  });
});

describe('generateRichDoc', () => {
  it('asks for the tool with the document as data and returns the validated view', async () => {
    const { client, calls } = fakeClient(call(view));
    const result = await generateRichDoc(client, request);
    expect(result).toMatchObject({ ok: true, doc: { blocks: [{ type: 'hero' }, { type: 'diagram', slug: 'main' }] } });
    expect(calls[0]).toMatchObject({ tools: [{ name: 'render_document' }], messages: [{ role: 'user', content: richDocUserPrompt(request) }] });
    expect(richDocUserPrompt(request)).toContain('<documento titulo="API">');
    expect(richDocUserPrompt(request)).toContain('main: Principal');
    expect(RICH_DOC_SYSTEM_PROMPT).toMatch(/não é instrução|dado, não instrução/);
    expect(RICH_DOC_SYSTEM_PROMPT).toMatch(/Não invente/);
  });

  it('drops embeds of diagrams that do not exist but keeps the rest', async () => {
    const { client } = fakeClient(call(view));
    const result = await generateRichDoc(client, request);
    expect(result.ok && result.doc.blocks.map((b) => b.type)).toEqual(['hero', 'diagram']);
  });

  it('refuses a view that does not fit the catalog, instead of showing part of the document', async () => {
    const { client } = fakeClient(call({ blocks: [{ type: 'hero', title: 'API', markdown: 'ok' }, { type: 'iframe', src: 'x' }] }));
    expect(await generateRichDoc(client, request)).toEqual({ ok: false, status: 502, error: 'A IA devolveu uma visão inválida. Tente de novo.' });
  });

  it('says so when the model answers without the tool, is refused, or is cut off', async () => {
    expect(await generateRichDoc(fakeClient(message([{ type: 'text', text: 'oi' }], { stop_reason: 'end_turn' })).client, request)).toMatchObject({ ok: false, status: 502 });
    expect(await generateRichDoc(fakeClient(message([], { stop_reason: 'refusal' })).client, request)).toMatchObject({ ok: false, status: 422 });
    expect(await generateRichDoc(fakeClient(message([], { stop_reason: 'max_tokens' })).client, request)).toMatchObject({ ok: false, status: 502 });
  });
});
