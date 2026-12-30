import { useEffect, useState } from 'react';
import { Bot } from 'lucide-react';
import { authText as uiText } from './messages';
import { getLocale } from '../i18n';
import { Button } from '../ui/Button';
import { errorText } from '../i18n/errors';
import { ErrorText } from '../ui/ErrorText';

interface Agent { id: string; name: string; repositoryToken?: boolean; target: string; readOnly: boolean; authorizedAt: number | null; usedAt: number | null }

/** The agents this account authorized over MCP, each with a way to end its access right away. */
export function ConnectedAgents() {
  const [data, setData] = useState<{ csrf: string; agents: Agent[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const load = async () => {
    try {
      const response = await fetch('/api/agents', { credentials: 'same-origin' });
      if (!response.ok) throw Error();
      setData(await response.json() as { csrf: string; agents: Agent[] });
      setError('');
    } catch { setError(uiText('Não foi possível ver os agentes conectados. Recarregue a página e tente de novo.')); }
  };
  useEffect(() => { void load(); }, []);
  const disconnect = async (id: string) => {
    setBusy(id);
    try {
      const response = await fetch('/api/agents/disconnect', {
        method: 'POST', credentials: 'same-origin', body: JSON.stringify({ id }),
        headers: { 'content-type': 'application/json', 'x-strukt-csrf': data!.csrf },
      });
      // 404: it was already gone (another tab, or it expired).
      if (!response.ok && response.status !== 404) throw Error();
      await load();
    } catch { setError(uiText('Não foi possível desconectar o agente. Recarregue a página e tente de novo.')); }
    finally { setBusy(null); }
  };
  const when = (time: number) => new Date(time).toLocaleString(getLocale(), { dateStyle: 'short', timeStyle: 'short' });
  return <section aria-label={uiText('Agentes conectados')} className="mt-4 border-t border-line pt-3">
    <h3 className="flex items-center gap-2 text-body font-medium"><Bot size={14} />{uiText('Agentes conectados')}</h3>
    {data && !data.agents.length && <p className="mt-2 text-caption text-muted">{uiText('Nenhum agente tem acesso à sua conta.')}</p>}
    <ul className="mt-2 flex flex-col gap-2">{data?.agents.map(agent => ({ ...agent, name: agent.repositoryToken ? uiText('Token MCP (avançado)') : agent.name })).map(agent => <li key={agent.id} aria-label={agent.name} className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="break-words text-body">{agent.name}</p>
        <p className="break-words text-caption text-muted">{agent.target} · {uiText(agent.readOnly ? 'Somente leitura' : 'Ler e escrever')}</p>
        <p className="text-caption text-muted">
          {agent.authorizedAt ? uiText('Autorizado em {0}', [when(agent.authorizedAt)]) : uiText('Autorizado antes de registrarmos a data')}
          {' · '}{agent.usedAt ? uiText('Último uso em {0}', [when(agent.usedAt)]) : uiText('Sem uso registrado')}
        </p>
      </div>
      <Button variant="danger" disabled={busy !== null} onClick={() => void disconnect(agent.id)}>{uiText('Desconectar')}</Button>
    </li>)}</ul>
    {error && <p role="alert" className="mt-2 text-caption text-danger"><ErrorText text={errorText(error)} /></p>}
  </section>;
}
