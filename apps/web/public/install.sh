#!/bin/sh
# Installs or updates the Joinlet connector (macOS and Linux) from the GitHub release, checking its SHA-256.
#   curl -fsSL https://app.joinlet.co/install.sh | sh
# A specific version: curl -fsSL https://app.joinlet.co/install.sh | JOINLET_VERSION=v0.1.0 sh
# JOINLET_RELEASES_URL, JOINLET_HOME and JOINLET_BIN override the source and the destination;
# JOINLET_STALL_SECONDS, how long a download may stand still (30); JOINLET_WAIT_SECONDS, how long to
# wait for a version that is still being published (60).
set -eu

# Portuguese or English, by the terminal's language.
say() {
  case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in
    pt*) printf '%s\n' "$1" ;;
    *) printf '%s\n' "$2" ;;
  esac
}
die() { say "$1" "$2" >&2; exit 1; }
# A connection that stops moving (under 1 KB/s for that long) ends with curl's status 28 instead of hanging.
fetch() { curl -fsSL --retry 2 --connect-timeout 20 --speed-limit 1024 --speed-time "${JOINLET_STALL_SECONDS:-30}" "$@"; }
stalled() { die 'O download parou de andar. Confira a internet e rode o comando de novo.' 'The download stopped moving. Check your connection and run the command again.'; }
# A value as one shell word, whatever it contains (spaces, apostrophes).
quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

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
  pid= tty_state=
  trap 'stop_check; rm -rf "$work"' EXIT
  trap "trap '' HUP INT TERM; exit 130" HUP INT TERM

  asset=joinlet-$os-$arch.tar.gz
  version= waited=0
  # A new site is online a little before its release: wait up to a minute before giving up.
  while :; do
    if [ -n "${JOINLET_VERSION:-}" ]; then
      printf '%s' "$JOINLET_VERSION" | grep -qx 'v[0-9][0-9A-Za-z._-]*' || die 'JOINLET_VERSION deve ser como v1.2.3.' 'JOINLET_VERSION must look like v1.2.3.'
      tags=$JOINLET_VERSION
    else
      feed=$(fetch "$releases.atom" 2>/dev/null) || {
        [ "$?" -ne 28 ] || stalled
        die 'Não foi possível consultar as versões no GitHub. Confira a internet e rode o comando de novo.' \
          'Could not read the releases on GitHub. Check your connection and run the command again.'
      }
      # Newest first; prereleases count. A release still without packages is skipped.
      tags=$(printf '%s\n' "$feed" | grep -o 'releases/tag/v[0-9A-Za-z._-]*' | sed 's#.*/##' | head -n 10)
    fi
    for tag in $tags; do
      if fetch -o "$work/$asset.sha256" "$releases/download/$tag/$asset.sha256" 2>/dev/null; then version=$tag; break
      else [ "$?" -ne 28 ] || stalled # not "this release has no package": never fall back to an older one
      fi
    done
    [ -z "$version" ] && [ "$waited" -lt "${JOINLET_WAIT_SECONDS:-60}" ] || break
    [ "$waited" -ne 0 ] || say 'A versão está sendo publicada. Tentando de novo por até um minuto…' \
      'The version is being published. Trying again for up to a minute…'
    sleep 5
    waited=$((waited + 5))
  done
  [ -n "$version" ] || die "Não encontrei o pacote para este computador${JOINLET_VERSION:+ na versão $JOINLET_VERSION}. Tente de novo em alguns minutos." \
    "No package for this computer was found${JOINLET_VERSION:+ in version $JOINLET_VERSION}. Try again in a few minutes."

  expected=$(cut -d ' ' -f 1 <"$work/$asset.sha256")
  target=$home/$version-$(printf '%s' "$expected" | cut -c 1-12)
  if [ ! -x "$target/joinlet" ]; then
    say "Baixando o Joinlet ${version}…" "Downloading Joinlet ${version}…"
    fetch -o "$work/$asset" "$releases/download/$version/$asset" || {
      [ "$?" -ne 28 ] || stalled
      die 'O download falhou. Rode o comando de novo.' 'The download failed. Run the command again.'
    }
    # From stdin: with a backslash in the path, sha256sum prefixes its output with one.
    actual=$($hasher <"$work/$asset" | cut -d ' ' -f 1)
    [ "$actual" = "$expected" ] || die 'O arquivo baixado não confere com a verificação de integridade; nada foi instalado. Rode o comando de novo.' \
      'The downloaded file failed the integrity check; nothing was installed. Run the command again.'
    mkdir "$work/app"
    tar -xzf "$work/$asset" -C "$work/app" --strip-components=1 || die 'Não foi possível extrair o pacote. Confira o espaço em disco e rode o comando de novo.' \
      'Could not extract the package. Check the free disk space and run the command again.'
    "$work/app/joinlet" --help >/dev/null 2>&1 || die 'O Joinlet não roda neste sistema (Linux precisa de glibc; Alpine não é atendido). Nada foi alterado.' \
      'Joinlet does not run on this system (Linux needs glibc; Alpine is not supported). Nothing was changed.'
    if [ -e "$target" ] && [ ! -f "$target/.joinlet-installer" ]; then
      die "\"$target\" já existe e não foi criada por este instalador. Mova-a e rode o comando de novo." \
        "\"$target\" exists and was not created by this installer. Move it and run the command again."
    fi
    : >"$work/app/.joinlet-installer"
    rm -rf "$target"
    mv "$work/app" "$target"
  fi

  # A wrapper, not a symlink: the program finds its files next to its own executable.
  previous=$(sed -n 's/^# joinlet-version: //p' "$bin/joinlet" 2>/dev/null || true)
  printf '#!/bin/sh\n# joinlet-installer\n# joinlet-version: %s\nexec %s "$@"\n' "${target##*/}" "$(quote "$target/joinlet")" >"$work/wrapper"
  chmod 755 "$work/wrapper"
  mv -f "$work/wrapper" "$bin/joinlet"
  # Only folders this installer marked are removed. The previous version stays: a `joinlet connect`
  # still running reads its files from there.
  if [ -n "$previous" ] && [ "$previous" != "${target##*/}" ]; then
    for old in "$home"/v*; do
      if [ -f "$old/.joinlet-installer" ] && [ "$old" != "$target" ] && [ "${old##*/}" != "$previous" ]; then rm -rf "$old"; fi
    done
  fi

  "$bin/joinlet" --help >/dev/null 2>&1 || die "O Joinlet foi copiado, mas \"$bin/joinlet\" não abre. Rode o comando de novo." \
    "Joinlet was copied, but \"$bin/joinlet\" does not start. Run the command again."
  # PATH first: the check below runs the person's shell settings, which can take long or never finish.
  add_to_path
  say 'Conferindo se um terminal novo encontra o comando "joinlet" (até 10 segundos)…' \
    'Checking that a new terminal finds the "joinlet" command (up to 10 seconds)…'
  found=0
  opens_in_new_terminal || found=$?
  say "Joinlet $version instalado em $bin/joinlet." "Joinlet $version installed at $bin/joinlet."
  # Installed either way: only say how to run it when the check could not confirm the short name.
  if [ "$found" -ne 0 ]; then
    if [ "$found" -eq 1 ]; then
      say 'Um terminal novo ainda não encontra o comando "joinlet".' 'A new terminal still does not find the "joinlet" command.'
    else
      say 'Não foi possível conferir se um terminal novo encontra o comando "joinlet".' 'Could not check that a new terminal finds the "joinlet" command.'
    fi
    say "Se \"joinlet\" não for encontrado, rode, na pasta do projeto: $(quote "$bin/joinlet") connect" \
      "If \"joinlet\" is not found, run this in your project folder: $(quote "$bin/joinlet") connect"
    case "${SHELL:-}" in
      */fish) say "Para usar só \"joinlet\" no fish, rode uma vez: fish_add_path $(fish_quote "$bin")" \
        "To use just \"joinlet\" in fish, run once: fish_add_path $(fish_quote "$bin")" ;;
    esac
    return 0
  fi
  case ":$PATH:" in
    *":$bin:"*) say 'Agora, na pasta do projeto, rode: joinlet connect' 'Now run in your project folder: joinlet connect' ;;
    *) say "Abra um novo terminal (ou rode: export PATH=$(quote "$bin"):\"\$PATH\") e, na pasta do projeto, rode: joinlet connect" \
      "Open a new terminal (or run: export PATH=$(quote "$bin"):\"\$PATH\") and then, in your project folder, run: joinlet connect" ;;
  esac
}

