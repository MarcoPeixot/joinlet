# Sincronização de repositórios

> Parte da arquitetura de “Joinlet” (visão completa em [ARCHITECTURE.md](../ARCHITECTURE.md)). Gerado pelo Joinlet: não edite à mão.

`.arch/diagrams/sincronizacao-de-repositorios.strukt.json` · 14 componentes, 17 conexões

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
      "id": "Editor",
      "label": "Editor web",
      "presentation": "card",
      "layoutRole": "entry",
      "icon": "browser",
      "description": "Conexão, progresso, conflitos e sincronização contínua. Overview com filtros e aviso de aprofundamento: IA do Joinlet recebe fontes reais delimitadas por revisão/política; agente local recebe tarefa e MCP. Documentos de fonte preservam autoria. Na reconexão, a abertura automática espera estado concluído (ready/review/paused) com revisão persistida. Resposta 409 de inicialização pendente mantém a intenção de abertura para a próxima consulta concluída, sem aberturas simultâneas. Conexão GitHub fica desabilitada quando o operador não a configurou. OAuth só começa para autorização ausente/expirada; erros genéricos não reiniciam login. Lista vazia explica instalação da App e escrita nos repositórios.",
      "link": "doc:conexao-e-sincronizacao-de-repositorios"
    },
    {
      "id": "CLI",
      "label": "CLI e MCP",
      "presentation": "card",
      "layoutRole": "entry",
      "icon": "terminal",
      "description": "init/connect/watch/sync/context/verify e MCP. Aprofundamento por inventário/leitura paginados, plano de análise, organização de pastas e vínculos no Overview, com revisão explícita e escrita coordenada.",
      "link": "doc:conexao-e-sincronizacao-de-repositorios"
    },
    {
      "id": "Connector",
      "label": "Conector pareado",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "plug",
      "description": "Pasta confinada, Git, observação e conexão autenticada de saída com o Cloud. Encaminha snapshots de contexto, revisão/política e páginas de fontes ao editor e MCP sem endpoints privilegiados públicos em localhost.",
      "link": "doc:conexao-e-sincronizacao-de-repositorios"
    },
    {
      "id": "Local",
      "label": "Serviço local",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "server",
      "description": "Conexões limitadas à pasta, diagnóstico Git, tarefas, eventos e acompanhamento incremental. Mantém blocos de referência ao contexto em AGENTS.md e CLAUDE.md, preservando conteúdo manual e sinalizando conflitos.",
      "link": "doc:conexao-e-sincronizacao-de-repositorios"
    },
    {
      "id": "Hub",
      "label": "API hospedada",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "server",
      "description": "Autorização GitHub na conta existente, pairing, revisão e outbox para a pasta. Conexões isoladas por workspace selecionado e retorno OAuth ao projeto de origem. API expõe configuração GitHub e link fixo de instalação. Ausência de Client ID/Secret retorna github_not_configured (503); falta de autorização ou autorização expirada/revogada retorna código específico (409), sem expor segredos.",
      "link": "doc:conexao-e-sincronizacao-de-repositorios"
    },
    {
      "id": "Worker",
      "label": "Worker GitHub",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "workflow",
      "description": "Tarefas com lease; snapshots SHA, revisão antes de publicação e um PR atualizado. Inclui as instruções de agentes no mesmo commit da arquitetura e do contexto.",
      "link": "doc:conexao-e-sincronizacao-de-repositorios"
    },
    {
      "id": "Engine",
      "label": "Análise e mesclagem",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "layers",
      "description": "Extração sintática, propriedade de arquivos, classificação de dependências e mesclagem de três versões. Descrições de IA exigem referências do próprio módulo; inferências cruzadas viram propostas. Diagnósticos sem chamadas de IA preservam metadados e ignoram providers quando ai=false.",
      "link": "doc:conexao-e-sincronizacao-de-repositorios"
    },
    {
      "id": "Importers",
      "label": "Importadores",
      "presentation": "card",
      "layoutRole": "peer",
      "icon": "git-merge",
      "description": "Detecta fontes reconhecidas e mantém mapeamentos e bases. Identificadores OpenAPI descobertos são normalizados e limitados; caminhos que exigiam truncamento/normalização recebem hash estável. Mapeamentos existentes mantêm seu slug exato. Uma base de sincronização reconhecida recupera o destino quando sources.json falta; sem vínculo comprovado, um diagrama existente é preservado e o novo destino é separado para revisão.",
      "link": "doc:conexao-e-sincronizacao-de-repositorios"
    },
    {
      "id": "AI",
      "label": "IA BYOK",
      "presentation": "card",
      "layoutRole": "shared",
      "icon": "sparkles",
      "description": "Interpretação BYOK de responsabilidades com referências verificadas. A mesma chamada pode escolher a tecnologia principal entre sinais comprovados no próprio módulo. O motor valida o catálogo e as evidências; inferências de componentes e relações vão para revisão.",
      "link": "doc:conexao-e-sincronizacao-de-repositorios"
    },
    {
      "id": "Architecture",
      "label": ".arch",
      "presentation": "card",
      "layoutRole": "shared",
      "icon": "file-json",
      "description": "Modelo, layout, docs, evidências, fontes, base gerenciada e contexto. Gravações com versões esperadas.",
      "link": "doc:conexao-e-sincronizacao-de-repositorios"
    },
    {
      "id": "Runtime",
      "label": "Estado de execução",
      "presentation": "card",
      "layoutRole": "shared",
      "icon": "database",
      "description": "SQLite, tarefas, outbox e leases. API, worker e colaboração aguardam locks por até 5 segundos antes das migrações/WAL. Segredos e journals ficam fora do Git.",
      "link": "doc:conexao-e-sincronizacao-de-repositorios"
    },
    {
      "id": "GitHub",
      "label": "GitHub",
      "presentation": "card",
      "layoutRole": "shared",
      "icon": "github",
      "description": "Árvores/blobs imutáveis, branch de trabalho e PR; sem execução de código do projeto.",
      "link": "doc:conexao-e-sincronizacao-de-repositorios"
    },
    {
      "id": "Knowledge",
      "label": "Documentação e Overview",
      "presentation": "card",
      "icon": "file-text",
      "tech": "Markdown · pastas · vínculos",
      "description": "Projeções de Markdown com origem, hashes e conflitos; pastas por caminho, vínculos explícitos e visão principal. O Overview traduz board.json em modelo/layout para DiagramCanvas com CanvasScope e store próprios. Cards viram nós e seções viram grupos; filtros preservam itens ocultos. IDs persistentes e curvas das conexões sobrevivem à renumeração de arestas, exclusão e undo/redo por chaves estáveis no histórico e metadados lembrados. Arrastes e redimensionamentos são gravados ao fim do gesto. Cards novos têm corredores de 120 px; Espaçar amplia intervalos sem reordenar cards, mantém conteúdo/conexões e expande seções, usando o mesmo núcleo via MCP. O roteador compartilhado calcula rotas automáticas; curvas manuais usam connectionPath. Preserva autoria, exclusões e posições até ação explícita.",
      "link": "doc:conexao-e-sincronizacao-de-repositorios"
    },
    {
      "id": "Syntax",
      "label": "Parsers sintáticos",
      "presentation": "card",
      "icon": "code",
      "tech": "Tree-sitter · WASM",
      "description": "Gramáticas locais verificadas para 18 linguagens e formatos. Scripts/frontmatter preservam linhas. Não executa fontes; tipos/desenvolvimento e limitações ficam separados do mapa principal. Assets acompanham conectores e imagem.",
      "link": "doc:confiabilidade-analise-sintatica-e-onboarding"
    }
  ],
  "connections": [
    {
      "from": "Editor",
      "to": "Local",
      "label": "pasta local"
    },
    {
      "from": "Editor",
      "to": "Hub",
      "label": "conta e repositório"
    },
    {
      "from": "CLI",
      "to": "Engine",
      "label": "comandos"
    },
    {
      "from": "Connector",
      "to": "Hub",
      "label": "saída HTTPS autenticada"
    },
    {
      "from": "Connector",
      "to": "Local",
      "label": "pasta autorizada"
    },
    {
      "from": "Local",
      "to": "Engine",
      "label": "eventos incrementais"
    },
    {
      "from": "Hub",
      "to": "Runtime",
      "label": "fila e alterações pendentes"
    },
    {
      "from": "Worker",
      "to": "Runtime",
      "label": "deduplicação e lease"
    },
    {
      "from": "Worker",
      "to": "Engine",
      "label": "análise fixada por SHA"
    },
    {
      "from": "Worker",
      "to": "GitHub",
      "label": "commit por lote e PR"
    },
    {
      "from": "Engine",
      "to": "Importers",
      "label": "fontes reconhecidas"
    },
    {
      "from": "Engine",
      "to": "AI",
      "label": "interpretação e propostas"
    },
    {
      "from": "Engine",
      "to": "Architecture",
      "label": "mesclagem e evidências"
    },
    {
      "from": "CLI",
      "to": "Architecture",
      "label": "MCP e revisão CAS"
    },
    {
      "from": "Engine",
      "to": "Knowledge",
      "label": "Markdown e metadados"
    },
    {
      "from": "Knowledge",
      "to": "Architecture",
      "label": "documentos, pastas e vínculos"
    },
    {
      "from": "Engine",
      "to": "Syntax",
      "label": "declarações e referências"
    }
  ]
}
```

## Componentes

| Componente | Tipo | Tecnologia | Descrição | Grupo |
| --- | --- | --- | --- | --- |
| Editor web (`Editor`) | nó | — | Conexão, progresso, conflitos e sincronização contínua. Overview com filtros e aviso de aprofundamento: IA do Joinlet recebe fontes reais delimitadas por revisão/política; agente local recebe tarefa e MCP. Documentos de fonte preservam autoria. Na reconexão, a abertura automática espera estado concluído (ready/review/paused) com revisão persistida. Resposta 409 de inicialização pendente mantém a intenção de abertura para a próxima consulta concluída, sem aberturas simultâneas. Conexão GitHub fica desabilitada quando o operador não a configurou. OAuth só começa para autorização ausente/expirada; erros genéricos não reiniciam login. Lista vazia explica instalação da App e escrita nos repositórios. | — |
| CLI e MCP (`CLI`) | nó | — | init/connect/watch/sync/context/verify e MCP. Aprofundamento por inventário/leitura paginados, plano de análise, organização de pastas e vínculos no Overview, com revisão explícita e escrita coordenada. | — |
| Conector pareado (`Connector`) | nó | — | Pasta confinada, Git, observação e conexão autenticada de saída com o Cloud. Encaminha snapshots de contexto, revisão/política e páginas de fontes ao editor e MCP sem endpoints privilegiados públicos em localhost. | — |
| Serviço local (`Local`) | nó | — | Conexões limitadas à pasta, diagnóstico Git, tarefas, eventos e acompanhamento incremental. Mantém blocos de referência ao contexto em AGENTS.md e CLAUDE.md, preservando conteúdo manual e sinalizando conflitos. | — |
| API hospedada (`Hub`) | nó | — | Autorização GitHub na conta existente, pairing, revisão e outbox para a pasta. Conexões isoladas por workspace selecionado e retorno OAuth ao projeto de origem. API expõe configuração GitHub e link fixo de instalação. Ausência de Client ID/Secret retorna github\_not\_configured (503); falta de autorização ou autorização expirada/revogada retorna código específico (409), sem expor segredos. | — |
| Worker GitHub (`Worker`) | nó | — | Tarefas com lease; snapshots SHA, revisão antes de publicação e um PR atualizado. Inclui as instruções de agentes no mesmo commit da arquitetura e do contexto. | — |
| Análise e mesclagem (`Engine`) | nó | — | Extração sintática, propriedade de arquivos, classificação de dependências e mesclagem de três versões. Descrições de IA exigem referências do próprio módulo; inferências cruzadas viram propostas. Diagnósticos sem chamadas de IA preservam metadados e ignoram providers quando ai=false. | — |
| Importadores (`Importers`) | nó | — | Detecta fontes reconhecidas e mantém mapeamentos e bases. Identificadores OpenAPI descobertos são normalizados e limitados; caminhos que exigiam truncamento/normalização recebem hash estável. Mapeamentos existentes mantêm seu slug exato. Uma base de sincronização reconhecida recupera o destino quando sources.json falta; sem vínculo comprovado, um diagrama existente é preservado e o novo destino é separado para revisão. | — |
| IA BYOK (`AI`) | nó | — | Interpretação BYOK de responsabilidades com referências verificadas. A mesma chamada pode escolher a tecnologia principal entre sinais comprovados no próprio módulo. O motor valida o catálogo e as evidências; inferências de componentes e relações vão para revisão. | — |
| .arch (`Architecture`) | nó | — | Modelo, layout, docs, evidências, fontes, base gerenciada e contexto. Gravações com versões esperadas. | — |
| Estado de execução (`Runtime`) | nó | — | SQLite, tarefas, outbox e leases. API, worker e colaboração aguardam locks por até 5 segundos antes das migrações/WAL. Segredos e journals ficam fora do Git. | — |
| `GitHub` | nó | — | Árvores/blobs imutáveis, branch de trabalho e PR; sem execução de código do projeto. | — |
| Documentação e Overview (`Knowledge`) | nó | Markdown · pastas · vínculos | Projeções de Markdown com origem, hashes e conflitos; pastas por caminho, vínculos explícitos e visão principal. O Overview traduz board.json em modelo/layout para DiagramCanvas com CanvasScope e store próprios. Cards viram nós e seções viram grupos; filtros preservam itens ocultos. IDs persistentes e curvas das conexões sobrevivem à renumeração de arestas, exclusão e undo/redo por chaves estáveis no histórico e metadados lembrados. Arrastes e redimensionamentos são gravados ao fim do gesto. Cards novos têm corredores de 120 px; Espaçar amplia intervalos sem reordenar cards, mantém conteúdo/conexões e expande seções, usando o mesmo núcleo via MCP. O roteador compartilhado calcula rotas automáticas; curvas manuais usam connectionPath. Preserva autoria, exclusões e posições até ação explícita. | — |
| Parsers sintáticos (`Syntax`) | nó | Tree-sitter · WASM | Gramáticas locais verificadas para 18 linguagens e formatos. Scripts/frontmatter preservam linhas. Não executa fontes; tipos/desenvolvimento e limitações ficam separados do mapa principal. Assets acompanham conectores e imagem. | — |

## Conexões

| De | Para | Tipo | Rótulo |
| --- | --- | --- | --- |
| `Editor` | `Local` | `>` seta | pasta local |
| `Editor` | `Hub` | `>` seta | conta e repositório |
| `CLI` | `Engine` | `>` seta | comandos |
| `Connector` | `Hub` | `>` seta | saída HTTPS autenticada |
| `Connector` | `Local` | `>` seta | pasta autorizada |
| `Local` | `Engine` | `>` seta | eventos incrementais |
| `Hub` | `Runtime` | `>` seta | fila e alterações pendentes |
| `Worker` | `Runtime` | `>` seta | deduplicação e lease |
| `Worker` | `Engine` | `>` seta | análise fixada por SHA |
| `Worker` | `GitHub` | `>` seta | commit por lote e PR |
| `Engine` | `Importers` | `>` seta | fontes reconhecidas |
| `Engine` | `AI` | `>` seta | interpretação e propostas |
| `Engine` | `Architecture` | `>` seta | mesclagem e evidências |
| `CLI` | `Architecture` | `>` seta | MCP e revisão CAS |
| `Engine` | `Knowledge` | `>` seta | Markdown e metadados |
| `Knowledge` | `Architecture` | `>` seta | documentos, pastas e vínculos |
| `Engine` | `Syntax` | `>` seta | declarações e referências |

## Documentos ligados

### Conexão e sincronização de repositórios

`.arch/docs/conexao-e-sincronizacao-de-repositorios.md` · ligado a: `Editor`, `CLI`, `Connector`, `Local`, `Hub`, `Worker`, `Engine`, `Importers`, `AI`, `Architecture`, `Runtime`, `GitHub`, `Knowledge`

> # Conexão e sincronização de repositórios
>
> Implementação disponível no código. A ativação do serviço oficial e a homologação com GitHub real dependem do operador; os testes locais não comprovam publicação em produção.
>
> ## Conectar uma pasta
>
> […]

### Confiabilidade, análise sintática e onboarding

`.arch/docs/confiabilidade-analise-sintatica-e-onboarding.md` · ligado a: `Syntax`

> # Confiabilidade, análise sintática e onboarding
>
> O Joinlet extrai declarações sintáticas com Tree-sitter WebAssembly nos processos locais, CLI/MCP e worker hospedado. Os assets são locais, verificados por SHA-256 e acompanham conectores e imagem; não são carregados no frontend nem baixados durante a análise. O manifesto registra versão, integridade dos pacotes e avisos das gramáticas. Fontes analisadas nunca são executadas.
>
> ## Cobertura
>
> […]
