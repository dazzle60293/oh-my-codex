#!/usr/bin/env bash
# Install the oh-my-codex VS Code extension. Run it on the machine that owns the workspace
# (inside WSL, or on the SSH host), not on the client.
#
#   ./install.sh [options]
#
# Run from a checkout, it builds (build.sh) and installs. Run from anywhere else, for example a
# copy of this one file, it first clones the repository, then builds and installs.
#
#   --repo URL      repository to clone       (default: https://github.com/dazzle60293/oh-my-codex.git)
#   --ref NAME      branch or tag to use      (default: main)
#   --dir DIR       where to keep the clone   (default: ~/.local/share/oh-my-codex)
#   --update        pull the latest into an existing clone before building
#   --vsix FILE     install this vsix; no clone, no build
#   --rebuild       build even if a vsix for this version exists
#   --keep-legacy   do not remove the older local-dev.codex-sessions build
#   --dry-run       print what would happen
set -euo pipefail

ID=dazzle60293.codex-sessions
LEGACY=local-dev.codex-sessions
REPO=https://github.com/dazzle60293/oh-my-codex.git
REF=main
DIR=${XDG_DATA_HOME:-$HOME/.local/share}/oh-my-codex
dry=0 keep=0 rebuild=0 update=0 vsix=

while [ $# -gt 0 ]; do
  case $1 in
    --repo) shift; REPO=${1:?--repo needs a URL} ;;
    --ref) shift; REF=${1:?--ref needs a name} ;;
    --dir) shift; DIR=${1:?--dir needs a path} ;;
    --update) update=1 ;;
    --vsix) shift; vsix=${1:?--vsix needs a file} ;;
    --rebuild) rebuild=1 ;;
    --keep-legacy) keep=1 ;;
    --dry-run) dry=1 ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

say() { printf '==> %s\n' "$*"; }
run() { if [ $dry = 1 ]; then printf '[dry-run] %s\n' "$*"; else "$@"; fi; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# 1. the VS Code CLI (a remote server only ships a remote-cli `code`; macOS has an app-bundle one)
find_code() {
  command -v code && return
  local c
  for c in "$HOME"/.vscode-server/bin/*/bin/remote-cli/code "$HOME"/.vscode-server/cli/servers/*/server/bin/remote-cli/code \
           "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
           "$HOME/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
           "/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code"; do
    [ -x "$c" ] && { echo "$c"; return; }
  done
  return 1
}
CODE=$(find_code) || die "VS Code CLI not found. Open a VS Code terminal on this host, or put 'code' on PATH (macOS: Command Palette > 'Shell Command: Install code command in PATH')."
say "VS Code CLI: $CODE"

# 2. Codex CLI: needed at run time, not to install
if command -v codex >/dev/null; then
  say "codex: $(command -v codex) ($(codex --version 2>&1 | head -1))"
else
  echo "warning: 'codex' not on PATH. Install it and run 'codex login'. If VS Code cannot find it, set" >&2
  echo "         codexSessions.executable to its absolute path (no arguments, no quotes)." >&2
fi

# 3. get a vsix: the one given, or build one from a checkout (this one, or a fresh clone)
if [ -z "$vsix" ]; then
  here=
  src=${BASH_SOURCE[0]:-}
  if [ -n "$src" ] && [ -f "$src" ]; then
    d=$(cd "$(dirname "$src")" && pwd)
    if [ -f "$d/package.json" ] && [ -f "$d/build.sh" ] && grep -q '"name": "codex-sessions"' "$d/package.json"; then here=$d; fi
  fi

  if [ -z "$here" ]; then
    command -v git >/dev/null || die "git is required to fetch the repository."
    if [ -d "$DIR/.git" ]; then
      say "using existing clone: $DIR"
      if [ $update = 1 ]; then
        run git -C "$DIR" fetch --quiet origin "$REF"
        run git -C "$DIR" checkout --quiet "$REF"
        run git -C "$DIR" merge --ff-only --quiet "origin/$REF" || run git -C "$DIR" merge --ff-only --quiet FETCH_HEAD
      fi
    else
      say "cloning $REPO ($REF) into $DIR"
      run mkdir -p "$(dirname "$DIR")"
      if ! run git clone --quiet --depth 1 --branch "$REF" "$REPO" "$DIR"; then
        case $REPO in
          git@github.com:*) alt=https://github.com/${REPO#git@github.com:} ;;
          *) alt= ;;
        esac
        [ -n "$alt" ] || die "clone failed: $REPO"
        say "ssh clone failed; trying $alt"
        run git clone --quiet --depth 1 --branch "$REF" "$alt" "$DIR" || die "clone failed. A private repository needs a working ssh key or a credential helper."
      fi
    fi
    here=$DIR
  else
    say "using checkout: $here"
  fi

  if [ ! -f "$here/package.json" ]; then
    # dry run with nothing cloned yet
    say "(dry run) would build $here/build.sh and install the result"
    exit 0
  fi
  version=$(sed -n 's/.*"version": "\(.*\)".*/\1/p' "$here/package.json" | head -1)
  vsix=$here/oh-my-codex-$version.vsix
  if [ ! -f "$vsix" ] || [ $rebuild = 1 ] || [ $update = 1 ]; then
    say "building"
    if [ $dry = 1 ]; then echo "[dry-run] $here/build.sh"; else "$here/build.sh" >/dev/null; fi
  fi
fi
[ $dry = 1 ] || [ -f "$vsix" ] || die "no such file: $vsix"
say "vsix: $vsix"

# 4. remove the pre-publisher build so two copies don't both show an icon
if [ $keep = 0 ] && "$CODE" --list-extensions 2>/dev/null | grep -qix "$LEGACY"; then
  say "removing legacy $LEGACY"
  run "$CODE" --uninstall-extension "$LEGACY"
fi

# 5. install and verify
say "installing"
run "$CODE" --install-extension "$vsix" --force
if [ $dry = 0 ]; then
  "$CODE" --list-extensions --show-versions | grep -i "^$ID@" || die "install did not register $ID"
  printf '\n*** RELOAD VS CODE NOW: Command Palette > "Developer: Reload Window".\n'
  printf '    Until you do, the old copy may still be loaded and the new one fails with\n'
  printf "    command 'codexSessions.new' already exists.\n"
  printf '    Then click the blue chat icon. Open times show in View > Output > oh-my-codex.\n\n'
fi
