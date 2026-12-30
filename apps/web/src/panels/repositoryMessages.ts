import { registerTranslations,uiText, systemMessage } from '../i18n';

registerTranslations({
  "Sincronizar": "Sync",
  "O Joinlet não conseguiu publicar no GitHub. Ele tenta de novo sozinho; se continuar, desconecte e conecte o repositório.": "Joinlet could not publish to GitHub. It retries by itself; if this persists, disconnect and reconnect the repository.",
  "A arquitetura precisa de reparo antes de publicar: {0}": "The architecture needs repair before publishing: {0}",
  "O Joinlet não está publicando no GitHub": "Joinlet is not publishing to GitHub",
  "Suas alterações continuam salvas na nuvem.": "Your changes are still saved in the cloud.",
  "O Joinlet tenta de novo sozinho.": "Joinlet tries again by itself.",
  "O GitHub não aceita mais a autorização do Joinlet. Autorize o GitHub de novo.": "GitHub no longer accepts Joinlet’s authorization. Authorize GitHub again.",
  "O Joinlet perdeu a permissão de escrita neste repositório. Devolva o acesso no GitHub ou peça a quem administra o repositório.": "Joinlet lost write access to this repository. Restore access on GitHub or ask whoever manages the repository.",
  "O repositório está arquivado no GitHub. Desarquive-o nas configurações do repositório.": "The repository is archived on GitHub. Unarchive it in the repository settings.",
  "O repositório está desativado no GitHub. Fale com quem administra o repositório ou com o suporte do GitHub.": "The repository is disabled on GitHub. Contact whoever manages it or GitHub support.",
  "O GitHub não encontra o repositório: ele foi removido, renomeado ou o acesso do Joinlet foi retirado. Restaure o repositório ou o acesso, ou desconecte e conecte outro.": "GitHub cannot find the repository: it was removed, renamed or Joinlet’s access was withdrawn. Restore the repository or the access, or disconnect and connect another one.",
  "A branch conectada não existe mais no GitHub. Recrie a branch, ou desconecte e conecte outra.": "The connected branch no longer exists on GitHub. Recreate it, or disconnect and connect another one.",
  "Uma regra de proteção de branch recusou o envio. Nas configurações do repositório no GitHub, libere as branches strukt/* nas regras e na proteção de branch, depois use Sincronizar no painel do GitHub.": "A branch protection rule refused the push. In the repository settings on GitHub, allow the strukt/* branches in rulesets and branch protection, then use Sync in the GitHub panel.",
  "O GitHub não está respondendo. Você não precisa fazer nada.": "GitHub is not responding. There is nothing you need to do.",
  "Conflito entre a branch do projeto e a do Joinlet. Resolva no pull request (Resolve conflicts) ou feche o pull request.": "The project branch and the Joinlet branch conflict. Resolve it in the pull request (Resolve conflicts) or close the pull request.",
  "O GitHub e o editor mudaram o mesmo arquivo: {0}. Feche o pull request para publicar a versão do editor, ou desfaça a mudança no GitHub.": "GitHub and the editor changed the same file: {0}. Close the pull request to publish the editor’s version, or undo the change on GitHub.",
  "O GitHub recusou a publicação. O Joinlet tenta de novo; se continuar, desconecte e conecte o repositório.": "GitHub refused the publication. Joinlet will retry; if it persists, disconnect and reconnect the repository.",
  "O Joinlet não conseguiu concluir o pedido sobre o repositório. Confira a conexão e as permissões.": "Joinlet could not complete this repository request. Check the connection and permissions.",
  "O repositório foi renomeado no GitHub para {0}. A publicação continua lá.": "The repository was renamed on GitHub to {0}. Publication continues there.",
  "Abrir pull request": "Open pull request",
  "Pull request aberto": "Pull request open",
  "Pull request juntado": "Pull request merged",
  "Pull request fechado sem juntar": "Pull request closed without merging",
  "Abrir painel do GitHub": "Open GitHub panel",
  "Autorizar GitHub de novo": "Authorize GitHub again",
  "Você cancelou a autorização no GitHub. Nada mudou.": "You cancelled the authorization on GitHub. Nothing changed.",
  "O GitHub não concluiu a autorização. Nada mudou.": "GitHub did not complete the authorization. Nothing changed.",
  "Tentar de novo": "Try again",
  "A conexão com GitHub ainda não foi habilitada pelo administrador do Joinlet.": "GitHub connections have not been enabled by the Joinlet administrator yet.",
  "Nenhum repositório com acesso de escrita foi encontrado. Instale a GitHub App nos repositórios desejados e confira suas permissões.": "No repositories with write access were found. Install the GitHub App on the desired repositories and check your permissions.",
  "Instalar ou configurar a GitHub App": "Install or configure the GitHub App",
  "Autorize o GitHub para conectar um repositório.": "Authorize GitHub to connect a repository.",
  "A autorização do GitHub expirou. Autorize o GitHub novamente.": "GitHub authorization expired. Authorize GitHub again.",
  "O diagrama {0} foi preservado. A fonte foi vinculada a {1}; revise os mapeamentos antes de compartilhar.": "Diagram {0} was preserved. The source was assigned to {1}; review the mappings before sharing.",
  "Visão principal": "Main view",
  "O workspace mudou durante a análise. Prepare uma nova análise para usar as fontes atuais.": "The workspace changed during analysis. Prepare a new analysis using current sources.",
  "A revisão do repositório mudou durante a análise. Prepare uma nova análise antes de aplicar alterações.": "The repository revision changed during analysis. Prepare a new analysis before applying changes.",
  "Fontes fornecidas: {0} de {1} arquivos; {2} ainda não foram lidos.": "Sources provided: {0} of {1} files; {2} have not been read yet.",
  "Documento com edição manual; revise a projeção da fonte: {0}": "Manually edited document; review its source projection: {0}",
  "Fonte do documento indisponível; a projeção existente foi preservada: {0}": "Document source unavailable; the existing projection was preserved: {0}",
  "Documento excluído no editor; não foi recriado automaticamente: {0}": "Document deleted in the editor; it was not recreated automatically: {0}",
  "Limite de documentos atingido. Há Markdown que ainda não foram importados.": "Document limit reached. Some Markdown files have not been imported.",
  "Limite de conexões do Overview atingido. Há vínculos que ainda não foram adicionados.": "Overview connection limit reached. Some links have not been added.",
  "Aprofundar a análise do repositório": "Deepen repository analysis",
  "A base do repositório está pronta. Aprofunde os diagramas e documentos com IA ou seu agente.": "The repository baseline is ready. Refine diagrams and documents with AI or your agent.",
  "Base preparada; há pendências para revisão": "Baseline prepared; some items need review",
  "Arquitetura inicial sincronizada": "Initial architecture synchronized",
  "Aprofundar com IA": "Deepen with AI",
  "Ocultar aviso": "Hide notice",
  "A IA do Joinlet ou seu agente local pode ler as fontes e refinar documentação, pastas, diagramas e conexões. A preparação inicial não substitui uma análise detalhada da codebase.": "Joinlet AI or your local agent can read sources and refine documentation, folders, diagrams and connections. Initial preparation does not replace detailed codebase analysis.",
  "{0} Markdown importados · {1} relações verificadas no Overview": "{0} Markdown files imported · {1} verified Overview relationships",
  "Preparando fontes…": "Preparing sources…",
  "Analisar com IA do Joinlet": "Analyze with Joinlet AI",
  "Configurar IA do Joinlet": "Configure Joinlet AI",
  "Usar meu agente local": "Use my local agent",
  "Ver sincronização e MCP": "View synchronization and MCP",
  "Cole a tarefa no agente com acesso ao checkout ou configure o MCP desta conexão. Ele poderá percorrer as fontes por páginas e atualizar os itens existentes.": "Paste the task into an agent with checkout access or configure this connection’s MCP. It can page through sources and update existing items.",
  "Copiar tarefa para o agente": "Copy agent task",
  "Não foi possível preparar as fontes do repositório.": "Repository sources could not be prepared.",
  "Leia as fontes anexadas. Comece refinando a organização ou criando um lote de até oito vistas/documentos ausentes. Informe o que falta ler e os próximos lotes.": "Read the attached sources. Start by refining organization or creating a batch of up to eight missing views/documents. Report unread sources and next batches.",
  "Filtrar Overview por pasta": "Filter Overview by folder",
  "Todos os itens": "All items",
  "Sem pasta": "No folder",
  "A análise do código está pendente. Sincronize o repositório para executar a IA configurada.": "Code analysis is pending. Synchronize the repository to run the configured AI provider.",
  "As posições existentes foram preservadas. Use Reorganizar para compactar a visão dos módulos.": "Existing positions were preserved. Use Reorganize to compact the module overview.",
  "Repositório e sincronização": "Repository and synchronization",
  "Abra a arquitetura existente ou gere .arch a partir do código e dos documentos do projeto.": "Open the existing architecture or generate .arch from the project code and documents.",
  "Conectar pasta": "Connect folder",
  "Pasta local": "Local folder",
  "Selecione uma pasta ou informe o caminho": "Select a folder or enter its path",
  "Acesso direto do navegador: salva .arch; Git e acompanhamento em segundo plano exigem o conector.": "Direct browser access saves .arch; Git and background monitoring require the connector.",
  "Execute joinlet open no computador para habilitar pasta, Git e análise do projeto.": "Run joinlet open on your computer to enable folder access, Git and project analysis.",
  "Abrir pasta no navegador (limitado)": "Open folder in browser (limited)",
  "Copiar comando": "Copy command",
  "Computador sem navegador: gerar código": "Computer without a browser: generate a code",
  "Execute no computador. O código expira em dez minutos.": "Run this on your computer. The code expires in ten minutes.",
  "Conectar repositório GitHub": "Connect GitHub repository",
  "Repositório GitHub": "GitHub repository",
  "Escolher repositório": "Choose repository",
  "Branch do repositório": "Repository branch",
  "Analisar e conectar": "Analyze and connect",
  "Conectando ao GitHub…": "Connecting to GitHub…",
  "Carregando seus repositórios…": "Loading your repositories…",
  "Arquitetura criada": "Architecture created",
  "Sem código para ler: pasta vazia ou ignorada pelo Git": "No code to read: the folder is empty or ignored by Git",
  "Aguardando o comando. Esta tela avança sozinha quando a pasta conectar.": "Waiting for the command. This screen moves on by itself once the folder connects.",
  "Próximo passo": "Next step",
  "Próximo passo: deixe seu agente caprichar": "Next step: let your agent polish it",
  "O diagrama automático é só um esboço. Seu agente reorganiza, detalha e documenta tudo pelo MCP do Joinlet, e você acompanha ao vivo.": "The automatic diagram is only a sketch. Your agent reorganizes, details and documents everything through the Joinlet MCP, and you follow along live.",
  "1. Conecte o agente (uma vez)": "1. Connect your agent (once)",
  "2. Cole este pedido no agente": "2. Paste this request into your agent",
  "Codex, VS Code, Cursor…": "Codex, VS Code, Cursor…",
  "Token MCP (avançado)": "MCP token (advanced)",
  "Para agentes sem login: use esta URL e o token. Guarde o token fora do repositório.": "For agents without sign-in: use this URL and token. Keep the token outside the repository.",
  "Aguardando análise": "Analysis queued",
  "Escolha a pasta no computador": "Choose the folder on your computer",
  "Verificando Git": "Checking Git",
  "Lendo arquivos": "Reading files",
  "Analisando arquitetura": "Analyzing architecture",
  "Gravando arquitetura": "Writing architecture",
  "Revisão necessária": "Review required",
  "Análise pendente": "Analysis pending",
  "Conflito encontrado": "Conflict found",
  "Conector desconectado": "Connector disconnected",
  "Não foi possível sincronizar": "Synchronization failed",
  "Revisão analisada": "Analyzed revision",
  "Cobertura parcial: fontes reconhecidas e evidências verificadas.": "Partial coverage: recognized sources and verified evidence.",
  "Abrir arquitetura": "Open architecture",
  "Escolher pasta": "Choose folder",
  "Aplicar proposta": "Apply proposal",
  "Dispensar": "Dismiss",
  "Configurar MCP": "Configure MCP",
  "Configure o agente com esta URL. Guarde o token fora do repositório.": "Configure the agent with this URL. Keep the token outside the repository.",
  "Alterações salvas no cloud; aguardando gravação na pasta.": "Changes saved in the cloud; waiting to write to the folder.",
  "Alterações salvas no cloud; publicação no Git pendente.": "Changes saved in the cloud; Git publication pending.",
  "Último commit publicado": "Last published commit",
  "Arquivos gravados na pasta": "Files written to the folder",
  "Atualidade do remoto não confirmada": "Remote freshness unconfirmed",
  "Configure um provider de IA para concluir a análise semântica do código.": "Configure an AI provider to complete semantic code analysis.",
  "A análise de IA foi pausada. Confira conexão, créditos e limites do provider.": "AI analysis is paused. Check the connection, credits and provider limits.",
  "O código mudou durante a análise. Sincronize novamente para usar a revisão atual.": "The code changed during analysis. Sync again to use the current revision.",
  "O limite da análise foi atingido. Ajuste as regras de inclusão e exclusão.": "The analysis limit was reached. Adjust the inclusion and exclusion rules.",
  "Exportar workspace anterior": "Export previous workspace",
  "Arquivo ilegível, binário ou grande demais: {0}": "Unreadable, binary or oversized file: {0}",
  "Divida ou exclua este arquivo para análise de IA: {0}": "Split or exclude this file for AI analysis: {0}",
  "O documento foi editado manualmente. Revise a atualização proposta antes de substituí-lo.": "The document was edited manually. Review the generated update before replacing it.",
  "O diagrama existente não tem base de análise. Revise a primeira mesclagem.": "The existing diagram has no analysis baseline. Review its first merge.",
  "Pasta sem Git; a sincronização local continua disponível.": "This folder has no Git repository; local synchronization remains available.",
  "Git não está instalado; a sincronização da pasta continua disponível.": "Git is not installed; folder synchronization remains available.",
  "Ficou de fora, sem permissão de leitura: {0}. Libere a leitura dele na pasta .arch.": "Left out, no permission to read it: {0}. Allow reading it in the .arch folder.",
  "Ficou de fora, maior que 1 MB: {0}. Divida o arquivo ou tire-o da .arch.": "Left out, larger than 1 MB: {0}. Split the file or move it out of .arch.",
  "Ficou de fora, nome que o Joinlet não usa: {0}. Use letras sem acento, números, \"-\" e \"_\".": "Left out, Joinlet does not use this name: {0}. Use unaccented letters, numbers, \"-\" and \"_\".",
  "Mantido no Joinlet: {0} parece ter sido renomeado na pasta. Volte o nome antigo do arquivo (o título se troca no Joinlet) ou, para excluir, exclua o item no Joinlet.": "Kept in Joinlet: {0} seems to have been renamed in the folder. Give the file its old name back (the title is changed in Joinlet) or, to delete it, delete the item in Joinlet.",
  "Mantido no Joinlet: {0} virou um arquivo que ficou de fora. Dê a ele um nome aceito (ou volte o antigo), ou apague-o para excluir.": "Kept in Joinlet: {0} became a file left out. Give it an accepted name (or the old one back), or delete it to remove the document.",
  "Um arquivo da .arch que o Joinlet não consegue usar parou a atualização do diagrama. Veja a lista abaixo.": "A file in .arch that Joinlet cannot use stopped the diagram update. See the list below.",
  "Ficou de fora por ser um link simbólico: {0}. Troque o link por uma cópia do arquivo.": "Left out because it is a symbolic link: {0}. Replace the link with a copy of the file.",
  "Outros arquivos também ficaram de fora e não aparecem aqui: {0}. O terminal mostra todos.": "More files were left out and are not shown here: {0}. The terminal lists all of them."
});

