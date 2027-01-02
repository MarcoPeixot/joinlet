> Joinlet · Fonte: `deploy/README.md`. Projeção do arquivo do repositório. Alterações feitas aqui são preservadas para revisão; o arquivo original não é substituído.

# Publicação do Joinlet

A configuração de exemplo usa a landing e os guias em **joinlet.co**. e o aplicativo em **app.joinlet.co**, com login, API, convites, colaboração WebSocket e MCP no mesmo host. Não é necessário comprar outro domínio. Os dois hosts compartilham inicialmente o serviço remoto e seu volume persistente; esta separação não oferece disponibilidade independente.

1. Copie `.env.production.example` para `.env.production` nesta pasta e preencha as credenciais, contato ACME e chave de criptografia estável.
2. Configure DNS para `joinlet.co` e `app.joinlet.co` apontando para o servidor do Caddy. Publique AAAA somente se o host tiver IPv6 funcional. Libere portas 80/443.
3. Mantenha as quatro configurações coerentes:

```dotenv
JOINLET_DOMAIN=joinlet.co
JOINLET_APP_DOMAIN=app.joinlet.co
JOINLET_SITE_URL=https://joinlet.co
STRUKT_PUBLIC_URL=https://app.joinlet.co
```

4. O acesso por e-mail/senha funciona sem credenciais GitHub. Para habilitar GitHub e o fluxo repositório/MCP opcional, na GitHub App use `https://app.joinlet.co/github/callback` como callback OAuth e `https://joinlet.co` como homepage. Mantenha as permissões e instalações de repositórios. Em homologação, utilize uma GitHub App separada.
5. Na raiz do repositório, execute:

```sh
docker compose --env-file deploy/.env.production -f deploy/compose.yml up -d --build
```

O Caddy solicita certificados para ambos os hosts. O processo aceita apenas os hosts configurados; verificações internas `/health` e `/ready` também funcionam por loopback. O app recebe `noindex`, o site não atende APIs/sessões, e cookies continuam exclusivos do host do app. Não configure cookies para `.joinlet.co` ou um proxy da API pelo domínio da landing.

Confirme a landing em `https://joinlet.co/`, os guias em `https://joinlet.co/docs/en/`, o app em `https://app.joinlet.co/`, o login e um convite real com dois navegadores. O endpoint MCP remoto é `https://app.joinlet.co/mcp`. Teste também reconexão da colaboração e recuperação do banco conforme o guia de publicação do produto. Os testes automatizados usam GitHub simulado; credenciais reais precisam ser validadas em homologação.

## Logs do servidor

O serviço remoto escreve uma linha JSON por resposta 5xx, por conflito 409 ao salvar, por pedido acima de 1 s e por conexão ao vivo encerrada com erro (`docker logs`). A linha traz a rota-modelo, o status, a duração e o identificador do pedido (o mesmo do cabeçalho `X-Request-Id`) e, nas falhas, o tipo e o arquivo:linha do erro. Não traz conteúdo, nomes, e-mails, IPs, cookies nem tokens. Há um teto de linhas por minuto, separado e maior para falhas do servidor (5xx e salvamento), para que erros provocados por clientes não as escondam; `log_dropped` informa quantas ficaram de fora.

## Diagramas dos posts

`https://app.joinlet.co/?post=como-funciona-o-github` abre um diagrama pronto como cópia editável. Sem conta, ela entra direto no workspace do navegador; com conta, só depois de a pessoa confirmar. O mesmo link volta para a cópia que a pessoa já tem.

Cada diagrama é um arquivo `<nome>.json`, no formato do painel Código, na pasta `posts` ao lado do banco. O nome aceita letras minúsculas, números e hífen, até 50 caracteres.

O título da cópia vem de um campo a mais na raiz do arquivo, opcional: `"title": "Como funciona o GitHub"`. É texto simples, em uma linha, de até 120 caracteres, sem `<`, `>` nem caracteres invisíveis. Sem o campo, ou fora dessa regra, o título sai do nome do link ("Como funciona o github"). O painel Código não aceita o campo: tire a linha antes de colar o arquivo lá.

