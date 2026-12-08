# Abas e grupos de edição

O Joinlet abre diagramas, documentos Markdown, sketches e Overview em abas. O cabeçalho usa o padrão visual de grupos do VS Code: superfície neutra, aba ativa conectada ao conteúdo, bordas discretas e controles à direita. A marca e o conteúdo continuam sendo Joinlet.

## Pré-visualização e seleção

Um clique na sidebar abre uma aba de pré-visualização (em itálico), reaproveitada pelo clique seguinte. Editar o item, dar duplo clique (na sidebar ou na aba), mover ou dividir mantém a aba. A sidebar seleciona vários itens com ⌘/Ctrl+clique, Shift+clique ou Shift+setas para mover, abrir ou excluir juntos; F2 renomeia. As cores vêm só dos tokens do Joinlet. No desktop a barra de ações fica à direita da faixa de abas (no celular flutua acima); com a sidebar fechada, o botão dela fica numa faixa estreita; sem abas, uma tela vazia lista os próximos passos.

## Modelo e navegação

`apps/web/src/editor/layout.ts` contém operações puras sobre uma árvore de grupos e divisões. Cada grupo tem suas abas e uma chave ativa. Divisões têm direção e proporção. Há um limite técnico de oito grupos; restaurar preferências valida profundidade, tamanho, chaves e itens ainda existentes.

`session.ts` coordena o modelo com a navegação já existente. As operações são serializadas, aguardam os guardas de salvamento/JSON/IA e só tornam o destino ativo depois da troca bem-sucedida. Operações enfileiradas pertencem ao adaptador em que foram iniciadas e são descartadas se o workspace mudar.

As preferências ficam em localStorage, com a identidade já usada pela navegação. Não são escritas no repositório, em `.arch`, nos convites ou no estado compartilhado. Os dados dos itens continuam sendo salvos pelos adaptadores existentes.

## Conteúdo e foco

`EditorWorkbench.tsx` desenha a árvore, abas acessíveis por teclado, menus, arraste e divisores. Grupos vazios são removidos quando seus itens são fechados ou movidos. É possível fechar outras abas, fechar à direita, fixar, reabrir e unir grupos.

O grupo focado determina o alvo de ferramentas, comentários, chat e colaboração. `DiagramEditor.tsx` mantém a câmera de cada aba e usa o store global somente quando focado; os demais diagramas são desenhados em stores de canvas próprios. Somente o grupo ativo registra os atalhos de edição globais. As medições de ferramentas e presenças procuram o canvas ativo.

Documentos usam o DocView existente, incluindo o contador de montagens colaborativas por slug. Abas de documentos e sketches já abertas permanecem montadas para manter histórico e posição; as câmeras dos diagramas são mantidas em cache por aba e grupo. Sketches ficam em modo de visualização quando seu grupo não está ativo. O histórico de diagramas é recuperado durante a sessão apenas quando o modelo e as posições canônicas ainda são os mesmos; mudanças externas invalidam históricos desatualizados. Recarregar o navegador restaura a organização, não a pilha de desfazer.

## Validação e limites

Testes puros cobrem abertura, deduplicação, splits aninhados, movimentos, fechamento, restauração e limites. Testes de navegador cobrem documentos persistidos, restauração, movimentação, acessibilidade e edição de diagramas diferentes lado a lado. A comparação visual usa capturas do build local.

A sincronização da arquitetura e as evidências são parciais: importação estática e âncoras não provam equivalência semântica de toda a aplicação. A implementação não altera permissões dos workspaces nem a configuração do GitHub e não implica publicação automática em produção.
