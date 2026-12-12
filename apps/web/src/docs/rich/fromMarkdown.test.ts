import { marked } from 'marked';
import { describe, expect, it } from 'vitest';
import { richDocFromTokens } from './fromMarkdown';

const read = (markdown: string) => richDocFromTokens(marked.lexer(markdown, { gfm: true })).blocks;

describe('richDocFromTokens', () => {
  it('turns the first title and paragraph into the hero, and the sections into headings', () => {
    expect(read('# Pix\n\nPagamentos **instantâneos**.\n\n## Visão\n\nTexto.')).toEqual([
      { type: 'hero', title: 'Pix', markdown: 'Pagamentos **instantâneos**.' },
      { type: 'heading', text: 'Visão', level: 2 },
      { type: 'text', markdown: 'Texto.' },
    ]);
  });

  it('keeps a title with no paragraph as a heading and deeper headings as Markdown', () => {
    expect(read('# Só título\n\n## Seção\n\n#### Fundo')).toEqual([
      { type: 'heading', text: 'Só título', level: 1 },
      { type: 'heading', text: 'Seção', level: 2 },
      { type: 'text', markdown: '#### Fundo' },
    ]);
  });

  it('joins consecutive paragraphs into one text block', () => {
    expect(read('Um.\n\nDois.')).toEqual([{ type: 'text', markdown: 'Um.\n\nDois.' }]);
  });

  it('makes an ordered list into steps, with the rest of each item as its body', () => {
    expect(read('1. Receber\n2. Validar\n   Confere o saldo.\n3. Gravar')).toEqual([
      { type: 'steps', items: [{ title: 'Receber', markdown: '' }, { title: 'Validar', markdown: 'Confere o saldo.' }, { title: 'Gravar', markdown: '' }] },
    ]);
  });

  it('makes a list of named items into cards, and leaves any other list as Markdown', () => {
    expect(read('- **API**: recebe pedidos\n- **Fila** — desacopla\n- `worker` processa')).toEqual([
      { type: 'cards', items: [{ title: 'API', markdown: 'recebe pedidos' }, { title: 'Fila', markdown: 'desacopla' }, { title: '`worker`', markdown: 'processa' }] },
    ]);
    expect(read('- um\n- dois\n- três')).toEqual([{ type: 'text', markdown: '- um\n- dois\n- três' }]);
    expect(read('- **A**: x\n- **B**: y')).toEqual([{ type: 'text', markdown: '- **A**: x\n- **B**: y' }]);
    expect(read('- [ ] **A**: x\n- [x] **B**: y\n- **C**: z')[0]!.type).toBe('text');
  });

  it('keeps a table as a table', () => {
    expect(read('| Nome | Tech |\n|---|---|\n| API | Go |\n| DB | `pg` |')).toEqual([
      { type: 'table', columns: ['Nome', 'Tech'], rows: [['API', 'Go'], ['DB', '`pg`']] },
    ]);
  });

  it('reads a quote as a callout; the tone comes from its alert marker or bold lead', () => {
    expect(read('> [!WARNING]\n> Não exponha a porta.')).toEqual([{ type: 'callout', tone: 'warning', markdown: 'Não exponha a porta.' }]);
    expect(read('> **Risco:** ponto único de falha.')).toEqual([{ type: 'callout', tone: 'warning', title: 'Risco', markdown: 'ponto único de falha.' }]);
    expect(read('> **Atenção** cuidado.')).toEqual([{ type: 'callout', tone: 'warning', title: 'Atenção', markdown: 'cuidado.' }]);
    expect(read('> Só uma citação.')).toEqual([{ type: 'callout', tone: 'info', markdown: 'Só uma citação.' }]);
  });

  it('keeps code with its language and a diagram reference on its own line as an embed', () => {
    expect(read('```ts extra\nconst a = 1;\n```\n\n[[diagram:principal]]')).toEqual([
      { type: 'code', language: 'ts', code: 'const a = 1;' },
      { type: 'diagram', slug: 'principal' },
    ]);
    expect(read('Veja [[diagram:principal]] aqui.')).toEqual([{ type: 'text', markdown: 'Veja [[diagram:principal]] aqui.' }]);
  });

  it('loses no text: every word of the source is in some block', () => {
    const source = '# T\n\nIntro.\n\n## A\n\n1. x\n2. y\n\n> **Nota** z\n\n| h |\n|---|\n| c |\n\n- **n**: m\n- **o**: p\n- **q**: r\n\n```sh\nls\n```\n\nFim.';
    const words = JSON.stringify(read(source));
    for (const word of ['T', 'Intro.', 'A', 'x', 'y', 'z', 'h', 'c', 'n', 'm', 'o', 'p', 'q', 'r', 'ls', 'Fim.']) expect(words).toContain(word);
  });

  it('is empty for an empty document', () => {
    expect(read('')).toEqual([]);
    expect(read('\n\n')).toEqual([]);
  });
});
