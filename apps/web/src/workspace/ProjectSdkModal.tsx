import { COMPATIBLE_PROVIDER_IDS } from '@strukt/core';
import { ErrorText } from '../ui/ErrorText';
import { errorText } from '../i18n/errors';
import { Bot, Check, Copy, Cpu, FolderCheck, KeyRound, LoaderCircle, Play, RefreshCw, Sparkles, Wand2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { uiText as baseUiText } from '../i18n';
import { sdkText } from './sdkCopy';
const uiText = (source: string, values?: readonly unknown[]) => {
  const translated = sdkText(source, values);
  return translated === source && !values ? baseUiText(source) : translated;
};
import { settingsApi } from '../settings/client';
import type { ProviderId, SettingsPatch } from '../settings/client';
import { PROVIDER } from '../settings/providers';
import { refreshSettings, saveSettings, useSettings } from '../settings/store';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { inputClass } from '../ui/controls';
import { requestFit, showToast } from '../ui/uiStore';
import { reloadWorkspace, workspace } from './appWorkspace';
import { closeProjectSdk, useProjectSdk } from './sdkSession';
import { fromServer } from '../i18n';

type SdkMode = 'llm' | 'agent';
type LlmKind = 'local' | 'apikey';
type PrimaryAgentId = 'claude' | 'antigravity' | 'codex' | 'opencode';

interface DetectedAgent {
  id: PrimaryAgentId;
  name: string;
  installed: boolean;
  headless: boolean;
  binary: string;
  configFile: string;
  description: string;
}

interface AgentSetupOutcome {
  mcpUrl: string;
  changed: string[];
  conflicts: string[];
  prompt: string;
  output?: string;
  diagramCount?: number;
}

const API_PROVIDERS: ProviderId[] = ['anthropic', 'openrouter', 'opencodego', 'opencode', ...COMPATIBLE_PROVIDER_IDS, 'openai'];

const LOCAL_PRESETS: ReadonlyArray<{ label: string; url: string; placeholder: string }> = [
  { label: 'Ollama', url: 'http://localhost:11434/v1', placeholder: 'llama3.1' },
  { label: 'LM Studio', url: 'http://localhost:1234/v1', placeholder: 'qwen2.5-coder' },
];

export function ProjectSdkModal() {
  const open = useProjectSdk((s) => s.open);
  const root = useProjectSdk((s) => s.root);
  const name = useProjectSdk((s) => s.name);
  const initialized = useProjectSdk((s) => s.initialized);

  const settingsView = useSettings((s) => s.view);
  const [mode, setMode] = useState<SdkMode>('llm');
  const [llmKind, setLlmKind] = useState<LlmKind>('local');
  const [localUrl, setLocalUrl] = useState('http://localhost:11434/v1');
  const [localModel, setLocalModel] = useState('');
  const [localKey, setLocalKey] = useState('');
  const [localModels, setLocalModels] = useState<string[]>([]);
  const [apiProvider, setApiProvider] = useState<ProviderId>('anthropic');
  const [apiKey, setApiKey] = useState('');
  const [apiModel, setApiModel] = useState('');

  const [agents, setAgents] = useState<DetectedAgent[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(false);
  const [selectedAgent, setSelectedAgent] = useState<PrimaryAgentId>('claude');
  const [agentOutcome, setAgentOutcome] = useState<AgentSetupOutcome | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const [busy, setBusy] = useState<'llm' | 'agent-run' | 'agent-setup' | 'default' | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setStatusNote(null);
    setAgentOutcome(null);
    setCopiedPrompt(false);
    void refreshSettings();
    setAgentsLoading(true);
    void fetch('/api/agents/detect')
      .then((res) => res.ok ? res.json() as Promise<{ agents: DetectedAgent[] }> : { agents: [] })
      .then((data) => {
        setAgents(data.agents ?? []);
        const installed = (data.agents ?? []).find((a) => a.installed);
        if (installed) setSelectedAgent(installed.id);
      })
      .catch(() => setAgents([]))
      .finally(() => setAgentsLoading(false));
  }, [open]);

  useEffect(() => {
    if (!settingsView) return;
    if (settingsView.openai.baseUrl) setLocalUrl(settingsView.openai.baseUrl);
    if (settingsView.models.openai.edit) setLocalModel(settingsView.models.openai.edit);
    if (settingsView.active && settingsView.active !== 'openai') {
      setApiProvider(settingsView.active);
      setLlmKind('apikey');
    } else if (settingsView.active === 'openai') {
      setLlmKind('local');
    }
  }, [settingsView]);

  const loadLocalModels = async () => {
    const res = await settingsApi.openAiModels();
    if (res.ok) setLocalModels(res.value.models);
  };

  const finishAndOpenDiagram = async (slug?: string, message?: string) => {
    await reloadWorkspace();
    const data = workspace.store.getState().data;
    const targetSlug = slug ?? data?.manifest.diagrams[0]?.slug;
    if (targetSlug) await workspace.openDiagram(targetSlug);
    requestFit();
    if (message) showToast(message);
    closeProjectSdk();
  };

  const runDefaultDiscovery = async () => {
    if (!root || busy) return;
    setBusy('default');
    setError(null);
    setStatusNote(uiText("Analisando arquivos do projeto e gerando diagrama formatado…"));
    try {
      const response = await fetch('/api/project/discover', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dir: root }),
      });
      const result = await response.json() as { ok?: boolean; slug?: string; summary?: string; error?: string };
      if (!response.ok || !result.ok) throw new Error(result.error ? await fromServer(result.error) : uiText("Não foi possível mapear o projeto."));
      await finishAndOpenDiagram(result.slug, result.summary ?? uiText("Diagrama inicial gerado."));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
      setStatusNote(null);
    }
  };

  const configureAndMapWithLlm = async () => {
    if (!root || busy) return;
    setBusy('llm');
    setError(null);
    setStatusNote(uiText("Salvando configuração do provedor…"));
    try {
      let patch: SettingsPatch;
      if (llmKind === 'local') {
        const cleanUrl = localUrl.trim();
        const cleanModel = localModel.trim();
        if (!cleanUrl) throw new Error(uiText("Informe a URL do servidor local (ex.: http://localhost:11434/v1)."));
        if (!cleanModel) throw new Error(uiText("Informe o nome do modelo local (ex.: llama3.1)."));
        patch = {
          provider: 'openai',
          openai: { baseUrl: cleanUrl, ...(localKey.trim() ? { apiKey: localKey.trim() } : {}) },
          models: { openai: { edit: cleanModel, generate: cleanModel } },
        };
      } else {
        const alreadyConfigured = Boolean(settingsView?.providers[apiProvider]?.configured);
        const cleanKey = apiKey.trim();
        if (!cleanKey && !alreadyConfigured) {
          throw new Error(uiText("Informe a API key do provedor escolhido."));
        }
        patch = {
          provider: apiProvider,
          ...(cleanKey ? { keys: { [apiProvider]: cleanKey } } : {}),
          ...(apiModel.trim() && apiProvider !== 'anthropic'
            ? { models: { [apiProvider]: { edit: apiModel.trim(), generate: apiModel.trim() } } }
            : {}),
        };
      }
      const failure = await saveSettings(patch);
      if (failure) throw new Error(failure);

      setStatusNote(uiText("Lendo estrutura do projeto e gerando diagramas com IA…"));
      const response = await fetch('/api/ai/map-repo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dir: root }),
      });
      const result = await response.json() as { ok?: boolean; slug?: string; summary?: string; error?: string };
      if (!response.ok || !result.ok) throw new Error(result.error ? await fromServer(result.error) : uiText("Não foi possível gerar os diagramas com IA."));
      await finishAndOpenDiagram(result.slug, result.summary ?? uiText("Diagrama gerado com IA."));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
      setStatusNote(null);
    }
  };

  const setupSelectedAgent = async (runHeadless: boolean) => {
    if (!root || busy) return;
    setBusy(runHeadless ? 'agent-run' : 'agent-setup');
    setError(null);
    setAgentOutcome(null);
    const chosen = agents.find((a) => a.id === selectedAgent);
    setStatusNote(runHeadless
      ? uiText("Configurando MCP e executando {0} localmente para mapear o projeto…", [chosen?.name ?? selectedAgent])
      : uiText("Gravando configuração MCP para {0}…", [chosen?.name ?? selectedAgent]));
    try {
      const endpoint = runHeadless ? '/api/agents/run' : '/api/agents/setup';
      const body = runHeadless ? { dir: root, agent: selectedAgent } : { dir: root, agents: [selectedAgent] };
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await response.json() as {
        ok?: boolean;
        mcpUrl?: string;
        changed?: string[];
        conflicts?: string[];
        prompt?: string;
        output?: string;
        diagramCount?: number;
        error?: string;
      };
      if (result.mcpUrl && result.prompt) {
        setAgentOutcome({
          mcpUrl: result.mcpUrl,
          changed: result.changed ?? [],
          conflicts: result.conflicts ?? [],
          prompt: result.prompt,
          output: result.output,
          diagramCount: result.diagramCount,
        });
      }
      if (!response.ok || !result.ok) {
        throw new Error(result.error ? await fromServer(result.error) : uiText("Não foi possível concluir a execução do agente."));
      }
      if (runHeadless) {
        await reloadWorkspace();
        const firstSlug = workspace.store.getState().data?.manifest.diagrams[0]?.slug;
        if (firstSlug) {
          await workspace.openDiagram(firstSlug);
          requestFit();
          showToast(uiText("Agente concluiu o mapeamento e os diagramas foram carregados."));
          closeProjectSdk();
          return;
        }
        showToast(uiText("Agente concluído. Confira o resultado abaixo ou recarregue os diagramas."));
      } else {
        showToast(uiText("MCP configurado para {0}.", [chosen?.name ?? selectedAgent]));
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
      setStatusNote(null);
    }
  };

  const currentAgent = agents.find((a) => a.id === selectedAgent);
  const canRunHeadless = Boolean(currentAgent?.headless && currentAgent?.installed);
  const activeApiConfigured = Boolean(settingsView?.providers[apiProvider]?.configured);

  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) closeProjectSdk(); }}
      label={uiText("Inicializar SDK do projeto")}
      width={620}
      icon={<Sparkles size={17} />}
      closeLabel={busy ? null : uiText("Fechar")}
    >
      <div className="flex max-h-[82vh] flex-col gap-4 overflow-y-auto p-5">
        <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-panel-2/50 px-3 py-2.5 text-caption">
          <FolderCheck size={15} className="shrink-0 text-(--sk-diff-added)" />
          <span className="font-medium text-ink">{name || uiText("Projeto local")}</span>
          {initialized && (
            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent">
              {uiText(".arch/ inicializado")}
            </span>
          )}
          <code className="ml-auto max-w-full truncate font-mono text-[11px] text-muted" title={root ?? undefined}>
            {root}
          </code>
        </div>

        <p className="text-body leading-relaxed text-muted">
          {uiText("Escolha como inicializar os diagramas e a inteligência do seu projeto:")}
        </p>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2" role="tablist" aria-label={uiText("Opções de inicialização do SDK")}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'llm'}
            disabled={Boolean(busy)}
            onClick={() => { setMode('llm'); setError(null); }}
            className={`flex flex-col gap-1 rounded-panel border p-3.5 text-left transition-colors ${mode === 'llm' ? 'border-accent bg-accent-soft/50' : 'border-line bg-panel-2/30 hover:bg-panel-2/70'}`}
          >
            <span className="flex items-center gap-2 text-body font-semibold text-ink">
              <KeyRound size={15} className={mode === 'llm' ? 'text-accent' : 'text-muted'} />
              {uiText("LLM local ou API key")}
            </span>
            <span className="text-caption text-muted">
              {uiText("Configure Ollama, LM Studio ou sua chave de API e gere os diagramas automaticamente.")}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={mode === 'agent'}
            disabled={Boolean(busy)}
            onClick={() => { setMode('agent'); setError(null); }}
            className={`flex flex-col gap-1 rounded-panel border p-3.5 text-left transition-colors ${mode === 'agent' ? 'border-accent bg-accent-soft/50' : 'border-line bg-panel-2/30 hover:bg-panel-2/70'}`}
          >
            <span className="flex items-center gap-2 text-body font-semibold text-ink">
              <Bot size={15} className={mode === 'agent' ? 'text-accent' : 'text-muted'} />
              {uiText("Agente local (MCP)")}
            </span>
            <span className="text-caption text-muted">
              {uiText("Conecte Claude Code, Antigravity, Codex ou OpenCode para mapear o repositório.")}
            </span>
          </button>
        </div>

        {mode === 'llm' ? (
          <div className="flex flex-col gap-3 rounded-panel border border-line bg-panel-2/30 p-4">
            <div className="flex gap-2">
              <Button size="sm" variant={llmKind === 'local' ? 'primary' : 'secondary'} disabled={Boolean(busy)} icon={<Cpu size={13} />} onClick={() => setLlmKind('local')}>
                {uiText("LLM Local (Ollama / LM Studio)")}
              </Button>
              <Button size="sm" variant={llmKind === 'apikey' ? 'primary' : 'secondary'} disabled={Boolean(busy)} icon={<KeyRound size={13} />} onClick={() => setLlmKind('apikey')}>
                {uiText("API Key")}
              </Button>
            </div>

            {llmKind === 'local' ? (
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {LOCAL_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => { setLocalUrl(preset.url); if (!localModel) setLocalModel(preset.placeholder); }}
                      className={`rounded-full border px-2.5 py-1 text-caption transition-colors ${localUrl === preset.url ? 'border-accent bg-accent-soft text-accent' : 'border-line bg-panel text-muted hover:text-ink'}`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className="flex flex-col gap-1">
                    <span className="text-caption font-medium">{uiText("Endereço do servidor")}</span>
                    <input className={`${inputClass} h-9 font-mono text-caption`} value={localUrl} disabled={Boolean(busy)} onChange={(e) => setLocalUrl(e.target.value)} placeholder="http://localhost:11434/v1" />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-caption font-medium">{uiText("Modelo")}</span>
                    <input
                      list="sdk-local-models"
                      className={`${inputClass} h-9 font-mono text-caption`}
                      value={localModel}
                      disabled={Boolean(busy)}
                      onFocus={() => void loadLocalModels()}
                      onChange={(e) => setLocalModel(e.target.value)}
                      placeholder="llama3.1"
                    />
                    <datalist id="sdk-local-models">
                      {localModels.map((m) => <option key={m} value={m} />)}
                    </datalist>
                  </label>
                </div>
                <label className="flex flex-col gap-1">
                  <span className="text-caption font-medium">{uiText("API key (opcional para servidores locais)")}</span>
                  <input type="password" className={`${inputClass} h-9 font-mono text-caption`} value={localKey} disabled={Boolean(busy)} onChange={(e) => setLocalKey(e.target.value)} placeholder="sk-…" />
                </label>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className="flex flex-col gap-1">
                    <span className="text-caption font-medium">{uiText("Provedor")}</span>
                    <select className={`${inputClass} h-9 text-caption`} value={apiProvider} disabled={Boolean(busy)} onChange={(e) => setApiProvider(e.target.value as ProviderId)}>
                      {API_PROVIDERS.map((id) => (
                        <option key={id} value={id}>
                          {PROVIDER[id].name}{settingsView?.providers[id]?.configured ? ` (${uiText("conectado")})` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-caption font-medium">{uiText("API key")}</span>
                    <input
                      type="password"
                      className={`${inputClass} h-9 font-mono text-caption`}
                      value={apiKey}
                      disabled={Boolean(busy)}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={activeApiConfigured ? uiText("Já configurada ({0})", [settingsView?.providers[apiProvider]?.hint ?? '••••']) : 'sk-…'}
                    />
                  </label>
                </div>
                {apiProvider !== 'anthropic' && (
                  <label className="flex flex-col gap-1">
                    <span className="text-caption font-medium">{uiText("Modelo (opcional)")}</span>
                    <input className={`${inputClass} h-9 font-mono text-caption`} value={apiModel} disabled={Boolean(busy)} onChange={(e) => setApiModel(e.target.value)} placeholder={uiText("Padrão do provedor")} />
                  </label>
                )}
              </div>
            )}

            <div className="flex justify-end pt-1">
              <Button variant="primary" disabled={Boolean(busy)} icon={busy === 'llm' ? <LoaderCircle size={14} className="animate-spin" /> : <Sparkles size={14} />} onClick={() => void configureAndMapWithLlm()}>
                {busy === 'llm' ? uiText("Gerando diagramas…") : uiText("Configurar e gerar diagramas com IA")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3 rounded-panel border border-line bg-panel-2/30 p-4">
            {agentsLoading ? (
              <p className="flex items-center gap-2 text-caption text-muted">
                <LoaderCircle size={14} className="animate-spin" />
                {uiText("Detectando agentes locais instalados…")}
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {agents.map((agent) => {
                  const active = selectedAgent === agent.id;
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => { setSelectedAgent(agent.id); setError(null); }}
                      className={`flex flex-col gap-1 rounded-control border p-3 text-left transition-colors ${active ? 'border-accent bg-accent-soft/50' : 'border-line bg-panel hover:bg-panel-2'}`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-body font-medium text-ink">{agent.name}</span>
                        <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${agent.installed ? 'bg-(--sk-diff-added)/15 text-(--sk-diff-added)' : 'bg-panel-3 text-muted'}`}>
                          {agent.installed ? (agent.headless ? uiText("CLI pronto") : uiText("Instalado")) : uiText("MCP")}
                        </span>
                      </span>
                      <span className="font-mono text-[11px] text-muted">{agent.configFile}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {currentAgent && (
              <p className="text-caption text-muted">{currentAgent.description}</p>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-1">
              {canRunHeadless && (
                <Button variant="secondary" disabled={Boolean(busy)} onClick={() => void setupSelectedAgent(false)}>
                  {uiText("Só configurar MCP")}
                </Button>
              )}
              <Button
                variant="primary"
                disabled={Boolean(busy) || !currentAgent}
                icon={busy === 'agent-run' || busy === 'agent-setup' ? <LoaderCircle size={14} className="animate-spin" /> : canRunHeadless ? <Play size={14} /> : <Bot size={14} />}
                onClick={() => void setupSelectedAgent(canRunHeadless)}
              >
                {busy === 'agent-run'
                  ? uiText("Executando agente…")
                  : canRunHeadless
                    ? uiText("Configurar e gerar com {0}", [currentAgent?.name ?? selectedAgent])
                    : uiText("Configurar MCP para {0}", [currentAgent?.name ?? selectedAgent])}
              </Button>
            </div>

            {agentOutcome && (
              <div className="flex flex-col gap-2.5 rounded-control border border-line bg-panel p-3 text-caption">
                <div className="flex flex-wrap items-center gap-2">
                  <Check size={14} className="text-(--sk-diff-added)" />
                  <span className="font-medium text-ink">
                    {uiText("MCP configurado")} ({agentOutcome.changed.length ? agentOutcome.changed.join(', ') : uiText("já atualizado")})
                  </span>
                </div>
                <code className="break-all rounded bg-panel-2 px-2 py-1 font-mono text-[11px] text-muted">{agentOutcome.mcpUrl}</code>
                <div className="flex flex-col gap-1">
                  <span className="text-muted">{uiText("Prompt pronto para o agente mapear e formatar a arquitetura:")}</span>
                  <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded bg-panel-2 p-2 font-mono text-[11px] text-ink">{agentOutcome.prompt}</pre>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={copiedPrompt ? <Check size={13} /> : <Copy size={13} />}
                    onClick={() => {
                      void navigator.clipboard.writeText(agentOutcome.prompt).then(() => setCopiedPrompt(true), () => setCopiedPrompt(false));
                    }}
                  >
                    {copiedPrompt ? uiText("Prompt copiado") : uiText("Copiar prompt")}
                  </Button>
                  <Button size="sm" variant="primary" icon={<RefreshCw size={13} />} onClick={() => void finishAndOpenDiagram(undefined, uiText("Workspace recarregado."))}>
                    {uiText("Recarregar diagramas")}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {statusNote && (
          <p role="status" className="flex items-center gap-2 text-caption text-muted">
            <LoaderCircle size={13} className="animate-spin text-accent" />
            {statusNote}
          </p>
        )}

        {error && (
          <p role="alert" className="rounded-control border border-danger/30 bg-danger-soft px-3 py-2 text-caption text-danger">
            <ErrorText text={error} />
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
          <Button
            variant="secondary"
            disabled={Boolean(busy)}
            icon={busy === 'default' ? <LoaderCircle size={14} className="animate-spin" /> : <Wand2 size={14} />}
            onClick={() => void runDefaultDiscovery()}
          >
            {busy === 'default' ? uiText("Mapeando projeto…") : uiText("Gerar no modo default (sem IA)")}
          </Button>
          <Button variant="ghost" disabled={Boolean(busy)} onClick={closeProjectSdk}>
            {uiText("Pular por enquanto")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
