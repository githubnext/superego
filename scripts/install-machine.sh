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
#   On macOS, the release's Superego.app, downloaded with `gh` (signed in, with access to the repo), and the command line
#   its Settings → Command line installs. The app goes where it is (of a copy in each of ~/Applications and
#   /Applications, the one this Mac's command line, service or daemon runs; it refuses to guess), else in ~/Applications;
#   the new copy goes in beside it and swaps in by a rename. It refuses while the app is open (it updates itself) and an
#   Applications folder it can't write to. It takes the machine over from a checkout, and needs none. On Linux, which
#   has no build of the app for this, a checkout at the release's tag, installed as main is below. Either from a checkout
#   on another machine:
#
#   ssh <host> 'bash -s -- --release' < scripts/install-machine.sh
#
#   On Linux that uses the checkout at ~/dev/superego there (or SUPEREGO_DIR), cloned when missing (with gh, else git:
#   either needs access to the repo there).
#
# main: a checkout of Superego, pulled, its dependencies (no Electron, the daemon runs on Node) and the window's build.
#
#   gh repo clone githubnext/superego ~/dev/superego && ~/dev/superego/scripts/install-machine.sh
#
#   It refuses a Mac with Superego.app installed (update that with --release), and a ~/.local/bin/superego of another
#   install; it fails, after installing, when another install's service or daemon runs this computer's daemon.
#   --checkout installs over them, taking the machine's daemon and service over from the other install; the command line
#   it writes remembers that, for updates.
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
# on macOS, or --checkout. Else what's another's is left, and this run fails, saying so.
take_over=
# What runs JavaScript here, for reading the CLI's JSON: Node, or the app's Electron as Node.
js=(node)

die() { echo "install-machine: $*" >&2; exit 1; }

# Every Superego.app on this Mac: in SUPEREGO_APPS's folders (colon-separated), else ~/Applications' and /Applications'.
apps_installed() {
  local dir dirs
  dirs=${SUPEREGO_APPS:-$HOME/Applications:/Applications}
  while IFS= read -r dir; do if [[ -d $dir/Superego.app ]]; then echo "$dir/Superego.app"; fi; done < <(tr ':' '\n' <<< "$dirs")
}

# The Superego.app this run installs, in `app`: the one there is, or of two, the one this Mac's Superego runs already
# (its command line, else its service, else a process of it). Two and neither run: refused, as either guess moves the
# machine off the copy its user opens. False with none.
pick_app() {
  local all=() a where running exe
  while IFS= read -r a; do all+=("$a"); done < <(apps_installed)
  case ${#all[@]} in 0) return 1 ;; 1) app=${all[0]}; return 0 ;; esac
  running=$'\n'$(ps -axo command= 2> /dev/null || true)
  for where in "$(cat "$cli" 2> /dev/null || true)" "$(cat "$plist" 2> /dev/null || true)" "$running"; do
    for a in "${all[@]}"; do
      # Whole paths: ~/Applications/Superego.app's ends with /Applications/Superego.app's.
      exe=$a/Contents/MacOS/Superego
      if [[ $where == *"'$exe"* || $where == *">$exe"* || $where == *$'\n'"$exe"* ]]; then app=$a; return 0; fi
    done
  done
  die "this Mac has ${all[*]}, and its Superego runs neither: remove the one you don't use, then run this again"
}

# What the command line runs now: a link's target, or its last exec.
was() { if [[ -L $cli ]]; then readlink "$cli"; else { grep 'exec ' "$cli" || true; } | tail -n 1 | sed 's/^.*exec //'; fi; }

# Whose daemon this computer runs, as this install's CLI says (`daemon status --json`): `service <install>` or `daemon
# <install>` when another install's service or daemon has it, else `running` or `stopped`.
owner() {
  local status
  status=$("$cli" daemon status --json) || return
  "${js[@]}" -e '
    const status = JSON.parse(require("fs").readFileSync(0, "utf8"))
    const foreign = status.foreign ?? []
    const part = foreign.find((p) => p.part === "service") ?? foreign.find((p) => p.part === "daemon")
    console.log(part ? `${part.part} ${part.install}` : status.running ? "running" : "stopped")' <<< "$status"
}

# The daemon, onto what this run installed. Another install's service or daemon: taken over (see take_over) through this
# install's service (`daemon install --replace`), so each client starts this one's; else left, and this run fails. A
# failure here sets `failed` (with what to say, if the CLI hasn't), for finish, rather than stop before its summary.
failed= said=
restart() {
  local state now=${SUPEREGO_RESTART_NOW:+--now}
  if ! state=$(owner); then failed=1 said="couldn't tell whose daemon this computer runs ($cli daemon status failed, above)"; return; fi
  case $state in
    service\ * | daemon\ *)
      if [[ -n $take_over ]]; then "$cli" daemon install --replace $now || failed=1
      else
        failed=1 said="Not switched: the ${state%% *} runs ${state#* }, not this checkout. Run this checkout instead: install-machine.sh --checkout"
      fi ;;
    running) "$cli" daemon restart $now || failed=1 ;;
  esac
}

# What was installed, then why the daemon isn't this install's, if it isn't: exit 1.
finish() {
  echo "Installed $cli ($1)"
  [[ -z $failed ]] || { [[ -z $said ]] || echo "install-machine: $said" >&2; exit 1; }
  exit 0
}

