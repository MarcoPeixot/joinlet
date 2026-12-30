import { uiText } from '../i18n';
import { CopyCode } from '../ui/CopyCode';

/** How to get the `joinlet` command on a clean machine; `public/install.sh` installs and updates it. */
export function InstallConnector() {
  return <>
    <p className="text-caption text-muted">{uiText('Instale o Joinlet no computador (macOS ou Linux): abra o Terminal, cole este comando e depois abra um novo terminal. Rodar de novo atualiza.')}</p>
    <CopyCode text={`curl -fsSL ${window.location.origin}/install.sh | sh`} label={uiText('Copiar comando de instalação')} />
    <p className="text-caption text-muted">{uiText('No Windows o conector ainda não é distribuído: use o Chrome ou o Edge para escolher a pasta.')}</p>
  </>;
}
