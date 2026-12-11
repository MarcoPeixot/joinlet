import { describe, expect, it } from 'vitest';
import { sourceText } from './reader';

describe('sourceText', () => {
  it('keeps a source file that uses a literal NUL as a separator', () => {
    const code = `${'const a = 1;\n'.repeat(50)}const key = \`\${a}\0\${b}\`;\n`;
    expect(sourceText(code)).toBe(code.replace('\0', ' '));
  });
  it('rejects binary content and leaves plain text alone', () => {
    expect(sourceText('PNG' + '\0'.repeat(40))).toBeNull();
    expect(sourceText('export {};\n')).toBe('export {};\n');
  });
});