if [[ -n $release && $(uname -s) == Darwin ]]; then
  # As scripts/machine-path.sh, which isn't here without a checkout: ssh's PATH may not have gh.
  command -v gh > /dev/null || PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
  plist=$HOME/Library/LaunchAgents/com.githubnext.superego.daemon.plist
  if ! pick_app; then apps=${SUPEREGO_APPS:-$HOME/Applications}; app=${apps%%:*}/Superego.app; fi
  apps=$(dirname "$app")
  js=(env ELECTRON_RUN_AS_NODE=1 "$app/Contents/MacOS/Superego")
  if [[ $release == latest ]]; then tag=$(gh release view --repo "$repo" --json tagName --jq .tagName); else tag=v${release#v}; fi
  installed=$(defaults read "$app/Contents/Info.plist" CFBundleShortVersionString 2> /dev/null || true)
  if [[ v$installed != "$tag" ]]; then
    # The app open: it updates itself, and a bundle swapped under it breaks it. Its daemon (run as Node, on a script in
    # the bundle) restarts onto the new one below.
    if [[ -n $installed ]] && ps -axo command= | awk -v exe="$app/Contents/MacOS/Superego" -v res="$app/Contents/Resources/" '
        index($0, exe) == 1 && (length($0) == length(exe) || index(substr($0, length(exe) + 2), res) != 1) { open = 1 }
        END { exit !open }'; then
      die "Superego is open on this Mac ($app): update it there (Superego → Check for Updates…), or quit it and run this again"
    fi
    mkdir -p "$apps" 2> /dev/null || true
    [[ -w $apps ]] || die "can't install Superego.app in $apps: $(id -un) can't write there. Update it from the app (Superego → Check for Updates…), or run this as a user who can"
    tmp=$(mktemp -d) new=$apps/.Superego.app.new.$$ old=$apps/.Superego.app.old.$$
    trap 'rm -rf "$tmp" "$new"' EXIT
    gh release download "$tag" --repo "$repo" --pattern 'Superego-*-arm64.zip' --dir "$tmp"
    ditto -x -k "$tmp"/Superego-*-arm64.zip "$tmp/unzipped"
    [[ -d $tmp/unzipped/Superego.app ]] || die "no Superego.app in $tag's zip"
    # Beside the old one first (a copy, across volumes), then swapped in by renames: never a half-deleted app.
    mv "$tmp/unzipped/Superego.app" "$new"
    if [[ -e $app ]]; then mv "$app" "$old" || die "couldn't move $app aside to replace it; it's unchanged"; fi
    if ! mv "$new" "$app"; then
      [[ ! -e $old ]] || mv "$old" "$app"
      die "couldn't put the new Superego.app at $app; the old one is back"
    fi
    [[ ! -e $old ]] || rm -rf "$old" || echo "install-machine: couldn't remove the old copy, $old: remove it by hand" >&2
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
  finish "Superego $(defaults read "$app/Contents/Info.plist" CFBundleShortVersionString), $app"
fi

# This script's checkout (its real path, as the CLI names installs); read from stdin (`bash -s`), ~/dev/superego's or
# SUPEREGO_DIR's, cloned when missing.
if [[ -n ${BASH_SOURCE[0]:-} ]]; then dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P); else
  dir=${SUPEREGO_DIR:-$HOME/dev/superego}
  if [[ ! -d $dir ]]; then
    PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
    echo "Cloning $repo into $dir"
    if command -v gh > /dev/null; then gh repo clone "$repo" "$dir" -- --quiet || true
    else GIT_TERMINAL_PROMPT=0 git clone --quiet "https://github.com/$repo.git" "$dir" || true; fi
    [[ -d $dir/.git ]] || die "no checkout at $dir, and couldn't clone $repo there: clone it (gh repo clone $repo $dir), then run this again"
  fi
  dir=$(cd "$dir" && pwd -P)
fi

# Whether the command line is this checkout's: absent, its wrapper (below), or a link to its bin (`pnpm link:cli`).
# Compared by real path: a wrapper written through a link to the checkout is still its.
ours() {
  [[ -e $cli || -L $cli ]] || return 0
  local named
  if [[ -L $cli ]]; then named=$(readlink "$cli"); else named=$(sed -n 's|.*node "\(.*\)" "\$@".*|\1|p' "$cli" | tail -n 1); fi
  [[ $named == */app/bin/superego.ts ]] || return 1
  named=$(cd "${named%/app/bin/superego.ts}" 2> /dev/null && pwd -P) || return 1
  [[ $named == "$dir" ]]
}
# Older connect --update runs this freshly pulled script without --checkout. Keep this
# checkout's recorded choice, but only an explicit flag can replace a foreign daemon/service.
take_over=$checkout
if [[ -z $release && -z $checkout && -f $cli && ! -L $cli ]] &&
   [[ $(sed -n '2p;2q' "$cli") == "# Written by $dir/scripts/install-machine.sh --checkout" ]] && ours; then
  checkout=1
fi
if [[ -z $checkout ]]; then
  if [[ $(uname -s) == Darwin ]] && app=$(apps_installed | head -n 1) && [[ -n $app ]]; then
    die "this Mac has $app. Update it: install-machine.sh --release. Or run this checkout instead: install-machine.sh --checkout"
  fi
  if ! ours; then
    die "$cli runs another install ($(was)). Run this checkout instead: install-machine.sh --checkout"
  fi
fi
replaced=
ours || replaced=$(was)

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
  [[ -n $tag ]] || die "no release tags in $dir"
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
# Its first comment names the checkout, and whether it was installed --checkout, for updates (@superegotools/client's update.ts).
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
finish "$(git describe --tags --exact-match --match 'v*' 2> /dev/null || git rev-parse --short HEAD)"
}
