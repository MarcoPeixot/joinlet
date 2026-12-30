// @vitest-environment node
/** Every error sentence the servers write is in the catalog, or on the short list of those no screen shows. */
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { translateServerMessage } from './serverMessages';

const ROOT = join(__dirname, '../../../..');
const SOURCES = ['apps/remote/src', 'apps/server/src', 'packages/git/src'];

/** Whole files whose errors only an agent, the operator or the terminal reads. */
const NOT_ON_SCREEN_FILES = [
  'apps/remote/src/config.ts', 'apps/remote/src/backup.ts', 'apps/remote/src/recovery.ts', 'apps/remote/src/accounts.ts', // operator
  'apps/remote/src/fakeGithub.ts', // test double
];
/** Single sentences of that kind in files that do reach the screen. */
const NOT_ON_SCREEN: RegExp[] = [
  // OAuth and MCP tokens: the agent reads these.
  /^(Token MCP|Refresh token|Código |Escopo MCP|Recurso MCP|Cliente MCP|Autorização revogada|URI de retorno)/,
  /^OpenCode Go$/, // a product name
  /^(falha ao |Colaboração: |Joinlet (shutdown|could not finish))/, // server log
  // Written into diagrams and pages the server renders itself, not error messages.
  /^(Serviço "x0" definido|Diretório x0|Projeto x0|Diagrama (inicial )?gerado|Banco de dados|Persistência SQLite|Cache e estado|Barramento|Broker|Armazenamento de arquivos)/,
  /^(Use list_repository_files|Consulta inválida: envie query|A pesquisa na web falhou)/,
  // Said back to the model so that it repairs its own answer.
  /^(Criação inválida|Divisão inválida: envie)/,
  // Operator and terminal.
  /^(STRUKT_|GitHub respondeu|Invalid encryption key|Invalid account|Defina STRUKT_|Frontend não compilado|A autorização expirou\. Rode joinlet|--artifact-url|Settings are read-only in the repository CLI)/,
];

/** Calls and properties whose text becomes an error message. */
const CALL = /(Error|Refused|Conflict|Failure)$|^(error|told|fail|refuse|deny|reject|invalid)$/;

function sentences(path: string): string[] {
  const source = ts.createSourceFile(path, ts.sys.readFile(path)!, ts.ScriptTarget.Latest, true);
  const constants = new Map<string, ts.Expression>();
  const found: string[] = [];
  const collect = (node: ts.Node, seen = 0): void => {
    if (ts.isStringLiteralLike(node)) found.push(node.text);
    else if (ts.isTemplateExpression(node)) found.push(node.head.text + node.templateSpans.map((span, i) => `x${i}` + span.literal.text).join(''));
    else if (ts.isConditionalExpression(node)) { collect(node.whenTrue, seen); collect(node.whenFalse, seen); }
    else if (ts.isBinaryExpression(node)) { collect(node.left, seen); collect(node.right, seen); }
    else if (ts.isIdentifier(node) && seen < 3 && constants.has(node.text)) collect(constants.get(node.text)!, seen + 1);
  };
  const declare = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) constants.set(node.name.text, node.initializer);
    ts.forEachChild(node, declare);
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && CALL.test(node.expression.getText().split('.').pop()!)) node.arguments?.forEach((arg) => collect(arg));
    if (ts.isCallExpression(node) && /warnings\.(push|add)$/.test(node.expression.getText())) node.arguments.forEach((arg) => collect(arg));
    if (ts.isPropertyAssignment(node) && /^(error|detail)$/.test(node.name.getText())) collect(node.initializer);
    // Parsers and checks hand the sentence back as a plain string; reason tables pick it with `?:`.
    const handed = ts.isReturnStatement(node) ? node.expression : ts.isArrowFunction(node) && !ts.isBlock(node.body) ? node.body : ts.isVariableDeclaration(node) && node.initializer && ts.isConditionalExpression(node.initializer) ? node.initializer : undefined;
    if (handed) { const start = found.length; collect(handed); found.splice(start, found.length - start, ...found.slice(start).filter((text) => /^[A-ZÀ-Ú][^<\n]*[.!?)]$/.test(text))); }
    ts.forEachChild(node, visit);
  };
  declare(source);
  visit(source);
  // Codes and identifiers are not sentences.
  return found.filter((text) => /\s/.test(text.trim()) && /[a-zÀ-ÿ]{3}/i.test(text));
}

const files = SOURCES.flatMap((dir) => readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
  .filter((name) => /\.ts$/.test(name) && !/\.test\.|testing|Smoke|Stack/.test(name)).map((name) => join(ROOT, dir, name)));

describe('server error messages', () => {
  it('are all in the catalog, in both languages', () => {
    const missing = files.flatMap((path) => {
      const file = relative(ROOT, path);
      if (NOT_ON_SCREEN_FILES.includes(file)) return [];
      return sentences(path).filter((text) => !NOT_ON_SCREEN.some((skip) => skip.test(text))
        && (translateServerMessage(text, 'en') === undefined || translateServerMessage(text, 'pt-BR') === undefined)).map((text) => `${file}\t${text}`);
    });
    expect(missing).toEqual([]);
  });

  // A general row ("Informe o token {0}.") can swallow a sentence and leave its Portuguese piece in the English one.
  it('leaves no Portuguese in the English of a sentence', () => {
    // The sources only show the frame of these; their pieces are filled in while running.
    const composed = ['Informe o endereço do webhook do Teams.', 'O endereço do webhook do Slack é inválido.', 'O endereço do webhook do Discord não pode ter porta própria.',
      'O token do Notion não pode ter espaços.', 'O token da Atlassian é longo demais.', 'Não foi possível falar com o servidor em http://localhost:11434/v1.',
      'Lista truncada em 100 itens (limite do Notion).', 'Token aceito pelo Notion (Ana); falta informar a página-mãe.', 'Token aceito pelo Notion; a página-mãe está acessível.',
      'Conectado a http://x/v1 (1 modelo), mas o modelo "a" não aparece na lista do servidor. Atenção: o endereço usa http e a chave vai sem criptografia.', 'Conectado a http://x/v1 (3 modelos).'];
    const mixed = [...composed, ...files.flatMap((path) => (NOT_ON_SCREEN_FILES.includes(relative(ROOT, path)) ? [] : sentences(path)))]
      .map((text) => translateServerMessage(text, 'en') ?? '')
      // Quoted names, commands and addresses are kept as written.
      .map((english) => english.replace(/"[^"]*"|\S*\w[./@]\w\S*/g, ''))
      // "do" is also English: only before a name ("do Slack").
      .filter((english) => /\bdo [A-Z]/.test(english) || /[ãõçáéíóúâêô]|\b(os?|da|dos|em|na|para|que|uma|com|sem|seu|sua|esta|esse|essa|não|ao|pelo|pela)\b/i.test(english));
    expect([...new Set(mixed)]).toEqual([]);
  });
});
