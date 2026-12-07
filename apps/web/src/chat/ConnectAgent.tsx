import { Plug } from 'lucide-react';
import { uiText } from '../i18n';
import { CopyCode } from '../ui/CopyCode';
import { Modal } from '../ui/Modal';
import { collaborationSession } from '../workspace/boot';

/** The hosted MCP address when the person in this browser owns the open workspace (not a guest, not a local share). */
export function agentMcpUrl(): string | null {
  const session = collaborationSession();
  return session && session.mode !== 'lan' && session.mcpUrl && session.owner !== false && !session.readOnly ? session.mcpUrl : null;
}

/** One way to add the Joinlet MCP server per agent; each opens the browser on first use to pick the workspace. */
export function agentSetup(url: string) {
  return {
    // User scope: the workspace is chosen at sign-in, so the server must work from any folder.
    claude: `claude mcp add --scope user --transport http joinlet ${url} && claude mcp login joinlet`,
    codex: `codex mcp add joinlet --url ${url} && codex mcp login joinlet`,
    vscode: `code --add-mcp '${JSON.stringify({ name: 'joinlet', type: 'http', url })}'`,
    cursor: `cursor://anysphere.cursor-deeplink/mcp/install?name=joinlet&config=${encodeURIComponent(btoa(JSON.stringify({ url })))}`,
  };
}

export function ConnectAgentDialog({ url, open, onClose }: { url: string; open: boolean; onClose: () => void }) {
  const setup = agentSetup(url);
  const row = (name: string, command: string) => (
    <div className="flex flex-col gap-1.5">
      <span className="text-caption font-medium text-ink">{name}</span>
      <CopyCode text={command} label={uiText("Copiar comando para {0}", [name])} />
    </div>
  );
  return (
    <Modal open={open} onClose={onClose} label={uiText("Usar com seu agente")} icon={<Plug size={16} />} width={560}>
      <div className="flex flex-col gap-4 p-4">
        <p className="text-caption leading-relaxed text-muted">{uiText("O agente do seu computador lê a arquitetura e edita diagramas e documentos deste workspace pelo MCP do Joinlet. As mudanças aparecem aqui ao vivo.")}</p>
        <ol className="list-decimal pl-5 text-caption leading-relaxed text-muted">
          <li>{uiText("Rode o comando do seu agente.")}</li>
          <li>{uiText("O navegador abre: escolha este workspace e autorize. Depois, abra uma nova sessão do agente.")}</li>
        </ol>
        {row('Claude Code', setup.claude)}
        {row('Codex', setup.codex)}
        {row('VS Code', setup.vscode)}
        <div className="flex flex-col gap-1.5">
          <span className="text-caption font-medium text-ink">{"Cursor"}</span>
          <a href={setup.cursor} className="self-start rounded-control border border-line bg-panel-2 px-3 py-1.5 text-caption text-ink transition-colors hover:bg-panel-3">{uiText("Instalar no Cursor")}</a>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-caption font-medium text-ink">{uiText("Depois, peça ao agente")}</span>
          <CopyCode text={uiText("Use o Joinlet para ler a arquitetura e organizar o diagrama aberto.")} label={uiText("Copiar pedido")} />
        </div>
      </div>
    </Modal>
  );
}
