// @vitest-environment node
/** A failure's text may carry the technical detail after a separator: on screen it goes through `ErrorText`, which collapses it. */
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const SRC = join(__dirname, '..');
/** Names that hold what went wrong. */
const HOLDS = /error|problem|failure|notice|refus|detail|prText|warning|message|reason|said/i;
/** Matched by name, but never a failure's text. */
const NOT_A_FAILURE = [
  // People\'s text, the AI\'s, diagram diagnostics or our own sentences.
  'app/RepositorySyncNotice.tsx\tmessage',
  'chat/ChatPanel.tsx\tmessage.assistant.name',
  'chat/ChatPanel.tsx\tmessage.content',
  'chat/ChatPanel.tsx\tmessage.changeSummary',
  'comments/ThreadCard.tsx\tmessage.author.name',
  'landing/Workbench.tsx\tmessage',
  'panels/AccuracyPanel.tsx\titem.message',
  'panels/Inspector.tsx\titem.message',
  'panels/Inspector.tsx\tmessageIndex',
  'panels/Inspector.tsx\treason',
  'panels/RepositoryConnection.tsx\tp.reason',
  'perspectives/PerspectivesPanel.tsx\titem.reason',
  'ui/LiveRegion.tsx\tmessage',
  'analytics/ConsentView.tsx\tanalyticsNotice[getLocale()]',
  'chat/JoActivity.tsx\tdetail', // the search being run
  'panels/BranchComparePanel.tsx\tdetail', // lines of a diff
  'panels/CodePanel.tsx\twarning', // our own import notes
  'panels/CommandPalette.tsx\tcommand.detail', // a command's description
  'ui/ChunkBoundary.tsx\tGENERIC_ERROR_MESSAGE',
  'ui/ErrorText.tsx\tdetail',
];
/** Attributes that take plain text only: the sentence alone, `.split(DETAIL)[0]`. */
const PLAIN = /^(title|aria-label|placeholder|alt|data-tooltip|label|description)$/;

/** The expression's parts that would reach the screen as they are. */
function shown(node: ts.Expression): ts.Expression[] {
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)) return shown(node.expression);
  if (ts.isConditionalExpression(node)) return [...shown(node.whenTrue), ...shown(node.whenFalse)];
  if (ts.isBinaryExpression(node)) return node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? shown(node.right) : [...shown(node.left), ...shown(node.right)];
  if (ts.isTemplateExpression(node)) return node.templateSpans.flatMap((span) => shown(span.expression));
  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return [node];
  if (ts.isCallExpression(node) && /^(uiText|systemMessage|errorText)$/.test(node.expression.getText())) return node.expression.getText() === 'errorText' ? [node] : node.arguments.flatMap((arg) => ts.isArrayLiteralExpression(arg) ? arg.elements.flatMap(shown) : shown(arg));
  return [];
}

it('shows no failure text without ErrorText', () => {
  const found = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.tsx') && !name.includes('.test.')).flatMap((name) => {
    const path = join(SRC, name);
    const source = ts.createSourceFile(path, ts.sys.readFile(path)!, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const out: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isJsxExpression(node) && node.expression) {
        const attribute = ts.isJsxAttribute(node.parent) ? node.parent.name.getText() : null;
        if (attribute === null || PLAIN.test(attribute)) for (const part of shown(node.expression)) {
          const text = part.getText();
          const at = `${relative(SRC, path)}\t${text}`;
          if (HOLDS.test(text) && !/\.length$|split\(DETAIL\)/.test(text) && !NOT_A_FAILURE.includes(at)) out.push(`${at}\tline ${source.getLineAndCharacterOfPosition(part.getStart()).line + 1}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return out;
  });
  expect(found).toEqual([]);
});
