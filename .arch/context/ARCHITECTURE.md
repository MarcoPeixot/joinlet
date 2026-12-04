# Arquitetura — Joinlet

> Gerado pelo Joinlet a partir de `.arch/`. Não edite à mão: mude os diagramas e os documentos no Joinlet e este arquivo se atualiza.

Cada diagrama traz o código JSON do Joinlet, que é a fonte da verdade, seguido das tabelas de componentes e conexões e de trechos dos documentos ligados aos componentes.

## Diagramas

- [Arquitetura do Joinlet](diagrams/arquitetura-do-joinlet.md) — 11 componentes, 14 conexões
- [Distribuição do código Joinlet](diagrams/distribuicao-do-codigo-joinlet.md) — 5 componentes, 4 conexões
- [Fluxo de release proposto](diagrams/fluxo-de-release-proposto.md) — 9 componentes, 9 conexões

## Arquitetura do Joinlet

`.arch/diagrams/arquitetura-do-joinlet.strukt.json` · 11 componentes, 14 conexões

```json
{
  "$schema": "./strukt.schema.json",
  "version": 1,
  "style": {
    "direction": "down",
    "colorMode": "outline",
    "styleMode": "plain"
  },
  "nodes": [
    {
      "id": "Web",
      "label": "Editor web",
      "presentation": "card",
      "layoutRole": "entry",
      "icon": "browser",
      "tech": "React · Vite",
      "description": "Canvas, documentos, sketches e adaptadores; prévia pública browser-preview abre um workspace sem conta em IndexedDB, com contas adicionais futuras. O modo remoto autenticado permanece separado. Landing e documentação estática bilíngue oferecem acesso ao repositório público; guias seguem os grupos do menu também na paginação. Tema escuro e inglês por padrão, preservando escolhas salvas. A configuração de IA na prévia pública explica a limitação e orienta a execução local sem tentar carregar provedores indisponíveis. Métricas opcionais e explícitas dependem da configuração do operador e consentimento do visitante, sem conteúdo dos projetos. Analytics opcional v2 cobre landing, guias e editor com consentimento versionado, contexto categórico, IDs idempotentes e atribuição consentida entre origens do operador. Ativação exige alteração significativa seguida de gravação concluída; exportações têm formato explícito. Não envia conteúdo, nomes, caminhos ou erros livres. A entrada hospedada oferece cadastro, login e troca de senha; GitHub aparece apenas quando configurado. A tela de login exporta rascunhos antigos em IndexedDB sem apagá-los. O formulário é carregado sob demanda sem introduzir importação dinâmica do barrel completo de workspace, evitando ciclos de inicialização no build. Contas hospedadas podem editar nome e foto rasterizada em Configurações, com telas em português e inglês carregadas sob demanda. Em browser-preview, abre um workspace local sem login/cadastro; workspaces adicionais mostram indisponibilidade temporária sem oferecer autenticação. Contas hospedadas não são acessadas ou migradas por essa modalidade. O seletor de orientação recompõe direção e posições em um passo; propostas da IA que mudam a direção recalculam o layout. A fonte Joinlet Cloud ativa colaboração de diagramas e documentos; avisos de revisão não recarregam o workspace durante a resposta da IA. Edições concorrentes reais continuam invalidando a proposta."
    },
    {
      "id": "Local",
      "label": "API local",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "terminal",
      "tech": "Hono · Bun",
      "description": "IA, Git, filesystem e integrações locais; self-hosted sem cotas comerciais, com limites técnicos e origem local."
    },
    {
      "id": "Remote",
      "label": "Backend hospedável",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "server",
      "tech": "Express · Bun",
      "description": "OAuth, contas, workspaces hospedados, convites, MCP remoto e admissão; política self-hosted por padrão ou Cloud escolhida no ambiente confiável. A autenticação por e-mail/senha usa Argon2id assíncrono, limites por IP/identificador, CSRF e sessões revogáveis por versão. O modo senha inicia sem credenciais GitHub. Confirmação, recuperação por e-mail e vínculo entre métodos ficam fora desta primeira entrega; o endereço não é identidade verificada. Analytics do HTML remoto permanece opcional por configuração explícita. Perfil pessoal exige sessão e CSRF, sem alterar e-mail ou privilégios. Diretório de contas é somente leitura, desabilitado sem credencial dedicada de serviço; o proxy público bloqueia /api/internal. A projeção paginada contém cadastro e métodos de acesso, sem senhas, sessões, chaves ou conteúdo de projetos. O painel administrativo do operador permanece separado."
    },
    {
      "id": "Agents",
      "label": "CLI e MCP",
      "presentation": "card",
      "layoutRole": "entry",
      "icon": "bot",
      "description": "Leitura e escrita de arquitetura, contexto, evidências, importação e validação."
    },
    {
      "id": "Extension",
      "label": "Extensão VS Code",
      "presentation": "card",
      "layoutRole": "entry",
      "icon": "code",
      "description": "Comandos e diagnósticos de diagramas no editor."
    },
    {
      "id": "Domain",
      "label": "Modelo e operações",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "layers",
      "description": "Core, formatos JSON/DSL, operações validadas, layout e Git. Composição reserva dimensões de grupos aninhados e aplica a direção às camadas internas; o fallback retorna tamanhos explícitos."
    },
    {
      "id": "Workspace",
      "label": "Workspace",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "folder",
      "description": "Manifesto, versões, contexto, evidências e Yjs; política self-hosted separada das cotas da Cloud, isoladas por requisição."
    },
    {
      "id": "Browser",
      "label": "Armazenamento local",
      "presentation": "card",
      "layoutRole": "shared",
      "icon": "hard-drive",
      "tech": "IndexedDB · File System Access",
      "description": "Persistência em IndexedDB ou pasta do usuário. O salvador distingue gravação efetiva, erro terminal, cancelamento e dados já conhecidos; telemetria de conteúdo salvo só acompanha gravações reais após interação significativa. Memória volátil não é tratada como persistência."
    },
    {
      "id": "SQLite",
      "label": "Persistência hospedada",
      "presentation": "card",
      "layoutRole": "shared",
      "icon": "database",
      "tech": "SQLite",
      "description": "Dados e segredos de runtime pertencem ao operador e ficam fora do Git. Contas têm IDs internos independentes de subjects GitHub; migração versionada reserva IDs legados e preserva dados. Senhas são hashes; trocar senha invalida sessões antigas. A ferramenta recovery invalida acessos e convites em snapshots restaurados sem apagar workspaces. Migração v2 adiciona foto e datas sem inventar datas históricas. Nome/foto pertencem ao ID interno; sessões existentes leem o nome atual. Cadastros novos e logins passam a registrar seus instantes."
    },
    {
      "id": "GitHub",
      "label": "GitHub",
      "presentation": "card",
      "layoutRole": "shared",
      "icon": "github",
      "description": "OAuth e workspace por branch compartilhada. A sessão web seleciona repositórios autorizados pela GitHub App. A revisão compara o ancestral comum com a revisão do PR. O Git local troca branches com árvore limpa e atualiza a upstream em fast-forward."
    },
    {
      "id": "AI",
      "label": "Providers de IA",
      "presentation": "card",
      "layoutRole": "shared",
      "icon": "sparkles",
      "description": "BYOK; hosted usa chaves pessoais cifradas e origens públicas permitidas."
    }
  ],
  "connections": [
    {
      "from": "Web",
      "to": "Local",
      "label": "API local opcional"
    },
    {
      "from": "Web",
      "to": "Remote",
      "label": "HTTP e WebSocket"
    },
    {
      "from": "Web",
      "to": "Browser",
      "label": "persistência local"
    },
    {
      "from": "Local",
      "to": "Domain",
      "label": "operações e formatos"
    },
    {
      "from": "Web",
      "to": "Workspace",
      "label": "arquivos e estado"
    },
    {
      "from": "Remote",
      "to": "Workspace",
      "label": "admissão e persistência"
    },
    {
      "from": "Agents",
      "to": "Workspace",
      "label": ".arch e contexto"
    },
    {
      "from": "Extension",
      "to": "Domain",
      "label": "schema e diagnósticos"
    },
    {
      "from": "Workspace",
      "to": "Domain",
      "label": "modelo compartilhado"
    },
    {
      "from": "Remote",
      "to": "SQLite",
      "label": "arquivos, sessões e salas"
    },
    {
      "from": "Remote",
      "to": "GitHub",
      "label": "OAuth e branch/PR"
    },
    {
      "from": "Local",
      "to": "AI",
      "label": "credenciais do operador"
    },
    {
      "from": "Remote",
      "to": "AI",
      "label": "credenciais pessoais"
    },
    {
      "from": "Local",
      "to": "Workspace",
      "label": "pasta local"
    }
  ]
}
```

