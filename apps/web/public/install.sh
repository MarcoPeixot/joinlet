#!/bin/sh
# Installs or updates the Joinlet connector (macOS and Linux) from the GitHub release, checking its SHA-256.
#   curl -fsSL https://app.joinlet.co/install.sh | sh
# JOINLET_RELEASES_URL, JOINLET_HOME and JOINLET_BIN override the source and the destination.
set -eu

# Portuguese or English, by the terminal's language.
say() {
  case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in
    pt*) printf '%s\n' "$1" ;;
    *) printf '%s\n' "$2" ;;
  esac
}
die() { say "$1" "$2" >&2; exit 1; }
fetch() { curl -fsSL --retry 2 --connect-timeout 20 "$@"; }

# Everything runs from main, so a download cut in half installs nothing.
main() {
  releases=${JOINLET_RELEASES_URL:-https://github.com/MarcoPeixot/joinlet/releases}
  home=${JOINLET_HOME:-$HOME/.local/share/joinlet}
  bin=${JOINLET_BIN:-$HOME/.local/bin}

  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) die 'Este instalador atende macOS e Linux. Em outro sistema, use o Chrome ou o Edge para escolher a pasta do projeto.' \
         'This installer covers macOS and Linux. On other systems, use Chrome or Edge to choose the project folder.' ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) arch=arm64 ;;
    x86_64|amd64) arch=x64 ;;
    *) die "Não há pacote do Joinlet para este processador ($(uname -m))." "There is no Joinlet package for this processor ($(uname -m))." ;;
  esac
  for tool in curl tar; do
    command -v "$tool" >/dev/null 2>&1 || die "Instale o $tool e rode o comando de novo." "Install $tool and run the command again."
  done
  if command -v sha256sum >/dev/null 2>&1; then hasher=sha256sum
  elif command -v shasum >/dev/null 2>&1; then hasher='shasum -a 256'
  else die 'Instale o sha256sum (ou shasum) e rode o comando de novo.' 'Install sha256sum (or shasum) and run the command again.'
  fi
  if [ -e "$bin/joinlet" ] && ! grep -q '^# joinlet-installer$' "$bin/joinlet" 2>/dev/null; then
    die "Já existe outro \"$bin/joinlet\", que este instalador não criou. Mova-o e rode o comando de novo." \
      "There is another \"$bin/joinlet\" that this installer did not create. Move it and run the command again."
  fi

  mkdir -p "$home" "$bin"
  work=$(mktemp -d "$home/.download.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  trap 'exit 130' INT TERM

  asset=joinlet-$os-$arch.tar.gz
  feed=$(fetch "$releases.atom" 2>/dev/null) || die 'Não foi possível consultar as versões no GitHub. Confira a internet e rode o comando de novo.' \
    'Could not read the releases on GitHub. Check your connection and run the command again.'
  # Newest first; prereleases count. A release still without packages is skipped.
  version=
  for tag in $(printf '%s\n' "$feed" | grep -o 'releases/tag/v[0-9A-Za-z._-]*' | sed 's#.*/##' | head -n 10); do
    if fetch -o "$work/$asset.sha256" "$releases/download/$tag/$asset.sha256" 2>/dev/null; then version=$tag; break; fi
  done
  [ -n "$version" ] || die 'Nenhuma versão publicada tem o pacote para este computador. Tente de novo em alguns minutos.' \
    'No published release has the package for this computer yet. Try again in a few minutes.'

  expected=$(cut -d ' ' -f 1 <"$work/$asset.sha256")
  target=$home/$version-$(printf '%s' "$expected" | cut -c 1-12)
  if [ ! -x "$target/joinlet" ]; then
    say "Baixando o Joinlet ${version}…" "Downloading Joinlet ${version}…"
    fetch -o "$work/$asset" "$releases/download/$version/$asset" || die 'O download falhou. Rode o comando de novo.' 'The download failed. Run the command again.'
    actual=$($hasher "$work/$asset" | cut -d ' ' -f 1)
    [ "$actual" = "$expected" ] || die 'O arquivo baixado não confere com a verificação de integridade; nada foi instalado. Rode o comando de novo.' \
      'The downloaded file failed the integrity check; nothing was installed. Run the command again.'
    mkdir "$work/app"
    tar -xzf "$work/$asset" -C "$work/app" --strip-components=1 || die 'Não foi possível extrair o pacote. Confira o espaço em disco e rode o comando de novo.' \
      'Could not extract the package. Check the free disk space and run the command again.'
    "$work/app/joinlet" --help >/dev/null 2>&1 || die 'O Joinlet não roda neste sistema (Linux precisa de glibc; Alpine não é atendido). Nada foi alterado.' \
      'Joinlet does not run on this system (Linux needs glibc; Alpine is not supported). Nothing was changed.'
    rm -rf "$target"
    mv "$work/app" "$target"
  fi

  # A wrapper, not a symlink: the program finds its files next to its own executable.
  previous=$(sed -n "s#^exec '\(.*\)/joinlet' .*#\1#p" "$bin/joinlet" 2>/dev/null || true)
  printf '#!/bin/sh\n# joinlet-installer\nexec '\''%s/joinlet'\'' "$@"\n' "$target" >"$work/wrapper"
  chmod 755 "$work/wrapper"
  mv -f "$work/wrapper" "$bin/joinlet"
  # Keep the previous version: a `joinlet connect` still running reads its files from there.
  if [ "$previous" != "$target" ]; then
    for old in "$home"/v*; do
      [ "$old" = "$target" ] || [ "$old" = "$previous" ] || rm -rf "$old"
    done
  fi

  say "Joinlet $version instalado em $bin/joinlet." "Joinlet $version installed at $bin/joinlet."
  case ":$PATH:" in
    *":$bin:"*) say 'Agora, na pasta do projeto, rode: joinlet connect' 'Now run in your project folder: joinlet connect' ;;
    *) add_to_path ;;
  esac
}

add_to_path() {
  line="export PATH=\"$bin:\$PATH\" # joinlet-installer"
  case "${SHELL:-}" in
    */zsh) files=${ZDOTDIR:-$HOME}/.zshrc ;;
    # A login shell (macOS) reads .bash_profile or .profile; a terminal on Linux reads .bashrc.
    */bash) files="$HOME/.bashrc $([ -f "$HOME/.bash_profile" ] && echo "$HOME/.bash_profile" || echo "$HOME/.profile")" ;;
    */fish) files= ;;
    *) files=$HOME/.profile ;;
  esac
  if [ -z "$files" ]; then
    say "Adicione $bin ao PATH: fish_add_path $bin" "Add $bin to your PATH: fish_add_path $bin"
    return
  fi
  for file in $files; do
    grep -qF "$line" "$file" 2>/dev/null || printf '\n%s\n' "$line" >>"$file" || true
  done
  say "Abra um novo terminal (ou rode: export PATH=\"$bin:\$PATH\") e, na pasta do projeto, rode: joinlet connect" \
    "Open a new terminal (or run: export PATH=\"$bin:\$PATH\") and then, in your project folder, run: joinlet connect"
}

main
