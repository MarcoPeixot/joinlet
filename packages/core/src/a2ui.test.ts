import { describe, expect, it } from 'vitest';
import { A2UI_LIMITS, readA2uiMessages, splitA2ui, stripA2ui } from './a2ui';

const surface = (...components: unknown[]) => [{ version: '1.0', createSurface: { surfaceId: 's', components } }];
const ok = (value: unknown) => readA2uiMessages(JSON.stringify(value));

describe('splitA2ui', () => {
  it('keeps plain text as one segment', () => {
    expect(splitA2ui('Olá.\n\nOutra linha.')).toEqual([{ type: 'text', text: 'Olá.\n\nOutra linha.' }]);
    expect(splitA2ui('')).toEqual([]);
  });

  it('pulls an a2ui fence out, in order, between the text around it', () => {
    expect(splitA2ui('Antes.\n\n```a2ui\n[{"a":1}]\n```\n\nDepois.')).toEqual([
      { type: 'text', text: 'Antes.\n' },
      { type: 'a2ui', source: '[{"a":1}]', complete: true },
      { type: 'text', text: '\nDepois.' },
    ]);
  });

  it('marks an interface still being written (a stream) as incomplete', () => {
    expect(splitA2ui('Veja:\n```a2ui\n[{"version":"1.0"')).toEqual([
      { type: 'text', text: 'Veja:' },
      { type: 'a2ui', source: '[{"version":"1.0"', complete: false },
    ]);
  });

  it('leaves other fences alone, even one that quotes an a2ui fence', () => {
    const quoted = '````md\n```a2ui\n[]\n```\n````';
    expect(splitA2ui(quoted)).toEqual([{ type: 'text', text: quoted }]);
    const json = '```json\n{"a":1}\n```';
    expect(splitA2ui(json)).toEqual([{ type: 'text', text: json }]);
    expect(splitA2ui('~~~a2ui\n[]\n~~~')).toEqual([{ type: 'text', text: '~~~a2ui\n[]\n~~~' }]);
  });

  it('takes several interfaces in one answer', () => {
    const kinds = splitA2ui('```a2ui\n[]\n```\ntexto\n```A2UI\n[]\n```').map((s) => s.type);
    expect(kinds).toEqual(['a2ui', 'text', 'a2ui']);
  });

  it('loses no text', () => {
    const text = 'a\n```js\nx\n```\nb\n```a2ui\n[]\n```\nc';
    const joined = splitA2ui(text).filter((s) => s.type === 'text').map((s) => (s as { text: string }).text).join('\n');
    expect(joined).toBe('a\n```js\nx\n```\nb\nc');
  });
});

describe('readA2uiMessages', () => {
  const root = { id: 'root', component: 'Column', children: ['t'] };
  const text = { id: 't', component: 'Text', text: 'Oi' };

  it('accepts a list of messages, or a single one, with allowed components', () => {
    expect(ok(surface(root, text))).toEqual({ ok: true, messages: surface(root, text) });
    expect(ok(surface(root, text)[0])).toMatchObject({ ok: true });
  });

  it.each([
    ['not JSON', '{nope'],
    ['no version', JSON.stringify([{ createSurface: { surfaceId: 's' } }])],
    ['wrong version', JSON.stringify([{ version: '0.8', createSurface: { surfaceId: 's' } }])],
    ['a message the chat does not take', JSON.stringify([{ version: '1.0', callRendererFunction: {} }])],
    ['two kinds in one message', JSON.stringify([{ version: '1.0', createSurface: {}, deleteSurface: {} }])],
    ['empty', '[]'],
  ])('rejects %s', (_name, source) => {
    expect(readA2uiMessages(source)).toMatchObject({ ok: false });
  });

  it.each(['Image', 'Video', 'AudioPlayer', 'Icon', 'Modal', 'Script'])('rejects the %s component: nothing the model names may make the browser fetch', (component) => {
    expect(ok(surface(root, { id: 'x', component, url: 'https://evil.example/a.png' }))).toMatchObject({ ok: false, error: expect.stringContaining('componente não permitido') });
  });

  it('rejects a component with no id, and functions outside the allowlist (openUrl)', () => {
    expect(ok(surface({ component: 'Text', text: 'x' }))).toMatchObject({ ok: false });
    const button = { id: 'b', component: 'Button', child: 't', action: { functionCall: { '@call': 'openUrl', args: { url: 'https://evil.example' } } } };
    expect(ok(surface(root, text, button))).toMatchObject({ ok: false, error: expect.stringContaining('openUrl') });
    const fine = { id: 'b', component: 'Button', child: 't', action: { event: { name: 'ok', context: { n: { '@call': 'length', args: { value: 'x' } } } } } };
    expect(ok(surface(root, text, fine))).toMatchObject({ ok: true });
  });

  it('bounds size, component count and nesting', () => {
    expect(readA2uiMessages(' '.repeat(A2UI_LIMITS.source + 1))).toMatchObject({ ok: false });
    expect(ok(surface(...Array.from({ length: A2UI_LIMITS.components + 1 }, (_, i) => ({ id: `t${i}`, component: 'Text', text: 'x' }))))).toMatchObject({ ok: false, error: 'componentes demais' });
    let deep: unknown = 'x';
    for (let i = 0; i < 60; i++) deep = { a: deep };
    expect(ok(surface(root, { id: 'd', component: 'Text', text: deep }))).toMatchObject({ ok: false });
    expect(ok(Array.from({ length: A2UI_LIMITS.messages + 1 }, () => ({ version: '1.0', deleteSurface: { surfaceId: 's' } })))).toMatchObject({ ok: false });
  });

  it('refuses __proto__ keys', () => {
    expect(readA2uiMessages('[{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/","value":{"__proto__":{"x":1}}}}]')).toMatchObject({ ok: false });
  });
});

describe('stripA2ui', () => {
  it('leaves the words around an interface, and nothing of its JSON', () => {
    expect(stripA2ui('Preencha:\n\n```a2ui\n[{"version":"1.0"}]\n```\n\nDepois eu continuo.')).toBe('Preencha:\n\nDepois eu continuo.');
  });

  it('keeps other code fences, drops an unclosed interface, and is empty for an answer that was only an interface', () => {
    expect(stripA2ui('a\n```json\n{"x":1}\n```\nb')).toBe('a\n```json\n{"x":1}\n```\nb');
    expect(stripA2ui('Veja:\n```a2ui\n[{"ver')).toBe('Veja:');
    expect(stripA2ui('```a2ui\n[]\n```')).toBe('');
  });
});
