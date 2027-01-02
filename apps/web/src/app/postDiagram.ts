import { emptyModel } from '@strukt/core';
import { autoLayout } from '@strukt/layout';
import type { DiagramSnapshot } from '@strukt/workspace';
import { planTextEdit } from '../code/sync';
import { registerTranslations, uiText } from '../i18n';

registerTranslations({
  'O diagrama deste link não existe ou está com defeito.': 'The diagram in this link does not exist or is damaged.',
  'Não foi possível baixar o diagrama deste link. Abra o link de novo.': 'The diagram in this link could not be downloaded. Open the link again.',
});

/** Up to 50 characters, which keeps https://app.joinlet.co/?post=<name> under 80. */
const NAME = /^[a-z0-9-]{1,50}$/;

/** The diagram of a post: `/posts/<name>.json`, only from our own address, held to what the code panel accepts. */
export async function readPost(name: string): Promise<{ title: string; snapshot: DiagramSnapshot }> {
  let text = '';
  if (NAME.test(name)) {
    try {
      const response = await fetch(`/posts/${name}.json`, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
      if (response.status >= 500) throw new Error(String(response.status));
      if (response.ok) text = await response.text();
    } catch { throw new Error(uiText('Não foi possível baixar o diagrama deste link. Abra o link de novo.')); }
  }
  const plan = planTextEdit(emptyModel(), { nodes: {}, edges: {} }, text);
  if (plan.kind !== 'apply' || !plan.next.order.length) throw new Error(uiText('O diagrama deste link não existe ou está com defeito.'));
  const nodes = await autoLayout(plan.next).catch(() => plan.positions);
  const words = name.replaceAll('-', ' ').trim();
  return { title: words.charAt(0).toUpperCase() + words.slice(1), snapshot: { model: plan.next, layout: { nodes, edges: {} } } };
}
