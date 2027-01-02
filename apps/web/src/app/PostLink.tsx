import { useEffect, useRef, useState } from 'react';
import { openingExample } from '../auth/drafts';
import { registerTranslations, uiText } from '../i18n';
import { errorText } from '../i18n/errors';
import { isBrowserGuest } from '../settings/publicAccess';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { requestFit, showToast } from '../ui/uiStore';
import { workspace } from '../workspace/appWorkspace';
import { isViewOnly, pristineExamples } from '../workspace/boot';
import { navigationIdentity } from '../workspace/navigation';
import { readPost } from './postDiagram';

registerTranslations({
  'Adicionar o diagrama do post?': 'Add the diagram from the post?',
  '“{0}” entra em “{1}” como um diagrama novo. O que já está lá não muda.': '“{0}” goes into “{1}” as a new diagram. What is already there does not change.',
  'Adicionar': 'Add',
  'Agora não': 'Not now',
});

type Post = Awaited<ReturnType<typeof readPost>>;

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
  };
  const add = async ({ title, snapshot }: Post) => {
    const slug = await workspace.create('diagram', title, snapshot);
    try { localStorage.setItem(copyKey(), slug); } catch { /* The next visit makes another copy. */ }
    requestFit();
    await workspace.flush();
  };
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return; // Strict mode runs effects twice.
    started.current = true;
    void (async () => {
      try {
        let copy: string | null = null;
        try { copy = localStorage.getItem(copyKey()); } catch { /* No copy is known. */ }
        if (copy && Object.hasOwn(workspace.store.getState().data!.diagrams, copy)) {
          await workspace.openDiagram(copy);
          requestFit();
        } else {
          if (isViewOnly()) throw new Error(uiText('Este workspace está em modo somente leitura.'));
          const post = await readPost(name);
          // Only the browser's own workspace takes it without asking.
          if (!isBrowserGuest()) { setOffer(post); return; }
          // While untouched it is not the person's work, so signing in does not offer to bring it along.
          if (workspace.storage()!.kind === 'indexeddb') await openingExample(() => add(post), pristineExamples());
          else await add(post);
        }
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
