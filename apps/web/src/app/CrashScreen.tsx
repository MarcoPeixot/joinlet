import { Suspense, useEffect, useRef, useState } from 'react';
import { closeEverything } from '../editor/session';
import { uiText } from '../i18n';
import { DETAIL } from '../i18n/errors';
import { Button } from '../ui/Button';
import { ChunkBoundary } from '../ui/ChunkBoundary';
import { ErrorText } from '../ui/ErrorText';
import { useWorkspace } from '../workspace/appWorkspace';
import { exportZip, ownsProjects } from '../workspace/boot';
import { showProjects, useCatalog } from '../workspace/catalog';
import { readPlace, writePlace } from '../workspace/place';
import { ProjectsView } from './AppShell';
import { BootFrame } from './BootScreen';

/** In place of a blank page when an error no panel contained stops the app: how to go on, and the work to take along. */
export function CrashScreen({ error }: { error: unknown }) {
  const open = useWorkspace((s) => s.data !== null);
  const listing = useCatalog((s) => s.open);
  // The second time in this tab, opening what was open would only bring the error back.
  const [again] = useState(() => readPlace('stopped') !== null);
  const [zipping, setZipping] = useState(false);
  const listed = useRef(false);
  useEffect(() => writePlace('stopped', true), []);
  useEffect(() => {
    if (listing) listed.current = true;
    // The project chosen in the list, or the same one, opens in a clean page.
    else if (listed.current) location.reload();
  }, [listing]);
  if (listing) return <ChunkBoundary fill><Suspense fallback={null}><ProjectsView /></Suspense></ChunkBoundary>;
  return (
    <BootFrame>
      <div role="alert" className="sk-float flex flex-col items-center gap-4 rounded-[18px] p-6">
        <p><ErrorText text={(again
          ? uiText("O Joinlet parou de novo. Ao recarregar, ele abre com as abas fechadas, e você escolhe o que abrir.")
          : uiText("O Joinlet parou por causa de um erro. Recarregue para continuar de onde estava.")) + DETAIL + String(error)} /></p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="primary" onClick={() => { if (again) closeEverything(); location.reload(); }}>{uiText("Recarregar")}</Button>
          {open && <Button disabled={zipping} onClick={() => { setZipping(true); void exportZip().finally(() => setZipping(false)); }}>{zipping ? uiText("Preparando o .zip…") : uiText("Baixar meu trabalho (.zip)")}</Button>}
          {open && again && ownsProjects() && <Button onClick={showProjects}>{uiText("Meus projetos")}</Button>}
        </div>
      </div>
    </BootFrame>
  );
}
