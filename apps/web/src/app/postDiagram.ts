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

/** The title the file brings, as outside text: one short line, no HTML, nothing invisible. Otherwise the name in the link. */
function titleOf(own: unknown, name: string): string {
  const title = typeof own === 'string' ? own.trim() : '';
  if (title && title.length <= 120 && !/[<>\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(title)) return title;
  const words = name.replaceAll('-', ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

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
  let own: unknown;
  try {
    const { title, ...diagram } = JSON.parse(text);
    [own, text] = [title, JSON.stringify(diagram)];
  } catch { /* Not JSON: the panel's parser refuses it below. */ }
  const plan = planTextEdit(emptyModel(), { nodes: {}, edges: {} }, text);
  if (plan.kind !== 'apply' || !plan.next.order.length) throw new Error(uiText('O diagrama deste link não existe ou está com defeito.'));
  const nodes = await autoLayout(plan.next).catch(() => plan.positions);
  return { title: titleOf(own, name), snapshot: { model: plan.next, layout: { nodes, edges: {} } } };
}