As posições dos elementos vêm de um segundo arquivo, opcional, `<nome>.layout.json`. Com ele, o diagrama abre sempre no mesmo arranjo, e antes: o app não precisa baixar o motor que calcula as posições. Para obtê-lo, abra o link só com o primeiro arquivo no ar, exporte o workspace (.zip) e copie com esse nome o `.layout.json` do diagrama, em `.arch/diagrams/`. Ele só vale se traz todos os elementos do diagrama e nenhum a mais (um grupo com conteúdo não precisa estar nele), nenhum com tamanho zero, e se o desenho tem até 3.500 de largura e 5.500 de altura, o que um celular mostra no menor zoom, a menos de 1 milhão da origem; fora disso, ou sem o arquivo, o app calcula as posições. Quando o diagrama mudar, refaça também as posições: um texto maior aumenta o elemento, que pode cobrir o de baixo.

Para colocar um diagrama no ar, ou corrigir um que já está, copie os arquivos para o serviço em execução, sem publicar versão nem reiniciar:

```sh
for arquivo in nome-do-post.json nome-do-post.layout.json; do
  chmod 644 "$arquivo"
  docker compose --env-file deploy/.env.production -f deploy/compose.yml cp "$arquivo" "joinlet:/data/posts/$arquivo"
  curl -f "https://app.joinlet.co/posts/$arquivo"
done
```

Uma correção vale para quem abrir o link depois; quem já tem a cópia continua com ela. Os arquivos são públicos e não entram na cópia feita por `apps/remote/src/backup.ts`, que é só do banco: guarde os originais.

## Contas com senha

Cada pessoa pode editar o nome de exibição e enviar/remover foto em Configurações → Seu perfil. O arquivo PNG/JPG/WebP de até 2 MB é recortado e convertido no navegador para PNG de 128 px; o servidor aceita apenas PNG limitado, sem URLs externas ou SVG. Nome e foto ficam na conta SQLite, preservados em reinícios e backups. Isso não altera o e-mail de login, os métodos de entrada, a propriedade dos workspaces ou privilégios.

Uma implantação com painel administrativo separado pode configurar `JOINLET_ACCOUNT_DIRECTORY_TOKEN` com 32 bytes aleatórios codificados como 64 caracteres hexadecimais minúsculos, fora do Git. Essa credencial permite somente `GET /api/internal/accounts?page=1&q=...`, paginado em 25 contas: ID, perfil, e-mail, indicação de confirmação, métodos, datas conhecidas e quantidade de workspaces hospedados. Não concede sessões de usuário nem acesso a senhas, chaves ou projetos. Sem a configuração, a rota fica desabilitada. O proxy deve bloquear `/api/internal` e seus descendentes em todos os hosts públicos; o painel acessa o backend pela rede privada e revalida sua própria identidade administrativa. A credencial nunca vai ao navegador. Instalações antigas mantêm datas desconhecidas como `null`, sem inventar data de cadastro na migração.

O backend permite cadastro e entrada por e-mail/senha, com sessão exclusiva do host do aplicativo. Senhas novas usam Argon2id, têm de 6 a 128 caracteres e exigem pelo menos um caractere especial (pontuação ou símbolo); espaços são preservados e não contam como caractere especial. A entrada e a confirmação da senha atual continuam aceitando senhas já cadastradas pela política anterior. Trocar a senha nas configurações encerra todas as sessões da conta. Nesta primeira entrega, o e-mail é um identificador sem confirmação de titularidade; recuperação por e-mail e vínculo de métodos ficam para uma próxima etapa. O editor informa esse limite no cadastro. Não configure SMTP fictício.

GitHub é opcional: preencha as duas variáveis da App para habilitá-lo, ou deixe ambas vazias. A ausência dessas credenciais não impede iniciar o backend com senha. IDs internos de conta e IDs GitHub são distintos; contas por senha não recebem administração por coincidência de números.

Depois de restaurar um snapshot em ambiente isolado, antes de expô-lo, execute `bun apps/remote/src/recovery.ts /caminho/restaurado.sqlite --invalidate-access`. O comando invalida sessões, autorizações e convites que poderiam ter sido revogados depois do backup, preservando workspaces e configurações criptografadas. Mantenha a mesma chave de criptografia.

## Exclusão da conta