const PROBLEM: Record<string, string> = {
  authorization: 'O GitHub não aceita mais a autorização do Joinlet. Autorize o GitHub de novo.',
  permission: 'O Joinlet perdeu a permissão de escrita neste repositório. Devolva o acesso no GitHub ou peça a quem administra o repositório.',
  archived: 'O repositório está arquivado no GitHub. Desarquive-o nas configurações do repositório.',
  disabled: 'O repositório está desativado no GitHub. Fale com quem administra o repositório ou com o suporte do GitHub.',
  not_found: 'O GitHub não encontra o repositório: ele foi removido, renomeado ou o acesso do Joinlet foi retirado. Restaure o repositório ou o acesso, ou desconecte e conecte outro.',
  branch_missing: 'A branch conectada não existe mais no GitHub. Recrie a branch, ou desconecte e conecte outra.',
  protected: 'Uma regra de proteção de branch recusou o envio. Nas configurações do repositório no GitHub, libere as branches strukt/* nas regras e na proteção de branch, depois use Sincronizar no painel do GitHub.',
  unavailable: 'O GitHub não está respondendo. Você não precisa fazer nada.',
};
const LEFT_OUT: Record<string, string> = {
  'no permission to read it': 'Ficou de fora, sem permissão de leitura: {0}. Libere a leitura dele na pasta .arch.',
  'larger than 1 MB': 'Ficou de fora, maior que 1 MB: {0}. Divida o arquivo ou tire-o da .arch.',
  'Joinlet does not use this name': 'Ficou de fora, nome que o Joinlet não usa: {0}. Use letras sem acento, números, "-" e "_".',
  'it is a symbolic link': 'Ficou de fora por ser um link simbólico: {0}. Troque o link por uma cópia do arquivo.',
  'renamed to a file left out': 'Mantido no Joinlet: {0} virou um arquivo que ficou de fora. Dê a ele um nome aceito (ou volte o antigo), ou apague-o para excluir.',
  'the file seems to have been renamed': 'Mantido no Joinlet: {0} parece ter sido renomeado na pasta. Volte o nome antigo do arquivo (o título se troca no Joinlet) ou, para excluir, exclua o item no Joinlet.',
  'more files not listed here': 'Outros arquivos também ficaram de fora e não aparecem aqui: {0}. O terminal mostra todos.',
};
/** Why publication stopped and what to do about it. */
export function problemMessage(connection: { problem?: string | null; error?: string }): string {
  const { problem, error = '' } = connection;
  // A refusal by protection waits for the person: repeating it on a timer would only be refused again.
  if (problem && Object.hasOwn(PROBLEM, problem)) return uiText(PROBLEM[problem]!) + (problem === 'protected' ? '' : ' ' + uiText('O Joinlet tenta de novo sozinho.'));
  if (problem === 'conflict') {
    const file = /changed the same file: (.+)$/.exec(error);
    return file ? uiText('O GitHub e o editor mudaram o mesmo arquivo: {0}. Feche o pull request para publicar a versão do editor, ou desfaça a mudança no GitHub.', [file[1]!]) : uiText('Conflito entre a branch do projeto e a do Joinlet. Resolva no pull request (Resolve conflicts) ou feche o pull request.');
  }
  const known = repositoryMessage(error);
  return problem === 'other' && known === error ? uiText('O Joinlet não conseguiu publicar no GitHub. Ele tenta de novo sozinho; se continuar, desconecte e conecte o repositório.') : known;
}