# What a terminal opened from now on would find: macOS opens login shells, Linux terminals interactive ones.
# 0: found. 1: the shell started and did not find it. 2: could not tell.
opens_in_new_terminal() {
  shell=${SHELL:-/bin/sh}
  [ -x "$shell" ] || shell=/bin/sh
  # +m: no job control, so an interactive shell never takes the terminal away from this script.
  monitor=+m
  if [ "$os" = darwin ]; then flags=-lic; else flags=-ic; fi
  case "$shell" in
    */zsh|*/bash) ;;
    */fish) monitor= ;;
    *) monitor= flags=-lc ;;
  esac
  # To a file, not a pipe (a process left behind by the shell settings would hold a pipe open), and
  # in the background, so settings that wait for typing or start tmux are stopped after a few seconds.
  # The settings may turn echo off (a password question) and be stopped before turning it back on.
  tty_state=$(stty -g 2>/dev/null </dev/tty) || tty_state=
  # In a session of its own where setsid exists (Linux): an interactive bash otherwise takes the terminal
  # over even with +m, so Ctrl-C would miss this script and the echo could not be restored.
  session=
  if command -v setsid >/dev/null 2>&1; then session=setsid; fi
  $session env PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin "$shell" $monitor "$flags" 'command -v joinlet; echo joinlet-checked' \
    </dev/null >"$work/check" 2>/dev/null &
  pid=$!
  waited=0
  # Fifths of a second: about 8 seconds, and no visible wait when the shell is quick.
  while kill -0 "$pid" 2>/dev/null && [ "$waited" -lt 40 ]; do
    if sleep 0.2 2>/dev/null; then waited=$((waited + 1)); else sleep 1; waited=$((waited + 5)); fi
  done
  stop_check
  grep -qx joinlet-checked "$work/check" || return 2
  grep -qF "$bin/joinlet" "$work/check"
}

