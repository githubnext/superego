#!/usr/bin/env bash
# Make this machine one the Superego app can reach over ssh, with `superego` in ~/.local/bin. Run it again to update; it
# restarts a running daemon. SUPEREGO_RESTART_NOW=1: even while agents work there (they resume after); else a busy
# daemon refuses, and this fails.
#
# One install owns a machine: its daemon, the service that keeps it running and ~/.local/bin/superego. This never
# replaces another install's silently: it refuses, or (asked to, as below) takes them over and says so.
#
# A release, the newest or the version given (see docs/releasing.md):
#
#   scripts/install-machine.sh --release [version]
#
#   On macOS, the release's Superego.app (where it is, else in ~/Applications), downloaded with `gh` (signed in, with
#   access to the repo), and the command line its Settings → Command line installs. It takes the machine over from a
#   checkout, and needs none. On Linux, which has no build of the app for this, a checkout at the release's tag,
#   installed as main is below. Either from a checkout on another machine (on Linux, the one at ~/dev/superego, or
#   SUPEREGO_DIR):
#
#   ssh <host> 'bash -s -- --release' < scripts/install-machine.sh
#
# main: a checkout of Superego, pulled, its dependencies (no Electron, the daemon runs on Node) and the window's build.
#
#   gh repo clone githubnext/superego ~/dev/superego && ~/dev/superego/scripts/install-machine.sh
#
#   It refuses a Mac with Superego.app installed (update that with --release), and a ~/.local/bin/superego of another
#   install. --checkout installs over them, taking the machine's daemon and service over from the other install; the
#   command line it writes remembers that, for updates.
#
# Node comes from mise when it's there (see mise.toml), else from PATH: it needs to run TypeScript (22.18+).
#
# Packages come from the registry in this machine's pnpm config (registry.npmjs.org unless it names a mirror; see
# docs/development.md#a-registry-mirror), or SUPEREGO_REGISTRY's for this run. The install is frozen: it never rewrites
# pnpm-lock.yaml.
set -euo pipefail

# In braces, so bash reads it all before `git checkout` below changes it.
{
release= checkout=
while (($#)); do
  case $1 in
    --release) if [[ -n ${2:-} && $2 != --* ]]; then release=$2; shift; else release=latest; fi ;;
    --checkout) checkout=1 ;;
    *) echo "usage: install-machine.sh [--release [version]] [--checkout]" >&2; exit 2 ;;
  esac
  shift
done
bin=${SUPEREGO_BIN:-$HOME/.local/bin}
cli=$bin/superego
repo=${SUPEREGO_REPO:-githubnext/superego}
# Another install's service or daemon is taken over only when this run is the machine's install by request: --release
# on macOS, or --checkout. Else what's another's is left, and said.
take_over=

# Where Superego.app is installed on this Mac, if it is: SUPEREGO_APPS's, else ~/Applications' or /Applications'.
installed_app() {
  local dir
  if [[ -n ${SUPEREGO_APPS:-} ]]; then set -- "$SUPEREGO_APPS"; else set -- "$HOME/Applications" /Applications; fi
  for dir in "$@"; do [[ -d $dir/Superego.app ]] && { echo "$dir/Superego.app"; return; }; done
  return 1
}

# What the command line runs now: a link's target, or its last exec.
was() { if [[ -L $cli ]]; then readlink "$cli"; else { grep 'exec ' "$cli" || true; } | tail -n 1 | sed 's/^.*exec //'; fi; }

# The daemon, onto what this run installed. Another install's service or daemon: taken over (see take_over), or said.
restart() {
  local status now=${SUPEREGO_RESTART_NOW:+--now}
  status=$("$cli" daemon status --json)
  if grep -q '"part": "service"' <<< "$status"; then
    if [[ -n $take_over ]]; then "$cli" daemon install --replace $now; else "$cli" daemon status; fi
    return
  fi
  if grep -q '"part": "daemon"' <<< "$status"; then
    if [[ -n $take_over ]]; then "$cli" daemon stop; "$cli" daemon restart; else "$cli" daemon status; fi
    return
  fi
  grep -q '"running": true' <<< "$status" || return 0
  "$cli" daemon restart $now
}

