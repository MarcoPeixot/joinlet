> Joinlet · Fonte: `apps/web/test-results-split/documents-split-pdf-sideba-65a34-ocument-collapses-the-split-chromium-repeat19/error-context.md`. Projeção do arquivo do repositório. Alterações feitas aqui são preservadas para revisão; o arquivo original não é substituído.

# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: documents-split-pdf.spec.ts >> sidebar navigation opens a tab in the focused group, and deleting the other document collapses the split
- Location: e2e/documents-split-pdf.spec.ts:73:1

# Error details

```
Test timeout of 30000ms exceeded.
```

```
Error: locator.fill: Test timeout of 30000ms exceeded.
Call log:
  - waiting for locator('.cm-content:visible')
    - locator resolved to <div translate="no" role="textbox" autocorrect="off" spellcheck="false" autocapitalize="off" aria-multiline="true" contenteditable="true" data-language="markdown" aria-autocomplete="list" writingsuggestions="false" class="cm-content cm-lineWrapping" aria-label="Conteúdo do documento" aria-placeholder="Escreva algo ou digite / para inserir…">…</div>
    - fill("Texto tres")
  - attempting fill action
    2 × waiting for element to be visible, enabled and editable
      - element is not visible
    - retrying fill action
    - waiting 20ms
    2 × waiting for element to be visible, enabled and editable
      - element is not visible
    - retrying fill action
      - waiting 100ms
    56 × waiting for element to be visible, enabled and editable
       - element is not visible
     - retrying fill action
       - waiting 500ms

```

# Page snapshot