### Componentes

| Componente | Tipo | Tecnologia | Descrição | Grupo |
| --- | --- | --- | --- | --- |
| Editor web (`Web`) | nó | React · Vite | Canvas, documentos, sketches e adaptadores; prévia pública browser-preview abre um workspace sem conta em IndexedDB, com contas adicionais futuras. O modo remoto autenticado permanece separado. Landing e documentação estática bilíngue oferecem acesso ao repositório público; guias seguem os grupos do menu também na paginação. Tema escuro e inglês por padrão, preservando escolhas salvas. A configuração de IA na prévia pública explica a limitação e orienta a execução local sem tentar carregar provedores indisponíveis. Métricas opcionais e explícitas dependem da configuração do operador e consentimento do visitante, sem conteúdo dos projetos. Analytics opcional v2 cobre landing, guias e editor com consentimento versionado, contexto categórico, IDs idempotentes e atribuição consentida entre origens do operador. Ativação exige alteração significativa seguida de gravação concluída; exportações têm formato explícito. Não envia conteúdo, nomes, caminhos ou erros livres. A entrada hospedada oferece cadastro, login e troca de senha; GitHub aparece apenas quando configurado. A tela de login exporta rascunhos antigos em IndexedDB sem apagá-los. O formulário é carregado sob demanda sem introduzir importação dinâmica do barrel completo de workspace, evitando ciclos de inicialização no build. Contas hospedadas podem editar nome e foto rasterizada em Configurações, com telas em português e inglês carregadas sob demanda. Em browser-preview, abre um workspace local sem login/cadastro; workspaces adicionais mostram indisponibilidade temporária sem oferecer autenticação. Contas hospedadas não são acessadas ou migradas por essa modalidade. O seletor de orientação recompõe direção e posições em um passo; propostas da IA que mudam a direção recalculam o layout. A fonte Joinlet Cloud ativa colaboração de diagramas e documentos; avisos de revisão não recarregam o workspace durante a resposta da IA. Edições concorrentes reais continuam invalidando a proposta. | — |
| API local (`Local`) | nó | Hono · Bun | IA, Git, filesystem e integrações locais; self-hosted sem cotas comerciais, com limites técnicos e origem local. | — |
| Backend hospedável (`Remote`) | nó | Express · Bun | OAuth, contas, workspaces hospedados, convites, MCP remoto e admissão; política self-hosted por padrão ou Cloud escolhida no ambiente confiável. A autenticação por e-mail/senha usa Argon2id assíncrono, limites por IP/identificador, CSRF e sessões revogáveis por versão. O modo senha inicia sem credenciais GitHub. Confirmação, recuperação por e-mail e vínculo entre métodos ficam fora desta primeira entrega; o endereço não é identidade verificada. Analytics do HTML remoto permanece opcional por configuração explícita. Perfil pessoal exige sessão e CSRF, sem alterar e-mail ou privilégios. Diretório de contas é somente leitura, desabilitado sem credencial dedicada de serviço; o proxy público bloqueia /api/internal. A projeção paginada contém cadastro e métodos de acesso, sem senhas, sessões, chaves ou conteúdo de projetos. O painel administrativo do operador permanece separado. | — |
| CLI e MCP (`Agents`) | nó | — | Leitura e escrita de arquitetura, contexto, evidências, importação e validação. | — |
| Extensão VS Code (`Extension`) | nó | — | Comandos e diagnósticos de diagramas no editor. | — |
| Modelo e operações (`Domain`) | nó | — | Core, formatos JSON/DSL, operações validadas, layout e Git. Composição reserva dimensões de grupos aninhados e aplica a direção às camadas internas; o fallback retorna tamanhos explícitos. | — |
| `Workspace` | nó | — | Manifesto, versões, contexto, evidências e Yjs; política self-hosted separada das cotas da Cloud, isoladas por requisição. | — |
| Armazenamento local (`Browser`) | nó | IndexedDB · File System Access | Persistência em IndexedDB ou pasta do usuário. O salvador distingue gravação efetiva, erro terminal, cancelamento e dados já conhecidos; telemetria de conteúdo salvo só acompanha gravações reais após interação significativa. Memória volátil não é tratada como persistência. | — |
| Persistência hospedada (`SQLite`) | nó | SQLite | Dados e segredos de runtime pertencem ao operador e ficam fora do Git. Contas têm IDs internos independentes de subjects GitHub; migração versionada reserva IDs legados e preserva dados. Senhas são hashes; trocar senha invalida sessões antigas. A ferramenta recovery invalida acessos e convites em snapshots restaurados sem apagar workspaces. Migração v2 adiciona foto e datas sem inventar datas históricas. Nome/foto pertencem ao ID interno; sessões existentes leem o nome atual. Cadastros novos e logins passam a registrar seus instantes. | — |
| `GitHub` | nó | — | OAuth e workspace por branch compartilhada. A sessão web seleciona repositórios autorizados pela GitHub App. A revisão compara o ancestral comum com a revisão do PR. O Git local troca branches com árvore limpa e atualiza a upstream em fast-forward. | — |
| Providers de IA (`AI`) | nó | — | BYOK; hosted usa chaves pessoais cifradas e origens públicas permitidas. | — |