if [[ -n $release && $(uname -s) == Darwin ]]; then
  # As scripts/machine-path.sh, which isn't here without a checkout: ssh's PATH may not have gh.
  PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
  app=$(installed_app) || app=${SUPEREGO_APPS:-$HOME/Applications}/Superego.app
  apps=$(dirname "$app")
  if [[ $release == latest ]]; then tag=$(gh release view --repo "$repo" --json tagName --jq .tagName); else tag=v${release#v}; fi
  installed=$(defaults read "$app/Contents/Info.plist" CFBundleShortVersionString 2> /dev/null || true)
  if [[ v$installed != "$tag" ]]; then
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    gh release download "$tag" --repo "$repo" --pattern 'Superego-*-arm64.zip' --dir "$tmp"
    ditto -x -k "$tmp"/Superego-*-arm64.zip "$tmp/unzipped"
    [[ -d $tmp/unzipped/Superego.app ]] || { echo "install-machine: no Superego.app in $tag's zip" >&2; exit 1; }
    mkdir -p "$apps"
    rm -rf "$app"
    mv "$tmp/unzipped/Superego.app" "$app"
  fi
  # Exactly the script the app's Settings → Command line writes (command-line.ts's `script`), so the app sees it as its
  # own: the app's Electron, run as Node, on the CLI inside it.
  quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
  replaced=
  if [[ -L $cli ]] || { [[ -e $cli ]] && ! grep -qF "$app/Contents/MacOS/Superego" "$cli"; }; then replaced=$(was); fi
  mkdir -p "$bin"
  rm -f "$cli" # Not through a symlink (to a checkout's app/bin/superego.ts, as `pnpm link:cli` makes).
  cat > "$cli" << EOF
#!/bin/sh
# Superego's command line, installed from its Settings: the copy inside the app, so it updates with it.
ELECTRON_RUN_AS_NODE=1 exec $(quote "$app/Contents/MacOS/Superego") $(quote "$app/Contents/Resources/app.asar/out/main/cli.js") "\$@"
EOF
  chmod +x "$cli"
  [[ -z $replaced ]] || echo "Replaced $cli, which ran $replaced"
  take_over=1
  restart
  echo "Installed $cli (Superego $(defaults read "$app/Contents/Info.plist" CFBundleShortVersionString), $app)"
  exit
fi

# This script's checkout; read from stdin (`bash -s`), ~/dev/superego's or SUPEREGO_DIR's.
if [[ -f $0 ]]; then dir=$(cd "$(dirname "$0")/.." && pwd); else dir=${SUPEREGO_DIR:-$HOME/dev/superego}; fi

# Whether the command line is this checkout's: absent, its wrapper (below), or a link to its bin (`pnpm link:cli`).
ours() {
  [[ -e $cli || -L $cli ]] || return 0
  if [[ -L $cli ]]; then [[ $(readlink "$cli") == "$dir/app/bin/superego.ts" ]]; else grep -qF "\"$dir/app/bin/superego.ts\"" "$cli"; fi
}
if [[ -z $checkout ]]; then
  if [[ $(uname -s) == Darwin ]] && app=$(installed_app); then
    echo "install-machine: this Mac has $app. Update it: install-machine.sh --release. Or run this checkout instead: install-machine.sh --checkout" >&2
    exit 1
  fi
  if ! ours; then
    echo "install-machine: $cli runs another install ($(was)). Run this checkout instead: install-machine.sh --checkout" >&2
    exit 1
  fi
fi
replaced=
ours || replaced=$(was)
take_over=$checkout

cd "$dir"

. "$dir/scripts/machine-path.sh"

# Where mise is now, for the wrapper below: ssh's PATH may not have it (~/.local/bin, say).
mise=$(command -v mise || true)
if [[ -n $mise ]]; then
  mise trust --quiet "$dir/mise.toml"
  # Only this checkout's tools: the machine's own mise config may name others, and one failing to install (a tool's
  # download, its attestation) isn't Superego's to stop on.
  tools=$(sed -n '/^\[tools\]/,/^\[/s/^\([A-Za-z0-9_.-]*\) *=.*/\1/p' "$dir/mise.toml")
  mise install --quiet $tools
  eval "$(mise env -s bash -C "$dir")"
fi

if [[ -n $release ]]; then
  git fetch --tags --force --quiet
  if [[ $release == latest ]]; then tag=$(git tag --list 'v*' --sort=-v:refname | head -n 1); else tag=v${release#v}; fi
  [[ -n $tag ]] || { echo "install-machine: no release tags in $dir" >&2; exit 1; }
  git -c advice.detachedHead=false checkout --quiet "$tag"
else
  # Back from a release's tag to main.
  git symbolic-ref --quiet HEAD > /dev/null || git checkout --quiet main
  git pull --ff-only --quiet || echo "install-machine: not updated from git; installing what's checked out" >&2
fi
ELECTRON_SKIP_BINARY_DOWNLOAD=1 CI=1 pnpm install --frozen-lockfile ${SUPEREGO_REGISTRY:+--registry="$SUPEREGO_REGISTRY"}

# The window's build, for Web access. Only that: with a built main, `superego` would run the daemon on Electron, which
# isn't here; without, it runs app/src/daemon.ts on Node.
(cd app && pnpm exec electron-vite build --logLevel error)
rm -rf app/out/main app/out/preload

# A wrapper, not a symlink: ssh runs `superego connect --start` in a non-login shell, where mise hasn't set up PATH.
# Its first comment names the checkout, and whether it was installed --checkout, for updates (@superego/client's update.ts).
mkdir -p "$bin"
rm -f "$cli"
cat > "$cli" << EOF
#!/bin/sh
# Written by $dir/scripts/install-machine.sh${checkout:+ --checkout}
if [ -x "$mise" ]; then MISE_EXEC_AUTO_INSTALL=0 exec "$mise" exec -C "$dir" -- node "$dir/app/bin/superego.ts" "\$@"; fi
exec node "$dir/app/bin/superego.ts" "\$@"
EOF
chmod +x "$cli"
[[ -z $replaced ]] || echo "Replaced $cli, which ran $replaced"

restart
echo "Installed $cli ($(git describe --tags --exact-match --match 'v*' 2> /dev/null || git rev-parse --short HEAD))"
exit
}