stop_check() {
  [ -n "${pid:-}" ] || return 0
  # Children too: one left reading the terminal would take what the person types next. The shell is
  # paused first, so it cannot carry on (and look finished) when its child dies.
  if kill -0 "$pid" 2>/dev/null; then
    kill -STOP "$pid" 2>/dev/null || true
    pkill -9 -P "$pid" 2>/dev/null || true
    kill -9 "$pid" 2>/dev/null || true
  fi
  wait "$pid" 2>/dev/null || true
  pid=
  # Only when it changed: setting it from a background job would stop the installer.
  if [ -n "$tty_state" ] && [ "$(stty -g 2>/dev/null </dev/tty)" != "$tty_state" ]; then
    stty "$tty_state" 2>/dev/null </dev/tty || true
  fi
}

# fish has its own quoting: only \ and ' are special between single quotes.
fish_quote() { printf "'%s'" "$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/'\''/\\'\''/g')"; }

add_to_path() {
  line="export PATH=$(quote "$bin"):\"\$PATH\" # joinlet-installer"
  case "${SHELL:-}" in
    */zsh) append "${ZDOTDIR:-$HOME}/.zshrc" ;;
    # A login shell (macOS) reads .bash_profile or .profile; a terminal on Linux reads .bashrc.
    */bash)
      append "$HOME/.bashrc"
      if [ -f "$HOME/.bash_profile" ]; then append "$HOME/.bash_profile"; else append "$HOME/.profile"; fi ;;
    */fish)
      # A file of our own in conf.d, which every fish reads.
      conf=${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d
      if [ ! -e "$conf/joinlet.fish" ] || grep -q '^# joinlet-installer$' "$conf/joinlet.fish" 2>/dev/null; then
        dir=$(fish_quote "$bin")
        { mkdir -p "$conf" && printf '# joinlet-installer\ncontains -- %s $PATH; or set -gx PATH %s $PATH\n' "$dir" "$dir" >"$conf/joinlet.fish"; } 2>/dev/null || true
      fi ;;
    *) append "$HOME/.profile" ;;
  esac
}

# A file that cannot be written is reported by the check that follows.
append() {
  grep -qF "$line" "$1" 2>/dev/null || { printf '\n%s\n' "$line" >>"$1"; } 2>/dev/null || true
}

main
