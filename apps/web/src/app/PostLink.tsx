import { useEffect, useRef, useState } from 'react';
import { openingExample } from '../auth/drafts';
import { registerTranslations, uiText } from '../i18n';
import { errorText } from '../i18n/errors';
import { isBrowserGuest } from '../settings/publicAccess';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { showToast, uiStore } from '../ui/uiStore';
import { workspace } from '../workspace/appWorkspace';
import { isViewOnly, pristineExamples } from '../workspace/boot';
import { navigationIdentity } from '../workspace/navigation';
import { followOtherTab } from '../workspace/otherTab';
import { readPost } from './postDiagram';
import { covering } from './postVisit';

registerTranslations({
  'Adicionar o diagrama do post?': 'Add the diagram from the post?',
  '“{0}” entra em “{1}” como um diagrama novo. O que já está lá não muda.': '“{0}” goes into “{1}” as a new diagram. What is already there does not change.',
  'Adicionar': 'Add',
  'Agora não': 'Not now',
});

type Post = Awaited<ReturnType<typeof readPost>>;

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

/** `?post=<name>`: the diagram of a post, opened as the visitor's own copy. The same link goes back to that copy. */
export function PostLink({ name, onDone }: { name: string; onDone: () => void }) {
  const [offer, setOffer] = useState<Post | null>(null);
  const [adding, setAdding] = useState(false);
  const copyKey = () => `joinlet:post:${navigationIdentity(workspace.storage()!)}:${name}`;
  const finish = () => {
    const url = new URL(location.href);
    url.searchParams.delete('post');
    history.replaceState(null, '', url);
    onDone();
    uncoverAfterTouch();
  };
  const add = async ({ title, snapshot }: Post) => {
    const slug = await workspace.create('diagram', title, snapshot);
    try { localStorage.setItem(copyKey(), slug); } catch { /* The next visit makes another copy. */ }
    await workspace.flush();
  };
  const reopen = async () => {
    let copy: string | null = null;
    try { copy = localStorage.getItem(copyKey()); } catch { /* No copy is known. */ }
    if (!copy || !Object.hasOwn(workspace.store.getState().data!.diagrams, copy)) return false;
    await workspace.openDiagram(copy);
    return true;
  };
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return; // Strict mode runs effects twice.
    started.current = true;
    void (async () => {
      try {
        if (!(await reopen())) {
          if (isViewOnly()) throw new Error(uiText('Este workspace está em modo somente leitura.'));
          const post = await readPost(name);
          // Only the browser's own workspace takes it without asking.
          if (!isBrowserGuest()) { setOffer(post); return; }
          await inTurn(async () => {
            // The link clicked twice: the other tab may have added it since this one read the workspace.
            await workspace.reload();
            if (await reopen()) return;
            // While untouched it is not the person's work, so signing in does not offer to bring it along.
            if (workspace.storage()!.kind === 'indexeddb') await openingExample(() => add(post), pristineExamples());
            else await add(post);
          });
        }
        if (workspace.storage()!.kind === 'indexeddb') followOtherTab(workspace.storage()!);
      } catch (error) { showToast(errorText(error)); }
      finish();
    })();
  }, []);
  if (!offer) return null;
  const confirm = async () => {
    setAdding(true);
    try { await add(offer); } catch (error) { showToast(errorText(error)); }
    finish();
  };
  return (
    <Modal open onClose={finish} label={uiText('Adicionar o diagrama do post?')} width={440}>
      <div className="flex flex-col gap-4 p-5">
        <p className="text-body leading-relaxed">{uiText('“{0}” entra em “{1}” como um diagrama novo. O que já está lá não muda.', [offer.title, workspace.store.getState().data!.manifest.name])}</p>
        <div className="flex justify-end gap-2">
          <Button disabled={adding} onClick={finish}>{uiText('Agora não')}</Button>
          <Button variant="primary" disabled={adding} onClick={() => void confirm()}>{uiText('Adicionar')}</Button>
        </div>
      </div>
    </Modal>
  );
}
