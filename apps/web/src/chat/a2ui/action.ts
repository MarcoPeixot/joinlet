/** What the app needs of an A2UI action payload (the renderer's has more; none of it reaches the model). */
export interface A2uiAction { name: string; context?: Record<string, unknown>; userMessage?: unknown }

const MAX_CONTEXT = 4_000;

/**
 * A click on a button the model drew, as the next turn of the conversation: the sentence the interface gave (or the
 * action's name), then `[ação: nome] {contexto}`, which the system prompt says is the person's own choice, as data.
 * A context too big to send is left out (the name still goes); the whole message stays under the server's per-message limit.
 */
export function actionMessage(action: A2uiAction): string {
  const name = action.name.replace(/[\r\n\]]/g, ' ').trim().slice(0, 80) || 'ação';
  const said = typeof action.userMessage === 'string' ? action.userMessage.trim().slice(0, 300) : '';
  let context = '';
  try {
    const json = action.context && Object.keys(action.context).length ? JSON.stringify(action.context) : '';
    context = json.length <= MAX_CONTEXT ? json : '';
  } catch {
    // A value JSON cannot hold (a cycle, a BigInt): the name alone still tells the model what happened.
  }
  return `${said || name}\n\n[ação: ${name}]${context ? ` ${context}` : ''}`;
}