### Evidências no código

- `AI`: `apps/remote/src/hostedAi.ts#L149` — trecho esperado: `export function createHostedAi`
- `Agents`: `apps/mcp/src/server.ts#L39` — trecho esperado: `export function createStruktServer`
- `Agents`: `apps/cli/src/commands/init.ts` — trecho esperado: `export async function runInit`
- `Browser`: `apps/web/src/workspace/idb.ts#L56` — trecho esperado: `createIdbAdapter`
- `Browser`: `packages/workspace/src/saver.ts` — trecho esperado: `onSettled`
- `Browser`: `packages/workspace/src/saver.test.ts` — trecho esperado: `reports completed writes`
- `Domain`: `packages/core/src/model.ts#L127` — trecho esperado: `export interface DiagramModel`
- `Domain`: `packages/layout/src/nestedComposition.ts` — trecho esperado: `const nested = new Map`
- `Domain`: `packages/layout/src/nestedComposition.ts` — trecho esperado: `Lay out each boundary`
- `Extension`: `apps/vscode/src/extension.ts#L22` — trecho esperado: `export function activate`
- `GitHub`: `apps/remote/src/githubWorkspace.ts#L101` — trecho esperado: `export async function openGithubWorkspace`
- `GitHub`: `apps/remote/src/githubWorkspace.ts` — trecho esperado: `export async function githubReview`
- `GitHub`: `apps/server/src/git.ts` — trecho esperado: `export async function updateGitWorktree`
- `Local`: `apps/server/src/app.ts#L167` — trecho esperado: `export function createApp`
- `Local`: `apps/server/src/projectInit.ts` — trecho esperado: `export async function initLocalProject`
- `Local`: `apps/server/src/repoDiscovery.ts` — trecho esperado: `export async function buildDefaultArchitecture`
- `Local`: `apps/server/src/agentRunner.ts` — trecho esperado: `export async function runLocalAgentMap`
- `Remote`: `apps/remote/src/app.ts#L23` — trecho esperado: `export function createRemoteApp`
- `Remote`: `apps/remote/src/config.ts#L40` — trecho esperado: `JOINLET_DEPLOYMENT_MODE`
- `Remote`: `apps/remote/src/passwordAuth.ts` — trecho esperado: `export function createPasswordAuth`
- `Remote`: `apps/remote/src/passwordSmoke.ts` — trecho esperado: `Joinlet password smoke passed:`
- `Remote`: `apps/remote/src/accountDirectory.ts` — trecho esperado: `export function accountDirectory`
- `Remote`: `apps/remote/src/profileSmoke.ts` — trecho esperado: `Joinlet profile smoke passed:`
- `Remote`: `apps/remote/src/repositoryRoutes.ts` — trecho esperado: `export function repositoryRoutes`
- `Remote`: `apps/remote/src/auth.ts` — trecho esperado: `selectWebRepo(token:`
- `SQLite`: `apps/remote/src/hostedStore.ts#L51` — trecho esperado: `export function createHostedStore`
- `SQLite`: `apps/remote/src/accounts.ts` — trecho esperado: `export function createAccounts`
- `SQLite`: `apps/remote/src/recovery.ts` — trecho esperado: `export function invalidateRestoredAccess`
- `SQLite`: `apps/remote/src/profile.ts` — trecho esperado: `export function validateProfile`
- `Web`: `apps/web/src/workspace/workspace.ts#L29` — trecho esperado: `export interface Workspace`
- `Web`: `apps/web/src/settings/publicAccess.ts#L2` — trecho esperado: `export function isBrowserPreview`
- `Web`: `apps/web/src/analytics/client.ts` — trecho esperado: `export function trackAnalytics`
- `Web`: `apps/web/src/landing/Nav.tsx` — trecho esperado: `export function SiteNav`
- `Web`: `apps/web/docs/site.mjs` — trecho esperado: `export function renderPage`
- `Web`: `apps/web/src/brand/project.json` — trecho esperado: `https://github.com/MarcoPeixot/joinlet`
- `Web`: `apps/web/src/ui/uiStore.ts` — trecho esperado: `function initialThemePref`
- `Web`: `apps/web/src/settings/store.ts` — trecho esperado: `export async function refreshSettings`
- `Web`: `apps/web/src/settings/AiSetupGuide.tsx` — trecho esperado: `export function AiSetupGuide`
- `Web`: `apps/web/src/landing/landing.css` — trecho esperado: `.site-header[aria-modal=`
- `Web`: `apps/web/src/docs/markdown.ts` — trecho esperado: `export function renderMarkdown`
- `Web`: `apps/web/package.json` — trecho esperado: `"dompurify": "^3.4.17"`
- `Web`: `apps/web/src/analytics/docs.ts` — trecho esperado: `void startAnalytics()`
- `Web`: `apps/web/e2e/analytics.spec.ts` — trecho esperado: `content_saved`
- `Web`: `apps/web/src/analytics/runtime.ts` — trecho esperado: `export function trackAnalytics`
- `Web`: `apps/web/src/analytics/ConsentView.tsx` — trecho esperado: `export function AnalyticsConsent`
- `Web`: `apps/web/src/auth/AuthForm.tsx` — trecho esperado: `export function AuthForm`
- `Web`: `apps/web/src/auth/BrowserDraftBackup.tsx` — trecho esperado: `export function BrowserDraftBackup`
- `Web`: `apps/web/e2e/password.spec.ts` — trecho esperado: `exports the existing preview draft`
- `Web`: `apps/web/src/auth/AccountProfile.tsx` — trecho esperado: `export function AccountProfile`
- `Web`: `apps/web/src/workspace/ProjectsView.tsx` — trecho esperado: `Um workspace por enquanto`
- `Web`: `apps/web/e2e/publicPreview.spec.ts` — trecho esperado: `name: 'One workspace for now'`
- `Web`: `apps/web/src/panels/DiagramStyleMenu.tsx` — trecho esperado: `void compose(direction)`
- `Web`: `apps/web/src/ai/draft.ts` — trecho esperado: `const directionChanged`
- `Web`: `apps/web/src/actions/layout.test.ts` — trecho esperado: `composes nested Git groups`
- `Web`: `apps/web/src/workspace/collaborativeSource.ts` — trecho esperado: `export function isCollaborativeSource`
- `Web`: `apps/web/src/chat/edit.test.ts` — trecho esperado: `keeps an in-flight Cloud chat edit valid`
- `Web`: `apps/web/e2e/hosted.spec.ts` — trecho esperado: `Cloud collaboration keeps an icon response valid`
- `Web`: `apps/web/src/panels/RemoteGithubControls.tsx` — trecho esperado: `export function RemoteGithubControls`
- `Web`: `apps/web/src/panels/LocalGitBranches.tsx` — trecho esperado: `export function LocalGitBranches`
- `Workspace`: `packages/workspace/src/workspace.ts#L32` — trecho esperado: `export interface WorkspaceData`
- `Workspace`: `packages/workspace/src/beta.ts#L24` — trecho esperado: `SELF_HOSTED_PLAN`