Em Configurações → Excluir conta, a própria pessoa apaga a conta (`POST /api/auth/delete-account`, com a mesma sessão, CSRF e checagem de Origin das demais rotas). Ela confirma a senha de novo; uma conta só GitHub precisa ter entrado nos últimos 10 minutos. Uma única transação SQLite apaga a conta, as sessões web, os tokens GitHub e as autorizações de agentes (MCP), os workspaces dela com arquivos, versões, convites, convidados e auditoria, o estado de colaboração, as chaves de provedor de IA, as reivindicações de workspace e as linhas `repository_*` ligadas a ela (conexões, credenciais, tarefas, comandos, baseline, respostas, arquivo, cache de análise, OAuth e pareamento). As sessões, os WebSockets e o acesso das pessoas convidadas terminam junto. O log de auditoria guarda só o fato (`account.deleted`, no workspace `system` de `hosted_audit`), sem identidade nem conteúdo. Ficam de propósito `account_migrations`, os registros de clientes OAuth e `repository_webhooks`, que não pertencem a nenhuma conta.

Cópias do banco feitas pelo operador mantêm os dados. Os arquivos de `apps/remote/src/backup.ts` (e qualquer cópia do volume `/data`) continuam com a conta excluída até serem apagados por quem os guarda, e restaurar um backup antigo traz a conta de volta: `recovery.ts` não repete exclusões feitas depois do backup. Defina a retenção dos backups e reaplique os pedidos de exclusão recebidos desde a cópia restaurada. A exclusão também não revoga a autorização do Joinlet no GitHub; a pessoa pode revogá-la em GitHub → Settings → Applications. Nada é apagado nos repositórios conectados nem nas pastas locais.

## Migração de uma instalação existente

Ao substituir a prévia pelo login na mesma origem, a tela de entrada oferece exportação ZIP dos rascunhos existentes em IndexedDB, sem apagá-los. Exporte antes de entrar e importe no workspace online após o login. Antes de mudar de origem, exporte em ZIP os projetos que vivem somente no navegador no endereço antigo e importe-os no novo app. Armazenamento IndexedDB/localStorage e permissões de pastas pertencem à origem e não migram automaticamente. Preserve banco SQLite, volume `/data`, chave de criptografia e backups. Contas Cloud mantêm os dados no servidor, mas será necessário entrar novamente no novo host. Não execute `down -v`.

Links antigos `/app/?...` redirecionam para a raiz do app preservando parâmetros. Convites antigos `/join/...` e login web também seguem para o app. Atualize configurações de clientes MCP: requisições de API, registro OAuth e descoberta MCP não são redirecionadas pelo site público.

Sem `JOINLET_SITE_URL`, o servidor conserva o modo combinado: landing `/`, editor `/app/`. A configuração local de desenvolvimento permanece igual. O servidor injeta os endereços nos HTMLs da landing, app e documentação, permitindo usar o mesmo build em homologação e produção. Uma hospedagem puramente estática precisa implementar essas rotas e links explicitamente.

## Política de instalação

O exemplo e o entrypoint remoto usam `JOINLET_DEPLOYMENT_MODE=self-hosted` por padrão, sem cotas comerciais de workspaces, diagramas ou participantes. Troque domínios e credenciais pelos seus. `cloud` seleciona a política Beta para uma operação gerenciada; não concede acesso à infraestrutura oficial. A operação oficial deve definir esse valor explicitamente no ambiente privado.

Capacidade continua limitada pelo host, por uma réplica por instalação, pelos workspaces pessoais persistentes isolados por conta e pelos limites técnicos de arquivos/requisições/armazenamento. Autenticação, papéis e isolamento continuam ativos. Este exemplo não comprova uma instalação oficial já publicada. Veja [o modelo aberto](../docs/open-source.md) e [a promoção de releases](../docs/releases.md).

## Sincronização de repositórios

### Habilitar GitHub para os usuários

Registre uma GitHub App oficial (ou uma App própria para self-hosting). Para outras contas poderem instalá-la, selecione **Any account**. Configure homepage `https://joinlet.co`, callback OAuth `https://app.joinlet.co/github/callback` e setup URL `https://app.joinlet.co/`; instalações próprias usam seus domínios. No fluxo atual, a autorização começa pelo painel do Joinlet: deixe **Request user authorization during installation** desmarcado e mantenha a expiração dos tokens habilitada. O backend renova tokens expirados pelo refresh token.

Conceda **Contents: Read and write**, **Pull requests: Read and write** e **Metadata: Read-only**. Configure o webhook descrito abaixo, com verificação SSL e o mesmo segredo no GitHub e no ambiente do operador. Preencha `STRUKT_GITHUB_APP_CLIENT_ID`, `STRUKT_GITHUB_APP_CLIENT_SECRET`, `STRUKT_GITHUB_APP_SLUG` e `JOINLET_REPOSITORY_WEBHOOK_SECRET` no arquivo de ambiente protegido, fora do Git. API e worker devem receber a mesma configuração; recrie os serviços para aplicar alterações de ambiente, preservando volumes e a chave de criptografia.

