import { useState } from 'react';
import type { ReactNode } from 'react';
import { openingExample } from '../auth/drafts';
import { tabsSettled } from '../editor/session';
import { registerTranslations, uiText } from '../i18n';
import { errorText } from '../i18n/errors';
import { isBrowserGuest } from '../settings/publicAccess';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { showToast, uiStore } from '../ui/uiStore';
import { workspace } from '../workspace/appWorkspace';
import { isViewOnly, pristineExamples } from '../workspace/boot';
import { navigationIdentity } from '../workspace/navigation';
import { readPost } from './postDiagram';
import { covering } from './postVisit';

registerTranslations({
  'Adicionar o diagrama do post?': 'Add the diagram from the post?',
  '“{0}” entra em “{1}” como um diagrama novo. O que já está lá não muda.': '“{0}” goes into “{1}” as a new diagram. What is already there does not change.',
  'Adicionar': 'Add',
  'Agora não': 'Not now',
});

/** One tab of this browser at a time. A tab that got stuck holds the others for 5 s at most; a browser without locks does not wait. */
async function inTurn(run: () => Promise<void>): Promise<void> {
  let mine = false;
  try { await navigator.locks.request('joinlet:post', { signal: AbortSignal.timeout(5000) }, () => { mine = true; return run(); }); }
  catch (error) {
    if (mine) throw error;
    await run();
  }
}

/**
 * Whoever came for the diagram sees it whole first: what would cover it waits for the first touch or key after it opened,
 * and for the notice on screen by then (a link to no diagram) to have had its time.
 */
function uncoverAfterTouch(): void {
  const touch = new AbortController();
  for (const type of ['pointerup', 'keydown']) addEventListener(type, () => {
    touch.abort();
    const free = () => { if (uiStore.getState().toast === null) { stop(); covering.splice(0).forEach((show) => show()); } };
    const stop = uiStore.subscribe(free);
    free();
  }, { signal: touch.signal });
}

/**
 * `?post=<name>`: the diagram of a post, opened as the visitor's own copy. The same link goes back to that copy.
 * In an account nothing is added before the person says yes: returns what asks them, and `onDone` comes after the answer.
 */
export async function openPost(name: string, onDone: () => void): Promise<ReactNode> {
  const copyKey = () => `joinlet:post:${navigationIdentity(workspace.storage()!)}:${name}`;
  const finish = () => {
    const url = new URL(location.href);
    url.searchParams.delete('post');
    history.replaceState(null, '', url);
    uncoverAfterTouch();
  };
  const reopen = async () => {
    let copy: string | null = null;
    try { copy = localStorage.getItem(copyKey()); } catch { /* No copy is known. */ }
    if (!copy || !Object.hasOwn(workspace.store.getState().data!.diagrams, copy)) return false;
    await workspace.openDiagram(copy);
    return true;
  };
  try {
    await tabsSettled(); // The ones of last time come back first: one of them would take the screen from this diagram.
    if (!(await reopen())) {
      if (isViewOnly()) throw new Error(uiText('Este workspace está em modo somente leitura.'));
      const { title, snapshot } = await readPost(name);
      const add = async () => {
        const slug = await workspace.create('diagram', title, snapshot);
        try { localStorage.setItem(copyKey(), slug); } catch { /* The next visit makes another copy. */ }
        await workspace.flush();
      };
      // Only the browser's own workspace takes it without asking.
      if (!isBrowserGuest()) return <Offer title={title} add={add} onClose={() => { finish(); onDone(); }} />;
      await inTurn(async () => {
        // The link clicked twice: the other tab may have added it since this one read the workspace.
        await workspace.reload();
        if (await reopen()) return;
        // While untouched it is not the person's work, so signing in does not offer to bring it along.
        if (workspace.storage()!.kind === 'indexeddb') await openingExample(add, pristineExamples());
        else await add();
      });
    }
  } catch (error) { showToast(errorText(error)); }
  finish();
  return null;
}

function Offer({ title, add, onClose }: { title: string; add: () => Promise<void>; onClose: () => void }) {
  const [adding, setAdding] = useState(false);
  const confirm = async () => {
    setAdding(true);
    try { await add(); } catch (error) { showToast(errorText(error)); }
    onClose();
  };
  return (
    <Modal open onClose={onClose} label={uiText('Adicionar o diagrama do post?')} width={440}>
      <div className="flex flex-col gap-4 p-5">
        <p className="text-body leading-relaxed">{uiText('“{0}” entra em “{1}” como um diagrama novo. O que já está lá não muda.', [title, workspace.store.getState().data!.manifest.name])}</p>
        <div className="flex justify-end gap-2">
          <Button disabled={adding} onClick={onClose}>{uiText('Agora não')}</Button>
          <Button variant="primary" disabled={adding} onClick={() => void confirm()}>{uiText('Adicionar')}</Button>
        </div>
      </div>
    </Modal>
  );
}