### Conexões

| De | Para | Tipo | Rótulo |
| --- | --- | --- | --- |
| `Web` | `Local` | `>` seta | API local opcional |
| `Web` | `Remote` | `>` seta | HTTP e WebSocket |
| `Web` | `Browser` | `>` seta | persistência local |
| `Local` | `Domain` | `>` seta | operações e formatos |
| `Web` | `Workspace` | `>` seta | arquivos e estado |
| `Remote` | `Workspace` | `>` seta | admissão e persistência |
| `Agents` | `Workspace` | `>` seta | .arch e contexto |
| `Extension` | `Domain` | `>` seta | schema e diagnósticos |
| `Workspace` | `Domain` | `>` seta | modelo compartilhado |
| `Remote` | `SQLite` | `>` seta | arquivos, sessões e salas |
| `Remote` | `GitHub` | `>` seta | OAuth e branch/PR |
| `Local` | `AI` | `>` seta | credenciais do operador |
| `Remote` | `AI` | `>` seta | credenciais pessoais |
| `Local` | `Workspace` | `>` seta | pasta local |

## Distribuição do código Joinlet

`.arch/diagrams/distribuicao-do-codigo-joinlet.strukt.json` · 5 componentes, 4 conexões

```json
{
  "$schema": "./strukt.schema.json",
  "version": 1,
  "style": {
    "direction": "down",
    "styleMode": "plain"
  },
  "nodes": [
    {
      "id": "Product",
      "label": "Código do produto",
      "presentation": "card",
      "layoutRole": "entry",
      "icon": "code",
      "description": "Produto completo AGPL-3.0-only: editor, servidores, CLI, MCP, extensão, testes e implantação genérica, sem edição proprietária reservada."
    },
    {
      "id": "Operations",
      "label": "Operação privada",
      "presentation": "card",
      "layoutRole": "entry",
      "icon": "lock",
      "description": "Runbooks, decisões comerciais e materiais internos. Não contém credenciais reais nem dados de clientes."
    },
    {
      "id": "Deployment",
      "label": "Runtime do operador",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "server",
      "description": "Executa a release revisada com domínios e credenciais próprios. O diagrama não comprova uma instalação publicada."
    },
    {
      "id": "Configuration",
      "label": "Configuração e dados privados",
      "presentation": "card",
      "layoutRole": "shared",
      "icon": "database",
      "description": "Variáveis de ambiente, SQLite, backups e logs; ficam fora dos dois repositórios."
    },
    {
      "id": "Checks",
      "label": "Limites de publicação",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "shield",
      "description": "Git index sem arquivos privados; scan do histórico e checkout, testes e evidências."
    }
  ],
  "connections": [
    {
      "from": "Product",
      "to": "Deployment",
      "label": "build da release"
    },
    {
      "from": "Operations",
      "to": "Deployment",
      "label": "procedimentos e SHA"
    },
    {
      "from": "Configuration",
      "to": "Deployment",
      "label": "somente runtime"
    },
    {
      "from": "Checks",
      "to": "Product",
      "label": "revisão antes da publicação"
    }
  ]
}
```