Sem Client ID e Client Secret, a interface desabilita a conexão GitHub e informa que o administrador ainda não a habilitou. O endpoint de autorização retorna `github_not_configured` (503), sem iniciar OAuth. A falta de autorização da conta retorna `github_authorization_required` (409); autorização expirada/revogada retorna `github_authorization_expired` (409). Falhas genéricas de rede ou permissão permanecem erros e não iniciam automaticamente outra autorização.

Cada usuário instala a App na conta/organização e concede acesso aos repositórios desejados, entra na conta existente do Joinlet e autoriza GitHub pelo painel **Repositório e sincronização**. Depois escolhe repositório e branch. A autorização da conta não substitui a instalação da App; o usuário também precisa ter escrita no repositório. Uma lista vazia explica esses requisitos e oferece o link de instalação quando o slug está configurado. Use um workspace separado para testar GitHub quando o workspace atual já está conectado a uma pasta, especialmente se houver alterações pendentes.

Valide autorização e callback, repositórios privados selecionados, branches, análise, PR, webhook e revogação com uma conta e repositório descartáveis. A sincronização escreve na branch de trabalho e mantém um PR para a branch escolhida, sem merge automático. A configuração pode seguir a [documentação de registro da GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app).

O serviço `repository-worker` usa a mesma imagem, banco e chave de criptografia da API, em processo separado e sem listener público. Não instala dependências nem executa scripts dos projetos analisados. Mantenha ambos no mesmo host/volume SQLite. `JOINLET_REPOSITORY_WORKER=0` na API evita iniciar um consumidor adicional; o compose define `1` no worker.

Na GitHub App, mantenha callback `/github/callback`, acesso de leitura/escrita a Contents e Pull requests e leitura de Metadata. Assine eventos push e pull_request para `https://app.joinlet.co/api/repositories/webhook` com o segredo externo `JOINLET_REPOSITORY_WEBHOOK_SECRET`. A reconciliação periódica recupera eventos perdidos. O usuário entra no Joinlet e autoriza GitHub pelo painel Repositório e sincronização; contas por senha mantêm sua identidade e seus convites.

Para pastas, o usuário instala o conector com o comando que a tela mostra (`curl -fsSL <sua origem>/install.sh | sh`, que baixa os pacotes das releases públicas do Joinlet; `bun run build:connector` gera um pacote próprio) e roda `joinlet connect` na pasta do projeto (com `--cloud-url` em instalações próprias) e autoriza em `/connect` no navegador; para máquinas sem navegador, o editor gera um código de pareamento. Códigos expiram em dez minutos. O conector faz somente requisições de saída HTTPS. Segredos e pasta autorizada ficam em configuração pessoal externa ao checkout. Reiniciar com `joinlet connect --cloud-url https://app.joinlet.co` reutiliza esse pareamento. Desconectar pelo painel revoga o acesso.

Antes da ativação oficial, valide em homologação com uma App e repositório descartáveis: conta por senha, autorização sem perda do workspace, SHA/branch analisados, um único PR atualizado, edição nos dois sentidos, conflito concorrente, parada/reinício do worker e revogação do conector. Configure BYOK para testar a análise semântica; sem provider a preparação determinística informa análise pendente. Os smokes automatizados usam GitHub simulado e não substituem esse teste operacional. Consulte [o funcionamento implementado](../.arch/docs/conexao-e-sincronizacao-de-repositorios.md).

## Entrada sem login obrigatório

Defina `JOINLET_OPTIONAL_LOGIN=1` para abrir o editor com um workspace neste navegador quando não houver sessão. **Entrar na conta** continua disponível; Cloud, pareamento, IA pessoal e colaboração mantêm autenticação. O endereço `?account=login` abre a entrada explicitamente, e **Continuar sem conta** volta ao workspace local. Links para workspaces remotos e convites continuam respeitando a autorização. Rascunhos locais são preservados e não são importados automaticamente para a conta: depois de entrar, a pessoa recebe a oferta de copiar cada um para um workspace novo, com um clique (o rascunho continua no navegador, e recusar não o apaga). Sem a opção, instalações existentes mantêm a entrada obrigatória.
