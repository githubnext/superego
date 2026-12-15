#!/usr/bin/env bash
# curl -fsSL https://githubnext.github.io/superego/install.sh | bash
# Keep the final call last so a truncated pipe can't run a partial install.
set -euo pipefail

fail() { echo "Superego: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null || fail "Install $1 and try again."; }
absent() {
  [[ ! -e $1 && ! -L $1 ]] || fail "$1 already exists. Open it to update, or move it aside first."
}
fetch() {
  curl -q -fsSL --proto '=https' --retry 2 -o "$2" "$1" || fail "Couldn't download $1. Try again later or check $latest."
}

mac_asset() {
  tag=$(plutil -extract tag_name raw "$metadata") || fail 'Cannot read the release tag. Check for macOS updates.'
  local i=0 name version=${tag#v}
  while name=$(plutil -extract "assets.$i.name" raw "$metadata" 2>/dev/null); do
    if [[ $name == "Superego-$version-mac-arm64.zip" || $name == "Superego-$version-arm64.zip" ]]; then
      asset=$name
      digest=$(plutil -extract "assets.$i.digest" raw "$metadata") || fail "No digest for $asset."
      return
    fi
    i=$((i+1))
  done
  fail "No Apple Silicon ZIP in $tag. Try again later or check $latest."
}

linux_asset() {
  local info
  info=$(python3 -I - "$metadata" "$asset" <<'PY'
import json, sys
with open(sys.argv[1]) as f:
    release = json.load(f)
assets = {a['name']: a for a in release['assets']}
name = sys.argv[2]
if name not in assets or name + '.sig' not in assets:
    sys.exit('Missing ' + name + ' or its signature.')
print(release['tag_name'], assets[name].get('digest'))
PY
  ) || fail "Linux packages may still be building. Try again later or check $latest."
  read -r tag digest <<< "$info"
}

verify_linux() {
  local key=RWQpoUhFhHmpvYugeVh5+VWfRNJQ9t4G1xD/gZW0TgIpVgR9aZoAclpL
  if command -v minisign >/dev/null; then
    minisign -Vq -m "$asset" -x "$asset.sig" -P "$key"
    return
  fi
  # update-signature.ts writes legacy minisign Ed signatures over the whole file.
  # OpenSSL 3 can verify both signatures with the raw key wrapped as Ed25519 SPKI.
  python3 -I - "$asset" "$key" <<'PY'
import base64, pathlib, subprocess, sys
name, key = sys.argv[1:]
key = base64.b64decode(key)
_, packet, comment, global_sig = pathlib.Path(name + '.sig').read_bytes().splitlines()
packet = base64.b64decode(packet, validate=True)
prefix = b'trusted comment: '
if packet[:10] != key[:10] or not comment.startswith(prefix):
    sys.exit('Unexpected signature format or key.')
pathlib.Path('key.der').write_bytes(bytes.fromhex('302a300506032b6570032100') + key[10:])
def verify(path, signature):
    pathlib.Path('signature').write_bytes(signature)
    result = subprocess.run(['openssl', 'pkeyutl', '-verify', '-pubin', '-keyform', 'DER', '-inkey', 'key.der',
                             '-rawin', '-in', path, '-sigfile', 'signature'])
    if result.returncode:
        sys.exit(1)
verify(name, packet[10:])
pathlib.Path('comment').write_bytes(packet[10:] + comment[len(prefix):])
verify('comment', base64.b64decode(global_sig, validate=True))
PY
}

install_desktop() {
  [[ $EUID != 0 ]] || fail 'Run as your desktop user, not root.'
  [[ ${HOME:-} == /* ]] || fail 'Set HOME to your home directory.'
  local platform apps=$HOME/Applications target asset tag digest hash
  platform=$(uname -s)-$(uname -m)
  case $platform in
    Darwin-arm64)
      target=$apps/Superego.app
      absent /Applications/Superego.app
      need plutil; need shasum; need ditto; need codesign ;;
    Linux-x86_64|Linux-aarch64|Linux-arm64)
      asset=Superego-linux-arm64.AppImage
      if [[ $platform == Linux-x86_64 ]]; then asset=Superego-linux-x64.AppImage; fi
      target=$apps/$asset
      need python3; need sha256sum
      command -v minisign >/dev/null || command -v openssl >/dev/null || fail 'Install minisign or OpenSSL 3 or newer.'
      if [[ ! -r /dev/fuse || ! -w /dev/fuse ]] || ! (command -v fusermount3 || command -v fusermount) >/dev/null; then
        echo "Superego: The AppImage needs FUSE. Enable fuse3 before opening it, or download the .tar.gz from $latest." >&2
      fi ;;
    *) fail "Unsupported: $platform. Use native Apple Silicon macOS or Linux x64/arm64." ;;
  esac
  absent "$target"
  need curl
  mkdir -p "$apps"
  tmp=$(mktemp -d "$apps/.superego.XXXXXXXX") || fail "Can't write to $apps."
  trap 'rm -rf "$tmp"' EXIT
  cd "$tmp"
  metadata=release.json
  fetch https://api.github.com/repos/githubnext/superego/releases/latest "$metadata"
  if [[ $platform == Darwin-* ]]; then mac_asset; else linux_asset; fi
  [[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9_.]+)?$ && $digest =~ ^sha256:[0-9a-f]{64}$ ]] || fail "Invalid release tag or SHA-256. Check $latest."
  local url=https://github.com/githubnext/superego/releases/download/$tag/$asset
  echo "Downloading $asset ($tag)…"
  fetch "$url" "$asset"
  if [[ $platform == Darwin-* ]]; then hash=$(shasum -a 256 "$asset"); else hash=$(sha256sum "$asset"); fi
  [[ sha256:${hash%% *} == "$digest" ]] || fail "SHA-256 mismatch for $asset. Not installed."

  if [[ $platform == Darwin-* ]]; then
    ditto -x -k "$asset" unpacked
    local app=unpacked/Superego.app
    [[ -d $app && ! -L $app ]] || fail 'No Superego.app in the ZIP.'
    codesign --verify --deep --strict --verbose "$app" || fail 'Invalid app signature.'
    codesign --verify -R='anchor apple generic and identifier "com.githubnext.superego" and certificate leaf[subject.OU] = "DDB8SQMXS9" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$app" || fail 'Unexpected Superego signing identity.'
    absent "$target"
    mv -n "$app" "$apps/"
    [[ ! -e $app ]] || fail "Couldn't install $target without replacing an existing app."
  else
    fetch "$url.sig" "$asset.sig"
    verify_linux || fail 'Signature verification failed. Check that minisign or OpenSSL 3+ is installed.'
    chmod 755 "$asset"
    python3 -I -c 'import os, sys; os.link(*sys.argv[1:])' "$asset" "$target" || fail "Couldn't install $target without replacing a file."
  fi
  echo "Installed Superego $tag. Open $target to start."
}

latest=https://github.com/githubnext/superego/releases/latest
install_desktop