### Componentes

| Componente | Tipo | Tecnologia | Descrição | Grupo |
| --- | --- | --- | --- | --- |
| Código do produto (`Product`) | nó | — | Produto completo AGPL-3.0-only: editor, servidores, CLI, MCP, extensão, testes e implantação genérica, sem edição proprietária reservada. | — |
| Operação privada (`Operations`) | nó | — | Runbooks, decisões comerciais e materiais internos. Não contém credenciais reais nem dados de clientes. | — |
| Runtime do operador (`Deployment`) | nó | — | Executa a release revisada com domínios e credenciais próprios. O diagrama não comprova uma instalação publicada. | — |
| Configuração e dados privados (`Configuration`) | nó | — | Variáveis de ambiente, SQLite, backups e logs; ficam fora dos dois repositórios. | — |
| Limites de publicação (`Checks`) | nó | — | Git index sem arquivos privados; scan do histórico e checkout, testes e evidências. | — |

### Evidências no código

- `Checks`: `scripts/check-publication.py#L2` — trecho esperado: `Reject runtime/private files`
- `Checks`: `scripts/check-secrets.py#L2` — trecho esperado: `without trusting repository-provided suppressions`
- `Checks`: `scripts/test_secret_scanner.py#L1` — trecho esperado: `Integration regression`
- `Deployment`: `deploy/compose.yml#L1` — trecho esperado: `name: joinlet`
- `Product`: `package.json#L2` — trecho esperado: `joinlet`