```yaml
- generic [ref=e3]:
  - link "Pular para o canvas" [ref=e4] [cursor=pointer]:
    - /url: "#canvas"
  - status [ref=e5]
  - generic [ref=e6]:
    - banner:
      - generic [ref=e7]:
        - button "Compartilhar workspace" [ref=e9] [cursor=pointer]
        - button "Modelos de diagramas" [ref=e16] [cursor=pointer]
        - button "Comandos (⌘K)" [ref=e21] [cursor=pointer]
        - button "Chat com a IA" [ref=e25] [cursor=pointer]
        - button "Ajuda" [ref=e28] [cursor=pointer]:
          - generic [ref=e29]: "?"
        - button "Configurações (⌘,)" [ref=e30] [cursor=pointer]
    - navigation "Workspace" [ref=e34]:
      - link "Joinlet, início" [ref=e35] [cursor=pointer]:
        - /url: /
        - text: Joinlet
      - generic [ref=e40]:
        - button "Menu do workspace" [ref=e42] [cursor=pointer]:
          - generic [ref=e43]: M
          - generic [ref=e44]: Meu workspace
        - button "Mostrar/ocultar barra lateral (⌘B)" [pressed] [ref=e48] [cursor=pointer]
      - generic [ref=e51]:
        - button "Overview" [ref=e53] [cursor=pointer]
        - generic [ref=e59]:
          - generic [ref=e60]:
            - button "Diagramas · 1" [expanded] [ref=e61] [cursor=pointer]
            - generic [ref=e64]:
              - button "Nova pasta de diagramas" [ref=e65] [cursor=pointer]
              - button "Novo diagrama" [ref=e68] [cursor=pointer]
          - button "Exemplo" [ref=e72] [cursor=pointer]
        - generic [ref=e78]:
          - generic [ref=e79]:
            - button "Documentos · 3" [expanded] [ref=e80] [cursor=pointer]
            - generic [ref=e83]:
              - button "Nova pasta de documentos" [ref=e84] [cursor=pointer]
              - button "Novo documento" [ref=e87] [cursor=pointer]
          - generic [ref=e89]:
            - button "Um" [ref=e91] [cursor=pointer]
            - button "Dois" [ref=e97] [cursor=pointer]
            - button "Tres" [ref=e104] [cursor=pointer]
        - generic [ref=e109]:
          - generic [ref=e110]:
            - button "Sketches" [expanded] [ref=e111] [cursor=pointer]
            - generic [ref=e114]:
              - button "Nova pasta de sketches" [ref=e115] [cursor=pointer]
              - button "Novo sketch" [ref=e118] [cursor=pointer]
          - button "Criar sketch" [ref=e121] [cursor=pointer]
      - region "Primeiros passos" [ref=e123]:
        - generic [ref=e124]:
          - generic [ref=e125]: Começando · 0/4
          - button "Fazer o tour" [ref=e126] [cursor=pointer]: Tour
          - button "Recolher primeiros passos" [ref=e127] [cursor=pointer]
          - button "Ocultar primeiros passos" [ref=e130] [cursor=pointer]
        - list [ref=e134]:
          - listitem [ref=e135]:
            - button "Editar diagrama" [ref=e136] [cursor=pointer]
          - listitem [ref=e139]:
            - button "Adicionar documentação" [ref=e140] [cursor=pointer]
          - listitem [ref=e143]:
            - button "Salvar uma versão" [ref=e144] [cursor=pointer]
          - listitem [ref=e147]:
            - button "Exportar backup" [ref=e148] [cursor=pointer]
      - combobox "Idioma" [ref=e157] [cursor=pointer]:
        - option "PT-BR" [selected]
        - option "EN"
      - 'generic "Salvo em: Navegador" [ref=e158]':
        - generic [ref=e161]: Navegador
        - 'status "Salvo: todas as mudanças estão guardadas" [ref=e162]':
          - generic [ref=e164]: Salvo
      - separator "Redimensionar sidebar" [ref=e165]
    - main [ref=e166]:
      - heading "Joinlet — Tres" [level=1] [ref=e167]
      - region "Grupo de editores 1" [ref=e170]:
        - generic [ref=e171]:
          - tablist "Abas abertas" [ref=e172]:
            - tab "Exemplo" [ref=e173] [cursor=pointer]
            - generic [ref=e179] [cursor=pointer]
            - tab "Um" [ref=e183] [cursor=pointer]
            - generic [ref=e188] [cursor=pointer]
            - tab "Dois" [ref=e192] [cursor=pointer]
            - generic [ref=e197] [cursor=pointer]
            - tab "Tres" [selected] [ref=e201] [cursor=pointer]
            - generic [ref=e206] [cursor=pointer]
          - generic [ref=e210]:
            - button "Dividir à direita" [ref=e211] [cursor=pointer]
            - button "Ações do grupo" [ref=e214] [cursor=pointer]
        - tabpanel "Tres" [ref=e220]:
          - 'region "Documento: Tres" [ref=e224]':
            - generic [ref=e225]:
              - generic [ref=e227]:
                - generic [ref=e228]:
                  - generic [ref=e229]: Documentos
                  - strong [ref=e235]: Tres
                - generic [ref=e236]:
                  - button "Exportar PDF" [ref=e237] [cursor=pointer]
                  - button "Dividir documentos" [ref=e242] [cursor=pointer]:
                    - generic [ref=e245]: Dividir
                  - group "Modo do documento" [ref=e247]:
                    - button "Editar" [pressed] [ref=e248] [cursor=pointer]
                    - button "Visual" [ref=e252] [cursor=pointer]
                  - button "Mostrar formatação" [ref=e256] [cursor=pointer]
                  - button "Vínculos do documento" [ref=e258] [cursor=pointer]
                  - button "Comentar a seleção (⌘⌥M)" [ref=e262] [cursor=pointer]
                  - button "Comentários" [ref=e265] [cursor=pointer]
              - generic [ref=e270]:
                - group "Editor do documento" [ref=e271]:
                  - generic "Rolagem do documento" [ref=e273]:
                    - textbox "Conteúdo do documento" [ref=e274]:
                      - generic [ref=e275]: Tres
                      - generic [ref=e277]: Digite / para inserir um bloco
                - generic [ref=e278]:
                  - paragraph [ref=e279]: Começar com um modelo
                  - generic [ref=e280]:
                    - button "Visão da arquitetura" [ref=e281] [cursor=pointer]
                    - button "Registro de decisão" [ref=e286] [cursor=pointer]
              - generic [ref=e289]:
                - generic [ref=e290]: Edição ao vivo
                - generic [ref=e291]: 1 palavra · 1 min de leitura
```

# Test source