export function repositoryMessage(message: string): string {
  if(message.startsWith('Architecture needs repair: '))return uiText('A arquitetura precisa de reparo antes de publicar: {0}',[message.slice('Architecture needs repair: '.length)]);
  if(message==='GitHub refused the publication.')return uiText('O GitHub recusou a publicação. O Joinlet tenta de novo; se continuar, desconecte e conecte o repositório.');
  if(message.startsWith('Joinlet could not complete this repository request'))return uiText('O Joinlet não conseguiu concluir o pedido sobre o repositório. Confira a conexão e as permissões.');
  const renamed=/^The repository was renamed on GitHub to (\S+)\. Publication continues there\.$/.exec(message);
  if(renamed)return uiText('O repositório foi renomeado no GitHub para {0}. A publicação continua lá.',[renamed[1]!]);
  const preserved=/^Existing diagram preserved: (\S+)\. Discovered source was assigned to (\S+); review \.arch\/sources\.json\.$/.exec(message);
  if(preserved)return uiText('O diagrama {0} foi preservado. A fonte foi vinculada a {1}; revise os mapeamentos antes de compartilhar.',[preserved[1]!,preserved[2]!]);
  if(message==='GitHub repository connections are not configured on this Joinlet server.')return uiText('A conexão com GitHub ainda não foi habilitada pelo administrador do Joinlet.');
  if(message==='Authorize GitHub to connect a repository.')return uiText('Autorize o GitHub para conectar um repositório.');
  if(message==='GitHub authorization expired. Authorize GitHub again.')return uiText('A autorização do GitHub expirou. Autorize o GitHub novamente.');
  if(message.startsWith('Repository document has manual changes; review its source projection: '))return uiText('Documento com edição manual; revise a projeção da fonte: {0}',[message.split(': ').slice(1).join(': ')]);
  if(message.startsWith('Repository document source is unavailable; existing projection kept: '))return uiText('Fonte do documento indisponível; a projeção existente foi preservada: {0}',[message.split(': ').slice(1).join(': ')]);
  if(message.startsWith('Repository document was removed in the editor; projection preserved as deleted: '))return uiText('Documento excluído no editor; não foi recriado automaticamente: {0}',[message.split(': ').slice(1).join(': ')]);
  if(message.startsWith('Repository document limit reached;'))return uiText('Limite de documentos atingido. Há Markdown que ainda não foram importados.');
  if(message.startsWith('Overview connection limit reached;'))return uiText('Limite de conexões do Overview atingido. Há vínculos que ainda não foram adicionados.');
  if(message.startsWith('Code analysis is pending;'))return uiText('A análise do código está pendente. Sincronize o repositório para executar a IA configurada.');
  if(message.startsWith('Existing positions preserved'))return uiText('As posições existentes foram preservadas. Use Reorganizar para compactar a visão dos módulos.');
  if(message.startsWith('Agent instructions need review: '))return uiText('As instruções dos agentes precisam de revisão: {0}',[message.slice('Agent instructions need review: '.length)]);
  if(message.startsWith('AI provider is not configured'))return uiText('Configure um provider de IA para concluir a análise semântica do código.');
  if(message.startsWith('AI analysis is paused'))return uiText('A análise de IA foi pausada. Confira conexão, créditos e limites do provider.');
  if(message.startsWith('Repository changed during analysis'))return uiText('O código mudou durante a análise. Sincronize novamente para usar a revisão atual.');
  if(message.startsWith('Inventory limit')||message.startsWith('AI analysis budget'))return uiText('O limite da análise foi atingido. Ajuste as regras de inclusão e exclusão.');
  if(message.startsWith('Unreadable, binary or oversized file: '))return uiText('Arquivo ilegível, binário ou grande demais: {0}',[message.split(': ').slice(1).join(': ')]);
  const out=/^(?:Left out|Kept in Joinlet), (no permission to read it|larger than 1 MB|Joinlet does not use this name|it is a symbolic link|renamed to a file left out|the file seems to have been renamed|more files not listed here): ([\s\S]*)$/.exec(message);
  if(out)return uiText(LEFT_OUT[out[1]!]!,[out[2]!]);
  if(message==='A file left out of .arch stopped the diagram update.')return uiText('Um arquivo da .arch que o Joinlet não consegue usar parou a atualização do diagrama. Veja a lista abaixo.');
  if(message.startsWith('AI input requires a narrower file: '))return uiText('Divida ou exclua este arquivo para análise de IA: {0}',[message.split(': ').slice(1).join(': ')]);
  if(message.startsWith('Repository architecture document was edited manually'))return uiText('O documento foi editado manualmente. Revise a atualização proposta antes de substituí-lo.');
  if(message.startsWith('An existing repository diagram has no managed baseline'))return uiText('O diagrama existente não tem base de análise. Revise a primeira mesclagem.');
  return systemMessage(message);
}