### Conexões

| De | Para | Tipo | Rótulo |
| --- | --- | --- | --- |
| `Product` | `Deployment` | `>` seta | build da release |
| `Operations` | `Deployment` | `>` seta | procedimentos e SHA |
| `Configuration` | `Deployment` | `>` seta | somente runtime |
| `Checks` | `Product` | `>` seta | revisão antes da publicação |

## Fluxo de release proposto

`.arch/diagrams/fluxo-de-release-proposto.strukt.json` · 9 componentes, 9 conexões

```json
{
  "$schema": "./strukt.schema.json",
  "version": 1,
  "style": {
    "direction": "down",
    "styleMode": "plain"
  },
  "nodes": [
    {
      "id": "Contribution",
      "label": "Contribuição",
      "presentation": "card",
      "layoutRole": "entry",
      "icon": "users",
      "description": "Pessoa propõe uma mudança no repositório do produto."
    },
    {
      "id": "PR",
      "label": "Pull request",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "git-pull-request",
      "description": "Mudança revisável; contribuidores não recebem credenciais de produção."
    },
    {
      "id": "CI",
      "label": "CI e segurança",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "shield",
      "description": "Implementado: tipos, build, testes, arquitetura, navegador, container e fronteiras de publicação."
    },
    {
      "id": "Main",
      "label": "Commit revisado em main",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "git-branch",
      "description": "Escolher revisão completa cujos checks obrigatórios passaram; proteção depende das regras habilitadas."
    },
    {
      "id": "Image",
      "label": "Imagem de release",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "package",
      "description": "Proposto: build uma vez a partir de git archive, atestar procedência e registrar digest imutável."
    },
    {
      "id": "Staging",
      "label": "Homologação",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "flask-conical",
      "description": "Proposto: testar o mesmo digest com credenciais e dados separados."
    },
    {
      "id": "Approval",
      "label": "Aprovação do operador",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "check",
      "description": "Proposto: decisão explícita de promover o artefato validado."
    },
    {
      "id": "Official",
      "label": "Joinlet oficial",
      "presentation": "card",
      "layoutRole": "shared",
      "icon": "server",
      "description": "Proposto: executar a release aprovada com volume e segredos privados. Este diagrama não comprova um deploy."
    },
    {
      "id": "Operations",
      "label": "Registro privado de release",
      "presentation": "card",
      "layoutRole": "entry",
      "icon": "lock",
      "description": "Proposto: SHA, digest, evidências de validação e caminho de rollback, sem duplicar código."
    }
  ],
  "connections": [
    {
      "from": "Contribution",
      "to": "PR"
    },
    {
      "from": "PR",
      "to": "CI"
    },
    {
      "from": "CI",
      "to": "Main"
    },
    {
      "from": "Main",
      "to": "Image"
    },
    {
      "from": "Image",
      "to": "Staging"
    },
    {
      "from": "Staging",
      "to": "Approval"
    },
    {
      "from": "Approval",
      "to": "Official"
    },
    {
      "from": "Operations",
      "to": "Approval"
    },
    {
      "from": "Operations",
      "to": "Official"
    }
  ]
}
```

