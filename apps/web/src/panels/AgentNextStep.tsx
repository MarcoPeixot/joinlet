import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { agentPrompt, agentSetup, ConnectAgentDialog } from '../chat/ConnectAgent';
import { uiText } from '../i18n';
import { Button } from '../ui/Button';
import { CopyCode } from '../ui/CopyCode';

/** Shown once the first diagram exists: the automatic one is a sketch, and the person's own agent can make it the real thing. */
export function AgentNextStep({ url }: { url: string }) {
  const [others, setOthers] = useState(false);
  return (
    <div className="flex flex-col gap-2 rounded-control border border-line bg-panel-2 p-3" aria-label={uiText('Próximo passo')}>
      <p className="flex items-center gap-2 font-medium"><Sparkles size={14} className="text-accent" />{uiText('Próximo passo: deixe seu agente caprichar')}</p>
      <p className="text-caption text-muted">{uiText('O diagrama automático é só um esboço. Seu agente reorganiza, detalha e documenta tudo pelo MCP do Joinlet, e você acompanha ao vivo.')}</p>
      <p className="text-caption font-medium">{uiText('1. Conecte o agente (uma vez)')}</p>
      <CopyCode text={agentSetup(url).claude} label={uiText('Copiar comando para {0}', ['Claude Code'])} />
      <Button size="sm" variant="ghost" className="self-start" onClick={() => setOthers(true)}>{uiText('Codex, VS Code, Cursor…')}</Button>
      <p className="text-caption font-medium">{uiText('2. Cole este pedido no agente')}</p>
      <CopyCode prose text={agentPrompt()} label={uiText('Copiar pedido')} />
      <ConnectAgentDialog url={url} open={others} onClose={() => setOthers(false)} />
    </div>
  );
}
