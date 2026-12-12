import { describe, expect, it } from 'vitest';
import { RICH_DOC_SCHEMA, RICH_LIMITS, readRichDoc } from './richDoc';

const doc = (...blocks: unknown[]) => ({ blocks });

describe('readRichDoc', () => {
  it('reads every block of the catalog', () => {
    const raw = doc(
      { type: 'hero', title: 'API', markdown: 'Fala com o **banco**.', tags: ['Go'] },
      { type: 'heading', text: 'Visão', level: 2 },
      { type: 'text', markdown: 'Um parágrafo.' },
      { type: 'callout', tone: 'warning', title: 'Atenção', markdown: 'Ponto único de falha.' },
      { type: 'stats', items: [{ label: 'Serviços', value: '4', hint: 'em produção' }] },
      { type: 'cards', title: 'Componentes', items: [{ title: 'API', markdown: 'REST', tag: 'Go' }, { title: 'Banco' }] },
      { type: 'steps', items: [{ title: 'Receber' }, { title: 'Gravar', markdown: 'No banco.' }] },
      { type: 'table', columns: ['A', 'B'], rows: [['1', '2'], ['3', '']] },
      { type: 'code', language: 'sh', code: 'ls' },
      { type: 'diagram', slug: 'main', caption: 'Visão geral' },
    );
    expect(readRichDoc(raw)).toEqual({ blocks: [
      { type: 'hero', title: 'API', markdown: 'Fala com o **banco**.', tags: ['Go'] },
      { type: 'heading', text: 'Visão', level: 2 },
      { type: 'text', markdown: 'Um parágrafo.' },
      { type: 'callout', tone: 'warning', title: 'Atenção', markdown: 'Ponto único de falha.' },
      { type: 'stats', items: [{ label: 'Serviços', value: '4', hint: 'em produção' }] },
      { type: 'cards', title: 'Componentes', items: [{ title: 'API', markdown: 'REST', tag: 'Go' }, { title: 'Banco', markdown: '' }] },
      { type: 'steps', items: [{ title: 'Receber', markdown: '' }, { title: 'Gravar', markdown: 'No banco.' }] },
      { type: 'table', columns: ['A', 'B'], rows: [['1', '2'], ['3', '']] },
      { type: 'code', language: 'sh', code: 'ls' },
      { type: 'diagram', slug: 'main', caption: 'Visão geral' },
    ] });
  });

  it('drops fields it does not know, so a model cannot smuggle markup or attributes through', () => {
    const read = readRichDoc(doc({ type: 'text', markdown: 'oi', html: '<script>x</script>', style: 'color:red' }));
    expect(read).toEqual({ blocks: [{ type: 'text', markdown: 'oi' }] });
  });

  it.each([
    ['not an object', null],
    ['no blocks', {}],
    ['empty', doc()],
    ['unknown type', doc({ type: 'iframe', src: 'x' })],
    ['a block that does not fit rejects the whole document', doc({ type: 'text', markdown: 'ok' }, { type: 'text', markdown: 3 })],
    ['bad tone', doc({ type: 'callout', tone: 'rainbow', markdown: 'x' })],
    ['bad heading level', doc({ type: 'heading', text: 'x', level: 7 })],
    ['ragged table', doc({ type: 'table', columns: ['A', 'B'], rows: [['1']] })],
    ['non-string table cell', doc({ type: 'table', columns: ['A'], rows: [[1]] })],
    ['empty text', doc({ type: 'text', markdown: '   ' })],
    ['__proto__ diagram', doc({ type: 'diagram', slug: '__proto__' })],
    ['control characters', doc({ type: 'text', markdown: 'a\x00b' })],
    ['too many blocks', doc(...Array.from({ length: RICH_LIMITS.blocks + 1 }, () => ({ type: 'text', markdown: 'x' })))],
    ['too long', doc({ type: 'text', markdown: 'x'.repeat(RICH_LIMITS.markdown + 1) })],
  ])('rejects %s', (_name, raw) => {
    expect(readRichDoc(raw)).toBeNull();
  });
});

describe('RICH_DOC_SCHEMA', () => {
  it('offers exactly the block types the reader accepts', () => {
    const types = RICH_DOC_SCHEMA.properties.blocks.items.anyOf.map((b) => b.properties.type.const).sort();
    expect(types).toEqual(['callout', 'cards', 'code', 'diagram', 'heading', 'hero', 'stats', 'steps', 'table', 'text']);
  });
});