### Componentes

| Componente | Tipo | Tecnologia | Descrição | Grupo |
| --- | --- | --- | --- | --- |
| Contribuição (`Contribution`) | nó | — | Pessoa propõe uma mudança no repositório do produto. | — |
| Pull request (`PR`) | nó | — | Mudança revisável; contribuidores não recebem credenciais de produção. | — |
| CI e segurança (`CI`) | nó | — | Implementado: tipos, build, testes, arquitetura, navegador, container e fronteiras de publicação. | — |
| Commit revisado em main (`Main`) | nó | — | Escolher revisão completa cujos checks obrigatórios passaram; proteção depende das regras habilitadas. | — |
| Imagem de release (`Image`) | nó | — | Proposto: build uma vez a partir de git archive, atestar procedência e registrar digest imutável. | — |
| Homologação (`Staging`) | nó | — | Proposto: testar o mesmo digest com credenciais e dados separados. | — |
| Aprovação do operador (`Approval`) | nó | — | Proposto: decisão explícita de promover o artefato validado. | — |
| Joinlet oficial (`Official`) | nó | — | Proposto: executar a release aprovada com volume e segredos privados. Este diagrama não comprova um deploy. | — |
| Registro privado de release (`Operations`) | nó | — | Proposto: SHA, digest, evidências de validação e caminho de rollback, sem duplicar código. | — |

### Conexões

| De | Para | Tipo | Rótulo |
| --- | --- | --- | --- |
| `Contribution` | `PR` | `>` seta | — |
| `PR` | `CI` | `>` seta | — |
| `CI` | `Main` | `>` seta | — |
| `Main` | `Image` | `>` seta | — |
| `Image` | `Staging` | `>` seta | — |
| `Staging` | `Approval` | `>` seta | — |
| `Approval` | `Official` | `>` seta | — |
| `Operations` | `Approval` | `>` seta | — |
| `Operations` | `Official` | `>` seta | — |

## Documentos

- Funcionamento do Joinlet — `.arch/docs/funcionamento-do-joinlet.md`
- Código aberto e limites de publicação — `.arch/docs/codigo-aberto-e-limites-de-publicacao.md`
- Distribuição e operação — `.arch/docs/distribuicao-e-operacao.md`
- Release do Joinlet — `.arch/docs/release-do-joinlet.md`
- Site público e documentação — `.arch/docs/site-publico-e-documentacao.md`
- Analytics opcional do Joinlet — `.arch/docs/analytics-opcional-do-joinlet.md`
