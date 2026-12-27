# Releasing Superego

A release is a signed, notarized `Superego.app` for Apple Silicon, zipped and attached to a GitHub release on
`githubnext/superego`, with `update.json` beside it: the feed the released app updates itself from (see
[Automatic updates](#automatic-updates)). The first install is by hand: unzip the download and move `Superego.app` to Applications. Beside them
go the [Linux packages](#linux-packages), an AppImage and a tar.gz for x64 and for arm64, and the AppImage's feed for
each (`latest-linux.yml`, `latest-linux-arm64.yml`): the AppImage updates itself too. And the SDK goes to npm as
[`superego`](#npm), at the release's version, for profiles and extensions written outside the app.

**Versions:** each release raises the minor version by one (0.2.0, 0.3.0, 0.4.0…; no patch releases, and no holding back).
Early days: a release is whatever is on `main` and green, not a milestone.

A release is one command, on a Mac that can sign and notarize (for now, the one that has the Developer ID and the
`TunaNotary` profile), Linux included: no CI builds the Mac's app, GitHub Actions builds the Linux packages unsigned,
and the Mac signs them (on workbox, which has the key) and publishes them. An agent can run it unattended.

```sh
pnpm release 0.3.0                  # main, built, notarized, tagged v0.3.0 and published; then its Linux packages
pnpm release 0.3.0 --no-wait-linux  # the same, leaving the Linux packages' run to publish later (--linux-run)
pnpm release 0.3.0 --no-publish     # the same up to the notarized zip; no full suites, tag or publication
pnpm release 0.3.0 --linux-only --arch arm64   # only the Linux packages, built again (arch: both, the default, x64 or arm64)
pnpm release 0.3.0 --linux-only --linux-run <id>   # only the Linux packages, from a run there already
pnpm bundle                         # this checkout as it is, notarized into app/dist (the version in app/package.json)
```

The Linux packages: publishing the release starts [Release Linux](../.github/workflows/release-linux.yml) on GitHub
Actions, which runs `pnpm release 0.3.0 --no-publish` on an x64 runner and on an arm64 one
([Linux packages](#linux-packages)) and keeps each architecture's AppImage and tar.gz (and x64's `install-wsl.ps1`) as
an artifact, unsigned: the [signing key](#the-update-signing-key) never goes to GitHub. `pnpm release` on the Mac:

1. finds that run (by tag and commit) and watches it to the end (`gh run watch`);
2. downloads its artifacts (`gh run download`) and checks **all** their `candidate.txt` files before signing any.
   Each `--out` build records the tag, full commit of its clean packaging worktree and architecture. A dispatch's
   own SHA identifies the workflow, not the package. For missing or mismatched receipts, rebuild with `--linux-only`;
3. has each AppImage signed on the machine with the key: workbox by default (`SUPEREGO_SIGN_HOST`; the key at
   `SUPEREGO_SIGN_KEY` there, default `~/.config/superego/update-signing.key`). The AppImage goes there over ssh with
   this checkout's signing code ([sign-update.ts](../packages/app/src/sign-update.ts) and update-signature.ts, run by
   the Node mise gives `~/dev/superego` there, `SUPEREGO_SIGN_REPO`), and its `.sig` comes back. Nothing else is needed
   there: no checkout at the release, no install. The Mac checks the signature by the key the tag's app trusts;
4. writes each architecture's feed (`latest-linux.yml`, `latest-linux-arm64.yml`), and uploads the packages, then the
   feed ([below](#linux-packages));
5. checks the release has every Linux file: both AppImages with their `.sig`, both tar.gz, both feeds and
   `install-wsl.ps1`.

It checks ssh reaches the signing machine without a prompt, and the key is there, before it builds anything. If any
of it fails, it exits non-zero saying what; the Mac's release is out by then, so finish with `--linux-only`. That
builds an existing release's packages again (one that failed, or an architecture it has none for), one architecture
or both, replacing what's there: it dispatches the workflow (as `gh workflow run release-linux.yml -f version=0.3.0
-f arch=arm64` does), then follows the run ID GitHub returns. `--linux-run <id>` takes a run there already instead (one
`--no-wait-linux` left; its artifacts are kept 14 days).

Or on a Linux machine of that architecture with the key (workbox), all of it by hand:

```sh
pnpm release 0.3.0 --signing-key ~/.config/superego/update-signing.key   # v0.3.0 built for this machine, signed, added to the release
pnpm release 0.3.0 --no-publish  # the same, uploading nothing (main, before the tag is made); --out <dir> copies the packages there
pnpm --filter superego package   # this checkout as it is, into app/dist
```

## Automatic updates

The released app updates itself: on macOS with Electron's `autoUpdater` (Squirrel.Mac), on Linux, as an AppImage,
with electron-updater's AppImage updater ([below](#on-linux)). Both in
[packages/app/src/main/app-updates.ts](../packages/app/src/main/app-updates.ts), with what the windows show and do in
[updates.ts](../packages/app/src/main/updates.ts), the same for both:

- **The feed** is `updateFeed` in [app/superego.config.ts](../app/superego.config.ts), one URL:
  `https://github.com/githubnext/superego/releases/latest/download/update.json`, the newest release's `update.json`. It's
  Squirrel's JSON format (`serverType: 'json'`): `currentRelease` is the newest version, and its `updateTo.url` the
  release's zip. The app updates when `currentRelease` isn't its own version. GitHub serves both without credentials
  once the repository is public; while it's private, every check fails (Settings → App & CLI → About says so).
- **Only a release's build** carries the feed (`updateFeed` in the bundle's package.json, from `--update-feed`, which
  `pnpm release` passes). `pnpm package` and `pnpm bundle` builds, and the app run from source, never update themselves.
  `SUPEREGO_UPDATE_FEED=<url>` sets another feed for a packaged app, for a test.
- **When:** 10 seconds after launch, then every 4 hours, until an update is downloaded. A check the app makes on its
  own while offline fails quietly; any other failure shows in Settings → App & CLI → About, and a failed download or install in the
  notice at the sidebar's foot too. Check for Updates… (the app menu, Settings → App & CLI → About) checks now.
- **Installing:** Restart (in the notice, or Settings → App & CLI → About) stops this computer's daemon, which runs from inside the
  app, asking first while agents work (they resume after), then quits, installs and opens the new app, which starts
  the daemon again. Quitting with an update downloaded installs it too, without reopening; the daemon is left running,
  as quitting always leaves it, on the replaced app. A packaged app that finds its daemon on older code as it starts
  restarts it onto its own as soon as no agent is working ("Restart when idle", which can be cancelled).
- **Squirrel checks the update's code signature** against the running app's designated requirement: both signed with
  the same Developer ID (team `DDB8SQMXS9`) and bundle id. An ad hoc signed app can't update.

### On Linux

The AppImage updates itself with electron-updater's `AppImageUpdater`
([appimage-updates.ts](../packages/app/src/main/appimage-updates.ts)), with the same checks, notice, Restart and
"Restart when idle" as the Mac. The tar.gz doesn't update itself.

- **The feed** is a folder: the Linux package's `updateFeed` is the folder of the app config's `updateFeed`
  (`https://github.com/githubnext/superego/releases/latest/download/`), where electron-updater's generic provider reads
  `latest-linux.yml` (x64) or `latest-linux-arm64.yml`. Each names the version, the AppImage (by the release's tag),
  its SHA-512 and size, and the size of the blockmap electron-builder appends to every AppImage: the download fetches
  only the blocks that changed (about 10 of 150 MB between two builds of the same Electron), and the whole file when it
  can't. `pnpm release` on Linux writes and uploads the feed (`linuxUpdateFeed` in
  [packages/app/src/package.ts](../packages/app/src/package.ts)). Until the Linux packages are uploaded (or for an
  architecture a release has none for), the newest release has no Linux feed: the 404 is no update, not a failure (the
  console says so). The release isn't held back as a draft until then: the Mac's update would wait on every Linux
  machine, and on one with no arm64 build, forever. `SUPEREGO_UPDATE_FEED=<folder>` sets another feed for any
  AppImage, for a test.
- **In place:** the update replaces the AppImage under its name, wherever the user keeps it (the library's own way
  would put a renamed file beside it): the `superego` command line, the daemon and any launcher run that file. The
  AppImage's name has no version in it (`Superego-linux-x64.AppImage`) for that reason. Its folder must be writable:
  in one that isn't (`/opt`, say), the app doesn't update at all (`cantReplace`), and Settings → App & CLI → About and Check for
  Updates… (Help, on Linux) say to move it somewhere it can write to, rather than download an update it can't install.
- **Installing:** Restart stops the daemon, replaces the file, quits, and starts the AppImage again, with the arguments
  this one had, once the app has exited (a shell waits for it: Electron's `app.relaunch` helper runs from the app's
  mount, gone by then; the shell closes what it inherited first, or the old runtime's keepalive pipe would keep the old
  mount and the replaced file for as long as the new app runs). Quitting with an update downloaded replaces the file
  too, without starting it. Replacing is atomic (`replaceAppImage`): the update is copied beside the AppImage as
  `<file>.new`, made executable, checked (`verifyUpdate`, below), then renamed over it. A failure leaves the old file
  and says why in plain words (the folder isn't writable, the disk is full), and Restart can be tried again.
- **Signed with Superego's own key.** The feed's sha512 comes from the same release as the file, so proves nothing
  about who made it (the Mac has Squirrel's Developer ID check; Linux has no such thing). So `pnpm release` signs each
  AppImage with an ed25519 key and uploads the signature beside it, `Superego-linux-<arch>.AppImage.sig`, with the
  packages and before the feed. The app downloads it with the update and checks the download against the public key
  built into it (`UPDATE_PUBLIC_KEY` in [packages/app/src/update-key.ts](../packages/app/src/update-key.ts)), and
  again on the copy about to replace the AppImage (`verifyUpdate` in
  [appimage-updates.ts](../packages/app/src/main/appimage-updates.ts)). A missing or wrong signature fails the
  download, said in the notice and Settings → App & CLI → About ("The update isn't installed. It has no signature…" / "Its
  signature doesn't match…"); nothing is installed; the signature comes first, so a missing one costs no download.
  Signatures and the public key are minisign's format ([update-signature.ts](../packages/app/src/update-signature.ts);
  its legacy kind, over the whole file: Electron has no BLAKE2b for the prehashed one), so a release can be checked by hand:
  `minisign -Vm Superego-linux-x64.AppImage -P RWQpoUhFhHmpvYugeVh5+VWfRNJQ9t4G1xD/gZW0TgIpVgR9aZoAclpL`.
  `SUPEREGO_UPDATE_KEY=<public key>` makes a build that isn't a release's (`pnpm package`, no `updateFeed` in it)
  trust another key, to try an update signed by a throwaway one; a release's build ignores it.
- **The daemon and the command line run from the AppImage file, not from the app's mount** (`appImageCommand` in
  [@superegotools/daemon's appimage.ts](../packages/daemon/src/appimage.ts)): the mount (`/tmp/.mount_*`) goes once the
  process that made it exits, and an update replaces the file it came from. Each of them mounts the AppImage again for
  as long as it runs, so a daemon restarting (after an update, "Restart when idle") starts its successor from the file,
  on the new code, and the installed `superego` script (`ELECTRON_RUN_AS_NODE=1 exec <AppImage> -e <loader> -- …`)
  runs whatever version the file is. Mounting costs the command line about a second per run.

### Trying an update locally

Two builds signed with the Developer ID (no need to notarize: Squirrel checks the signature, not the ticket), a feed
on a local HTTP server, and a data dir of their own, so neither touches your daemon:

```sh
export SUPEREGO_SIGN_IDENTITY="Developer ID Application: Mikkel Malmberg (DDB8SQMXS9)"
T=/tmp/sg-update-test && mkdir -p $T/feed $T/apps $T/home
cd app && pnpm exec electron-vite build
# The update. Its daemon code must differ from the first's to see the daemon restart onto it (a changed line will do).
node scripts/package.ts --version 0.0.2-test && cp dist/Superego-0.0.2-test-mac-arm64.zip $T/feed/
node --input-type=module -e "import { updateFeedJson } from '@superegotools/app/package'; process.stdout.write(updateFeedJson({
  version: '0.0.2-test', notes: '- A test', zipUrl: 'http://127.0.0.1:8765/Superego-0.0.2-test-mac-arm64.zip' }))" > $T/feed/update.json
# The app to update, with the local feed in it.
node scripts/package.ts --version 0.0.1-test --update-feed http://127.0.0.1:8765/update.json
ditto dist/mac-arm64/Superego.app $T/apps/Superego.app
(cd $T/feed && python3 -m http.server 8765 --bind 127.0.0.1 &)
SUPEREGO_HOME=$T/home $T/apps/Superego.app/Contents/MacOS/Superego
```

About 10 seconds in, the server logs `GET /update.json` and the zip, and the sidebar's foot shows "Superego 0.0.2-test is
ready". Restart: the daemon stops, ShipIt installs (its log: `~/Library/Caches/com.githubnext.superego.ShipIt/`) and
opens the new app. It opens without `SUPEREGO_HOME`, so on your own data dir, where your running app takes it over:
start it again as above, and `superego daemon status` (the app's CLI, with `SUPEREGO_HOME`) shows a new daemon on the
new build. To try the quit path, quit instead of Restart: ShipIt installs, the old daemon keeps running, and starting
the new app restarts it. Afterwards: `superego daemon stop` with `SUPEREGO_HOME=$T/home`, and stop the server.

## Linux packages

`pnpm package` on Linux makes `app/dist/Superego-linux-<arch>.AppImage` and `Superego-<version>-linux-<arch>.tar.gz` (the same
`packageApp`, [packages/app/src/package.ts](../packages/app/src/package.ts), with electron-builder's Linux targets):
about 150 MB each, a few minutes. `pnpm release <version>` on Linux builds the tag's commit in a worktree, as on the
Mac (on GitHub Actions with `--no-publish`, [above](#releasing-superego), which stops there). Publishing, it, or the
Mac with GitHub Actions' packages, uploads both to the existing GitHub release with `gh release upload`, then the
feed in a call of its own, so it's never live before the AppImage it names (`linuxUploads` in
[packages/app/src/release.ts](../packages/app/src/release.ts); `--clobber`, so a rerun replaces a partial upload). It
stops if the tag or the release isn't there yet. The repository is the app config's `updateFeed`'s (`releaseRepo`), the
one source of every URL the feeds name; this checkout's GitHub repository must be it.

The x64 upload carries Windows' installer too, [app/scripts/windows/install-wsl.ps1](../app/scripts/windows/install-wsl.ps1)
as of the tag: the AppImage in a WSL distribution of its own ([Superego on Windows](getting-started.md#superego-on-windows-wsl)),
run as `irm https://github.com/githubnext/superego/releases/latest/download/install-wsl.ps1 | iex`. It goes up with the
x64 AppImage, so the newest release never has the installer without the AppImage it installs. Its tests are
`install-wsl.Tests.ps1` beside it (Pester: `Invoke-Pester app/scripts/windows`, where `pwsh` is) and
`packages/app/test/install-wsl.test.ts`, which runs them too where it finds `pwsh` with Pester.

- **One per architecture, each built on its own kind of machine.** The build copies its native modules (node-pty)
  into the package as they were installed, for this machine: an x64 box makes the x64 package, an arm64 box the arm64
  one. Nothing is cross-built (`--arm64` on an x64 box would package x64 node-pty and fail at the first terminal).
  Hence the workflow's two runners, `ubuntu-latest` and `ubuntu-24.04-arm`.
- **The desktop entry** is `com.githubnext.superego.desktop` (the bundle id), and the app's `desktopName` says the
  same, so the windows' class (`WM_CLASS`, Wayland's app id) is `com.githubnext.superego`: where the entry is installed
  (a launcher integration such as AppImageLauncher or Gear Lever does it for an AppImage), desktops tie the windows to
  its name and icon. The icon is `resources/linux-icons`, a PNG per size, installed into the hicolor theme as
  `superego`; the windows carry the 256px one themselves too, for desktops without the entry (on X11).
- **Updates:** a release's AppImage updates itself (see [On Linux](#on-linux)); `pnpm package` builds never do, but
  `SUPEREGO_UPDATE_FEED` gives any AppImage a feed. Every Linux package carries electron-updater's `app-update.yml`
  (where it keeps a download: `~/.cache/superego-updater`).
- **The AppImage's environment** (`APPIMAGE`, `APPDIR`, `ARGV0`, `OWD`, and the mount in `PATH`, `LD_LIBRARY_PATH`,
  `XDG_DATA_DIRS`, `GSETTINGS_SCHEMA_DIR`) is the app's own: the app, the daemon and the command line leave it as they
  start ([appimage.ts](../packages/daemon/src/appimage.ts)), so agents and terminals get the user's.
- **Running the AppImage** needs FUSE: `/dev/fuse` and a setuid `fusermount` (FUSE 3's `fuse3` package, which most
  desktops have, or FUSE 2's). Its runtime is the static one (electron-builder's `toolsets.appimage`), so no
  `libfuse.so.2`. The daemon and the command line run from the AppImage file, each mounting it again
  ([appimage.ts](../packages/daemon/src/appimage.ts)) after closing what it inherited (so a daemon holds nothing of
  the app's mount, which would keep it and a replaced AppImage alive), never extracted: the runtime's
  `--appimage-extract-and-run` (or `APPIMAGE_EXTRACT_AND_RUN`) shares one folder between every process run that way
  and deletes it as any of them exits.
  Run extracted with no FUSE, the app says it needs FUSE and quits. Without FUSE, the tar.gz is the package to use.
- **electron-builder is pinned** (`BUILDER` in package.ts): what the app and daemon take out of their environment is
  what this version's AppRun adds. Moving it on, check AppRun again
  (`./Superego-linux-x64.AppImage --appimage-extract AppRun`), and run `packages/app/test/appimage-runtime.test.ts`
  after `pnpm package`.
- **No deb (yet).** electron-builder makes one in seconds, but it links `/usr/bin/superego` to the app's binary, where
  the `superego` command line belongs.

To try one by hand without touching your own daemon: `SUPEREGO_HOME=$(mktemp -d) ./Superego-linux-x64.AppImage`.

### The update signing key

`pnpm update-key <file>` makes a key pair: the secret key goes to `<file>` (mode 600; it won't overwrite one), and it
prints the public key, which goes into `UPDATE_PUBLIC_KEY` in
[packages/app/src/update-key.ts](../packages/app/src/update-key.ts). The current key's secret half is in two places:

- **`~/.config/superego/update-signing.key` on workbox**, mode 600: where `pnpm release` on the Mac signs the
  Linux packages (over ssh), and where they can be released from by hand.
- **A backup somewhere offline** (a password manager will do).

Nowhere else: never GitHub (no repository or environment secret, no workflow), no other machine. Anyone with it can ship code to every Linux user; without it, nobody
can update them.
- **Releasing** reads it from `--signing-key <file>` (`pnpm release 0.3.0 --signing-key ~/.config/superego/update-signing.key`)
  or the key itself in `SUPEREGO_UPDATE_SIGNING_KEY`, and stops before building without it, or with a key that isn't
  the one the commit's `update-key.ts` names. `--no-publish` builds without it (unsigned) if there's none.
- **Changing the key** (lost, or leaked): a new pair, its public key into `update-key.ts`, the secret half into the
  two places above, released. Apps built
  before trust only the old key: they can't update to a release signed by the new one, and need downloading again by
  hand. A leaked key means saying so to users.

### Trying a Linux update locally

Two AppImages, the update's daemon code changed (a changed log line will do) so the daemon's restart shows, a feed on
a local HTTP server, signed by a throwaway key the app is told to trust (`SUPEREGO_UPDATE_KEY`), and a data dir and a
`HOME` of their own, so neither touches your daemon or your `superego`.
Python's server doesn't serve byte ranges, so the download falls back to the whole file (its log says so); a server
that serves several at once (multipart/byteranges) shows the download of only what changed.

```sh
T=/tmp/sg-update-test && mkdir -p $T/feed $T/apps $T/home $T/userhome
cd app && pnpm exec electron-vite build && node scripts/package.ts --version 0.0.2
cp dist/Superego-linux-x64.AppImage $T/feed/
node --input-type=module -e "import { linuxUpdateFeed } from '@superegotools/app/package'; process.stdout.write(linuxUpdateFeed({
  version: '0.0.2', appImage: '$T/feed/Superego-linux-x64.AppImage', url: 'Superego-linux-x64.AppImage' }))" > $T/feed/latest-linux.yml
# A throwaway key, and the update's signature by it.
pnpm update-key $T/test.key | tail -3 > $T/test.pub
node --input-type=module -e "import { signFile } from '@superegotools/app/update-signature'; import { readFileSync } from 'node:fs'
  process.stdout.write(signFile('$T/feed/Superego-linux-x64.AppImage', readFileSync('$T/test.key', 'utf8')))" > $T/feed/Superego-linux-x64.AppImage.sig
# Undo the daemon change, then the app to update.
pnpm exec electron-vite build && node scripts/package.ts --version 0.0.1 && cp dist/Superego-linux-x64.AppImage $T/apps/
(cd $T/feed && python3 -m http.server 8765 --bind 127.0.0.1 &)
HOME=$T/userhome SUPEREGO_HOME=$T/home SUPEREGO_UPDATE_FEED=http://127.0.0.1:8765/ SUPEREGO_UPDATE_KEY="$(cat $T/test.pub)" \
  $T/apps/Superego-linux-x64.AppImage
```

About 10 seconds in, the sidebar's foot shows "Superego 0.0.2 is ready". Install the command line (Settings → App &
CLI) first, to see it survive. Restart: the file in `$T/apps` is replaced, the app starts again on 0.0.2, its daemon on
the new build (`superego daemon status`, with the same `HOME` and `SUPEREGO_HOME`). To try the quit path, quit instead
(SIGTERM, or the menu bar's Quit): the file is replaced, the old daemon keeps running, `superego` still works, and
starting the app again restarts the daemon onto the new build. Afterwards: `superego daemon stop`, and stop the
server.

## npm

Each release publishes one package to npm, **`@superegotools/sdk`**, at exactly the release's version (0.17.0's is
`@superegotools/sdk@0.17.0`): what an author outside this repo installs for `'superego'`, `'superego/ui'`,
`'superego/unstable'` and `'superego/testing'`, types and runtime. They install it under the name they import, by npm's
alias:

```sh
npm install --save-dev superego@npm:@superegotools/sdk@<Superego's version>
```

npm refused the name `superego` itself (E403, "too similar to existing package super-ego"). Inside the app nothing
changes: the daemon and the window give a profile's `import … from 'superego'` their own, whatever is installed.

- **What's in it** ([packages/sdk/npm.ts](../packages/sdk/npm.ts)): the author types (one `.d.ts` per entry, as
  `out/types` has them: [types.ts](../packages/sdk/types.ts)), and each entry's runtime bundled by Vite into `dist/`
  with all of the workspace's own packages and the outside ones it patches (pi-durable, Base UI, ghostty-web: npm
  would install them unpatched). Every other outside package it imports is a dependency at the exact version built
  against; React is a peer. The workspace's other packages (`@superegotools/*`) aren't published: nothing outside
  imports them, and their APIs change with every commit. The workspace's `packages/sdk` is named
  `@superegotools/sdk` too, as the source of this one: it's private, and npm.ts makes the published package apart from
  it, in `packages/sdk/.npm/superego` (npm.ts's `NAME` says how they never meet).
- **Where:** [Release npm](../.github/workflows/release-npm.yml), started by publishing the release, as Release Linux
  is: the tag's commit, verified against the release's `candidate.txt`, `pnpm install`, then
  `node packages/sdk/npm.ts publish <version>`, which builds the package,
  packs it, installs it into an empty project outside the repo with npm exactly as an author does,
  `superego@npm:@superegotools/sdk@<version>` (from a registry of its own on 127.0.0.1 for the `@superegotools` scope,
  so before it's on npm; React, TypeScript and vitest from npm's), type-checks a profile with an extension of both
  halves there and runs their tests (a real daemon, a test window), then `npm publish --access public --provenance`.
  No npm token: npm trusts the workflow ([trusted publishing](https://docs.npmjs.com/trusted-publishers), GitHub's OIDC
  token, `id-token: write`). A failed step fails the run, and `pnpm release` with it. A version on npm already is left
  alone (said so), so a run again is harmless.
- **By hand:** Actions → Release npm → Run workflow, or `gh workflow run release-npm.yml -f version=0.18.0`, to publish
  a release's package again. Both automatic and manual publication require the receipt attached by `pnpm release`
  after the full checks: its tag and SHA must match the checkout. A tag alone (including an older release without a
  receipt) isn't enough. `-f dry_run=true` needs only the tag; it builds, tests and runs `npm publish --dry-run`.
  Here: `node packages/sdk/npm.ts build <version>` makes it in `packages/sdk/.npm/superego`, `test <version>`
  also installs and tests it as above (it needs npm's registry, for everything else the project installs),
  `publish <version> --dry-run` all but publishes it. `packages/sdk/test/npm.test.ts` checks what it makes on every
  `pnpm test` (its manifest and what its files import).

### Once: npm's side

npm lets a workflow publish a package by trusted publishing only once the package exists, so the first one is
published by hand, from your machine. 0.17.0's Release npm run failed, as `superego` (npm refused the name); its tag
still names it so, so publish 0.17.0 as `@superegotools/sdk` from its tag with the renamed npm.ts (unchanged
otherwise since 0.17.0) laid over it. Step by step:

1. **The org.** On npmjs.com, signed in with 2FA: your avatar → Add Organization → `superegotools`, the free plan
   (public packages). It holds the scope the SDK is published in, and the workspace's packages are named in.
2. **The first publish**, from the release's tag (an account with 2FA and a member of `superegotools`; `npm login`
   asks in the browser):

   ```sh
   git worktree add --detach /tmp/superego-npm v0.17.0 && cd /tmp/superego-npm
   git checkout <the commit that renamed it, or main> -- packages/sdk/npm.ts   # 0.17.0's tag names it `superego`
   pnpm install --frozen-lockfile
   npm login
   node packages/sdk/npm.ts publish 0.17.0      # builds, installs and tests it, then publishes it as you, public
   cd - && git worktree remove --force /tmp/superego-npm
   ```

   (Or skip 0.17.0 and do this for the first release whose tag names it `@superegotools/sdk`, without the checkout
   line, after its Release npm run fails.)
3. **Trust the workflow.** npmjs.com → `@superegotools/sdk` → Settings → Trusted Publisher → GitHub Actions:
   organization or user `githubnext`, repository `superego`, workflow filename `release-npm.yml`, no environment.
   Save.
4. **No tokens.** On the same page, Publishing access → "Require two-factor authentication and disallow tokens":
   trusted publishing still works, and a leaked token can't publish.
5. **Check it:** `npm view @superegotools/sdk@0.17.0` shows it, and the next release's Release npm run publishes
   without you. (Release npm run by hand for 0.17.0 checks out its tag, which still builds `superego`: it proves
   nothing about the new name.)

From then on, each release publishes it. A package published alongside one day (`@superegotools/<name>`) needs steps
2 and 3 for itself, and its own `npm publish` in npm.ts.

## Machines on releases

[`scripts/install-machine.sh --release [version]`](../scripts/install-machine.sh) puts a machine on a release (the
newest by default): on macOS the release's app, with no checkout; on Linux a checkout at the release's tag. Users'
side of it is in [Machines](machines.md#install-superego-there).

- It restarts a running daemon, unless agents are working there: `SUPEREGO_RESTART_NOW=1` restarts it anyway (they
  resume after).
- Update in the app (`superego machines update <host>`) on a Mac on releases runs main's install-machine.sh from
  GitHub with `gh` there (without it, it says the app updates itself); on a checkout at a release's tag, it checks out the newest tag. A Mac that runs the app also updates itself
  (see [Automatic updates](#automatic-updates)), its daemon with it.
- To bring a Linux machine back to main, run its install-machine.sh without `--release`.

## Once per Mac

Signing and notarizing need two things in the keychain. `pnpm bundle` says which one is missing.

1. **A Developer ID Application certificate** for team `DDB8SQMXS9`, with its private key. Check with
   `security find-identity -v -p codesigning`. Bring it over as a `.p12` exported from Keychain Access on a Mac that
   has it, or make a new one in Xcode → Settings → Accounts → Manage Certificates → + → Developer ID Application
   (signing in to Xcode alone doesn't put one in the keychain). With more than one, pick one with
   `SUPEREGO_SIGN_IDENTITY="Developer ID Application: Mikkel Malmberg (DDB8SQMXS9)"`.
2. **notarytool's credentials**, the keychain profile `TunaNotary` that Tuna uses too (`NOTARYTOOL_PROFILE` names
   another). A profile can't be copied
   between Macs; store it again, in a terminal of its own (it asks for an app-specific password from
   account.apple.com, which `!` in an agent can't answer):

   ```sh
   xcrun notarytool store-credentials TunaNotary --apple-id mikkelmalmberg@me.com --team-id DDB8SQMXS9
   ```

   Or with an App Store Connect API key: `NOTARYTOOL_KEY_ID`, `NOTARYTOOL_ISSUER_ID` and `NOTARYTOOL_KEY_PATH`, set
   in the environment or in `.env` (see [.env.example](../.env.example)), and
   [scripts/notarytool-setup.sh](../scripts/notarytool-setup.sh) to store them as a profile.
   `xcrun notarytool history --keychain-profile TunaNotary` checks it.

`pnpm release` also needs `gh` signed in (`gh auth status`) with push access to the repository, and ssh to workbox (or `SUPEREGO_SIGN_HOST`)
without a prompt, where the [update signing key](#the-update-signing-key) is, to sign the Linux packages.

## What `pnpm bundle` does

`app/scripts/package.ts --notarize`, on top of `packageApp` in [packages/app/src/package.ts](../packages/app/src/package.ts):

1. `electron-vite build`, then stage `out/`, `resources/` and a dependency-free `package.json` in `app/dist/app`.
2. electron-builder (through `npx`, outside the workspace) packs it on the installed Electron, with the compiled
   `superego.icon` copied in, and signs every nested piece of code with the Developer ID, the hardened runtime and
   Electron's two entitlements (`allow-jit`, `allow-unsigned-executable-memory`: V8, in the app and in the daemon,
   which runs on the app's Electron as Node).
3. `notarytool submit --wait`. Anything but Accepted stops it, with Apple's log of what was wrong.
4. `stapler staple`, so the app opens offline too, and `spctl --assess` to check Gatekeeper takes it.
5. Zip it: `app/dist/Superego-<version>-mac-arm64.zip`.

Notarizing takes a few minutes. The version is `version` in [app/package.json](../app/package.json).

## What `pnpm release <version>` does

[app/scripts/release.ts](../app/scripts/release.ts), from any checkout or worktree of the repository. It releases the
local `main` as it is when it starts, so merge first.

1. Checks first, before minutes of building: the tag not taken (here or on GitHub; it fetches), `origin/main` not
   ahead of `main`, `gh` signed in, a Developer ID and notary credentials.
2. Builds in a worktree of its own: `main`'s commit, detached, in a temporary folder, with a fresh `pnpm install`. The
   main checkout, which every merge fast-forwards, is never touched, and what's built is exactly that commit. For publication,
   **`pnpm smoke:remote <commit> --force` on workbox starts alongside the local install**. The local worktree runs
   `pnpm typecheck` then `pnpm test --force`. Neither suite can reuse a previous pass. Both must
   succeed and the worktree must still be clean at that commit. The log shows the SHA and stage times.
   Smoke sends the commit to a temporary ref on workbox over ssh, even with `--no-wait-linux`.
   `--no-publish` stops at the package without running either suite, including on the Linux Actions runners.
   A separate Linux publishing command (`--linux-only`, `--linux-run` or a direct Linux upload) checks the tag's
   commit once per invocation, not per artifact.
3. `pnpm bundle`'s steps there, with the version given: it goes into the app (`CFBundleShortVersionString`) and the
   zip's name, not into `app/package.json`. Nothing is committed for a release; the tag says which commit it was.
   If anything fails, nothing is published and the worktree is kept to look at.
4. An annotated tag `v<version>` on that commit, then pushes it and that commit to `main` on GitHub.
5. `gh release create v<version> --latest` with the zip, `update.json` and `candidate.txt` (tag and SHA), titled `Superego <version>`.
   The generated Downloads section links the Apple Silicon ZIP directly and the tagged install guide for Linux
   and Windows (WSL), since those assets arrive later. What's new follows with the `## <version>` section of
   `CHANGELOG.md` on main. `update.json` contains only the changelog notes and points to the same ZIP
   (`https://github.com/<repo>/releases/download/v<version>/Superego-<version>-mac-arm64.zip`). Then it removes the worktree.
6. The npm package ([below](#npm)): it finds the Release npm run the release started and `gh run watch`es it. If it
   fails, it says so and goes on, and fails at the end, after the Linux packages.
7. The Linux packages ([above](#releasing-superego)): it finds the Release Linux run the release started (polling a
   couple of minutes for it to show), `gh run watch`es it, downloads its packages, has each AppImage signed on
   workbox, writes the feeds, uploads them all, and checks the release has every Linux file. `--no-wait-linux` leaves
   the run once it's found.

The build has the app config's `updateFeed` in it (`--update-feed`). `--no-publish` builds the same, and uploads
nothing: the feed still names the release before.

Before releasing, consolidate the changelog: move `## Unreleased`'s notes under a new `## <version>` heading,
leave an empty `## Unreleased` above it, and merge that to main. `pnpm release` stops before building if main's
`CHANGELOG.md` has no section for the version. The notes are for users, not for us:

- Only include user-visible app changes, including extension API changes. Skip website, docs and distribution-only
  changes such as installer updates or renamed downloads.
- Short and direct, one line each: what you can now do, or what's fixed ("Fix pasting into a terminal"). No how it
  works, no internal names, no list of every way to reach it. A bullet isn't wrapped.
- Upgrade warnings first, if any. Then a `###` section for each area the release touches, as 0.7.0's: `Onboarding`,
  `Core` (the app itself), `Extensions` (by what they add). A headline feature leads with its name in bold
  (**Schedules.**); smaller changes and fixes follow it plainly.
- Last, under Extensions, one **API note** bullet for extension authors: the extension API's versions and what's new
  in them, in a line.
- The maintainer approves the notes before `pnpm release`: they go out in the release and the update feed, and a
  published release's notes are fixed in every app that has already fetched them.

Before releasing, say what changed by where it lives, so it's clear what reaches whom: the core (protocol, daemon,
app), the bundled extensions (by name), the CLI and skill, the extension API (its version, and what breaks), and
anything outside the repo that has to follow: the user's own profiles and extensions (`~/.superego/profiles`), and
machines that must update (`superego machines update`).

No separate full run is needed before the command. [Remote smoke](../scripts/smoke-remote.ts) includes
[app/test/oauth.sh](../app/test/oauth.sh): the providers' OAuth flows load in the build (pi loads them by a path the
bundle can't follow). It takes a packaged app too: `app/test/oauth.sh app/dist/mac-arm64/Superego.app`.

After it: download the zip from the release, open it, and check it starts (a first launch from a download goes
through Gatekeeper's check, which a local build skips).

## What an author's checks need from the package

`superego extension test` type-checks and tests a profile's extensions with only what the app carries: TypeScript's
native compiler for this Mac's architecture, with its `lib.*.d.ts`, in `out/node_modules/@typescript` (about 26 MB,
beside `typescript`, its package), a small test runner (vitest's `expect` and `vi`, its own `describe` and `it`),
bundled as `out/main/author-test.js` and its chunks, and the author types in `out/types`. electron-builder drops every
`*.d.ts` from an app's files, so `out/types` and `out/node_modules/@typescript` go in as a file set of their own
([packages/app/src/package.ts](../packages/app/src/package.ts)).

`pnpm smoke` checks it on the build: [app/test/author-test.sh](../app/test/author-test.sh) copies `out/` out of the repo
and runs `extension new` and `extension test` on Electron as Node, for a data-only extension and one with a UI half.
What it can't see is the packing itself. After changing how the app is packaged, check a package by hand, out of
the repo's reach:

```sh
pnpm --filter superego package
A=$(mktemp -d /tmp/sg.XXXX) && ditto app/dist/mac-arm64/Superego.app $A/Superego.app && mkdir $A/home $A/work && cd $A/work && git init -q
sg() { env -i HOME=$A/home PATH=/usr/bin:/bin SUPEREGO_HOME=$A/home ELECTRON_RUN_AS_NODE=1 $A/Superego.app/Contents/MacOS/Superego $A/Superego.app/Contents/Resources/app.asar/out/main/cli.js "$@"; }
sg extension new foo && sg extension test foo && sg extension new bar --ui && sg extension test bar; sg daemon stop
```

## When something fails

- **pnpm won't run** (`ERR_PNPM_PNPM_ENGINE_IDENTITY_UNVERIFIABLE`): where registry.npmjs.org is blocked, pnpm
  verifies the version `packageManager` pins against the registry in its own config, not `NPM_CONFIG_REGISTRY`. Set
  the mirror there once, from outside the repo: `cd ~ && pnpm config set --global registry "$NPM_CONFIG_REGISTRY"`
  (see [a registry mirror](development.md#a-registry-mirror)).
- **No Developer ID / no notarytool profile**: see [Once per Mac](#once-per-mac).
- **Notarization Invalid**: the error prints Apple's log; it names each file and what was wrong with it (usually
  something unsigned, or signed without the hardened runtime or a timestamp).
- **It failed publishing** (pushing, or at `gh release create`): the zip is notarized and the tag made. It prints the
  commands that finish it by hand, with the zip, feed and receipt paths; run those rather than releasing again.
- **The Linux packages failed** (no run showed up, the run failed, signing on workbox failed, an upload failed, or
  files are missing): the Mac's release is out. Fix what it says (`gh run view <id> --log-failed` for a failed run),
  then `pnpm release <version> --linux-only` (with `--arch` for just the one that failed), or `--linux-run <id>` to
  publish a run that built fine without building again.
- **The npm package failed** (Release npm's run): the app's release is out. `gh run view <id> --log-failed` says which
  step; a type error or failing test in the project it installs is the package's (try it here: `node
  packages/sdk/npm.ts test <version>`). `npm error code E404`/`ENEEDAUTH` at publishing means npm doesn't trust the
  workflow: check `@superegotools/sdk`'s Trusted Publisher names `githubnext`, `superego` and `release-npm.yml`
  ([Once: npm's side](#once-npms-side)). Once it's fixed: `gh workflow run release-npm.yml -f version=<version>`.
- **A released app doesn't update:** Settings → App & CLI → About shows the last check's error; the app's console has each
  failure (`Updating the app (check|download|install): …`). `curl -L <updateFeed>` shows what it read. A signature
  error means the new build isn't signed by the same Developer ID as the running one; on Linux, that the release's
  `.sig` is missing or not by the key in `update-key.ts` (`minisign -Vm <AppImage> -P <key>` says which).