```ts
  1   | import { expect, test } from '@playwright/test';
  2   | import type { Page } from '@playwright/test';
  3   | import { readFile } from './storage';
  4   | import { axeFindings } from './support/axe';
  5   | import { itemAction } from './sidebarMenu';
  6   | 
  7   | const side = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });
  8   | async function create(page: Page, title: string, text = '') {
  9   |   await side(page).getByRole('button', { name: 'Novo documento' }).click();
  10  |   await page.getByRole('textbox', { name: 'Nome do documento', exact: true }).fill(title);
  11  |   await page.keyboard.press('Enter');
  12  |   await expect(page.locator('.cm-content:visible')).toHaveCount(1);
> 13  |   await page.locator('.cm-content:visible').fill(text);
      |                                             ^ Error: locator.fill: Test timeout of 30000ms exceeded.
  14  | }
  15  | async function openSplit(page: Page, title: string) {
  16  |   await page.getByRole('button', { name: 'Dividir documentos', exact: true }).click();
  17  |   await page.getByRole('menuitem', { name: title, exact: true }).click();
  18  |   await expect(page.locator('.cm-content:visible')).toHaveCount(2);
  19  | }
  20  | test.beforeEach(async ({ page }) => {
  21  |   await page.goto('/app/');
  22  |   await expect(page.locator('.react-flow__node[data-id="Kafka"]')).toBeVisible();
  23  | });
  24  | 
  25  | test('two documents edit, save and undo independently; focus follows the chat target', async ({ page }, info) => {
  26  |   await page.addStyleTag({ content: '* { animation-duration: 0s !important; transition-duration: 0s !important; }' });
  27  |   await create(page, 'Segundo', 'Segundo original');
  28  |   await create(page, 'Terceiro', 'Terceiro original');
  29  |   await create(page, 'Primeiro', 'Primeiro original');
  30  |   // Begin an undo history before opening the split: the first editor must survive.
  31  |   const first = page.getByRole('region', { name: 'Documento: Primeiro', exact: true });
  32  |   await first.locator('.cm-content').click();
  33  |   await page.keyboard.press('ControlOrMeta+End');
  34  |   await page.keyboard.type(' editado');
  35  |   await openSplit(page, 'Segundo');
  36  |   const second = page.getByRole('region', { name: 'Documento: Segundo', exact: true });
  37  |   await expect(second).toHaveAttribute('data-active', 'true');
  38  |   await second.locator('.cm-content').click();
  39  |   await page.keyboard.press('ControlOrMeta+End');
  40  |   await page.keyboard.type(' também');
  41  |   await expect.poll(() => readFile(page, 'docs/segundo.md')).toBe('Segundo original também');
  42  |   await first.locator('.cm-content').click();
  43  |   await page.keyboard.press('ControlOrMeta+z');
  44  |   await expect.poll(() => readFile(page, 'docs/primeiro.md')).toBe('Primeiro original');
  45  |   await expect(second.locator('.cm-content')).toContainText('também');
  46  |   await page.getByRole('button', { name: 'Chat com a IA', exact: true }).click();
  47  |   const chat = page.getByRole('complementary', { name: 'Chat com a IA', exact: true });
  48  |   await expect(chat).toContainText('Lendo: Primeiro');
  49  |   await second.locator('.cm-content').click();
  50  |   await expect(chat).toContainText('Lendo: Segundo');
  51  |   await page.keyboard.press('ControlOrMeta+z');
  52  |   await expect.poll(() => readFile(page, 'docs/segundo.md')).toBe('Segundo original');
  53  |   await page.getByRole('button', { name: 'Chat com a IA', exact: true }).click();
  54  |   const separator = page.getByRole('separator', { name: 'Redimensionar grupos de editores' });
  55  |   await separator.focus();
  56  |   await page.keyboard.press('ArrowRight');
  57  |   await expect(separator).toHaveAttribute('aria-valuenow', '55');
  58  |   await first.locator('xpath=ancestor::section[@data-editor-group]').getByRole('tab', { name: 'Terceiro', exact: true }).click();
  59  |   await expect(page.getByRole('region', { name: 'Documento: Terceiro', exact: true })).toBeVisible();
  60  |   await expect(second).toBeVisible();
  61  |   expect(await axeFindings(page)).toEqual([]);
  62  |   await page.screenshot({ path: info.outputPath('two-documents.png'), animations: 'disabled' });
  63  |   await second.locator('.cm-content').click();
  64  |   await second.locator('xpath=ancestor::section[@data-editor-group]').getByRole('button', { name: 'Ações do grupo' }).click();
  65  |   await page.getByRole('menuitem', { name: 'Unir todos os grupos' }).click();
  66  |   await expect(page.locator('.cm-content:visible')).toHaveCount(1);
  67  |   await expect(second).toBeVisible();
  68  |   await second.locator('.cm-content').click();
  69  |   await page.keyboard.press('ControlOrMeta+Shift+z');
  70  |   await expect.poll(() => readFile(page, 'docs/segundo.md')).toBe('Segundo original também');
  71  | });
  72  | 
  73  | test('sidebar navigation opens a tab in the focused group, and deleting the other document collapses the split', async ({ page }) => {
  74  |   await create(page, 'Um', 'Texto um');
  75  |   await create(page, 'Dois', 'Texto dois');
  76  |   await create(page, 'Tres', 'Texto tres');
  77  |   await side(page).getByRole('button', { name: 'Um', exact: true }).click();
  78  |   await openSplit(page, 'Dois');
  79  |   await side(page).getByRole('button', { name: 'Tres', exact: true }).click();
  80  |   await expect(page.getByRole('region', { name: 'Documento: Um', exact: true })).toBeVisible();
  81  |   await expect(page.getByRole('region', { name: 'Documento: Tres', exact: true })).toBeVisible();
  82  |   await expect(page.getByRole('region', { name: 'Documento: Dois', exact: true })).not.toBeVisible();
  83  |   await side(page).getByRole('button', { name: 'Um', exact: true }).hover();
  84  |   await itemAction(page, 'Um', 'Excluir');
  85  |   await expect(page.locator('.cm-content:visible')).toHaveCount(1);
  86  |   await expect(page.getByRole('region', { name: 'Documento: Tres', exact: true })).toBeVisible();
  87  | });
  88  | 
  89  | test('split stacks two editable documents on mobile without horizontal page overflow', async ({ page }, info) => {
  90  |   await page.setViewportSize({ width: 390, height: 960 });
  91  |   await create(page, 'Um');
  92  |   // Creation inside the split works even when there is no second document yet.
  93  |   await page.getByRole('button', { name: 'Dividir documentos', exact: true }).click();
  94  |   await page.getByRole('menuitem', { name: 'Criar documento ao lado', exact: true }).click();
  95  |   await expect(page.locator('.cm-content:visible')).toHaveCount(2);
  96  |   const panels = page.locator('.sk-doc-pane:visible');
  97  |   const a = (await panels.nth(0).boundingBox())!;
  98  |   const b = (await panels.nth(1).boundingBox())!;
  99  |   expect(b.y).toBeGreaterThanOrEqual(a.y + a.height - 1);
  100 |   expect(await page.locator('body').evaluate((el) => el.scrollWidth <= innerWidth)).toBe(true);
  101 |   await panels.last().locator('.cm-content').fill('Texto do segundo documento');
  102 |   await expect.poll(() => readFile(page, 'docs/sem-titulo.md')).toBe('Texto do segundo documento');
  103 |   await page.screenshot({ path: info.outputPath('mobile-two-documents.png'), animations: 'disabled' });
  104 | });
  105 | 
  106 | test('exports the latest document as a downloadable paginated PDF without editor chrome', async ({ page }, info) => {
  107 |   test.setTimeout(90_000);
  108 |   const content = '# Arquitetura de pagamentos\n\nDecisões técnicas, integração e observabilidade.\n\n' + Array.from({ length: 12 }, (_, index) => `## ${index + 1}. Componentes e responsabilidades\n\nO **serviço de pagamentos** autentica a transação e publica eventos. A integração mantém idempotência, rastreabilidade e recuperação de falhas.\n\n| Componente | Responsabilidade |\n| --- | --- |\n| API Gateway | Autenticação e autorização |\n| Pagamentos | Processamento e confirmação |\n| Fila | Entrega assíncrona e retentativas |\n\n> Decisão: manter a consistência das transações.\n\n- Monitorar a latência.\n- Registrar falhas e tentativas.\n\n\`\`\`typescript\nconst payment = await client.create({ currency: "BRL" });\n\`\`\`\n\n`).join('') + 'MARCADOR FINAL: conteúdo atualizado antes de salvar.\n';
  109 |   await create(page, 'Pagamentos PDF', content);
  110 |   const downloaded = page.waitForEvent('download');
  111 |   await page.getByRole('button', { name: 'Exportar PDF', exact: true }).click();
  112 |   const file = await downloaded;
  113 |   expect(file.suggestedFilename()).toBe('pagamentos-pdf.pdf');
```