# Superego on Windows: a plan

Where Superego stands for a Windows user, from a trial on a Windows 11 gaming PC (x64, a 4K screen at 150% beside a
portrait 1440×2560 one at 100%) in December 2026, and what's left on each of three routes. Sizes are rough working days for one
lane; a lane is one to three days.

| Route | What the user runs | Works today | Left before a user can |
|---|---|---|---|
| 1. WSLg | The Linux AppImage in a WSL distribution, its windows on the Windows desktop | Nearly everything | ~1 week |
| 2. Hybrid | The Windows app, its agents in WSL through a `via` machine | Threads, panes, terminals in WSL | ~1–1.5 weeks after the native basics |
| 3. Native | The Windows app and daemon, agents on Windows | The core (threads, tools, terminal, panes, CLI) | ~2 weeks to a beta, ~1–2 more for installer, signing, updates; ~1 week for tests on Windows |

## What the trial found

- **WSL needs virtualization.** WSL 2 (and so WSLg) won't start with virtualization off in the firmware (AMD SVM, Intel
  VT-x): `HCS_E_HYPERV_NOT_INSTALLED`. Turning it on is a reboot into the BIOS; many gaming PCs ship with it off. WSL 1
  has no WSLg. Once on, `wsl --install <distro> --no-launch` installs without a further reboot.
- **The Linux build runs under WSLg as it is**, the AppImage included (WSL has `/dev/fuse`; it needs `libfuse2t64`).
  Threads, the terminal, the browser and editor panes and GTK's file dialog work. It came up in X11 (XWayland).
- **WSLg passes on little of Windows' desktop**: no display scale (every window at 1×, two-thirds size on a 4K screen at
  150%), no dark mode, no browser for links, no notification service, no tray host, Linux fonts only (DejaVu; emoji only
  with `fonts-noto-color-emoji`).
- **The native app's core runs on Windows** after small fixes (landed: named pipes, cmd.exe for `via`, PowerShell in
  the terminal, a junction for Claude Code's skills, a `prepare` script cmd.exe runs). Agent tools work (bash through
  Git Bash, write, edit, read, timeouts kill the command); the terminal runs on ConPTY; the CLI works over the pipe.
- **The hybrid works**: the Windows app reached a daemon in WSL through
  `superego machines add --via "wsl.exe -d <distro> -- <bridge>"` (6.7 s from WSL stopped, 0.6 s warm), showed its
  threads and ran a terminal there.
- **But WSL stops when idle**: 15 s after the last `wsl.exe` exits, the distribution stops, and its daemon and agents
  with it, even with systemd on.
- **A risk worth a line**: the PC froze hard (no bugcheck) at 22:37 UTC, five minutes after the trial's WSL VM had
  stopped, with a game running. Nothing ties the two, but the trial had just turned on a hypervisor on a gaming PC, and
  some anti-cheat and GPU drivers behave worse with one on. A Windows route that needs WSL asks gamers to turn it on.

## 1. WSLg

What it gives: the Linux app on the Windows desktop, agents in Linux with Linux tools, the same code as Linux.

**Done** (landed, a941b6b1): under WSLg (`WSL_DISTRO_NAME` and `/mnt/wslg`) the app reads Windows' display scale
(`AppliedDPI`, through `reg.exe`) and draws at it with `--force-device-scale-factor`; follows Windows' app mode
(`AppsUseLightTheme`, asked every 10 s); opens links with Windows' URL handler (`rundll32 url.dll,FileProtocolHandler`).
A link that can't be opened says so on every platform.

**Install story** (done): [app/scripts/windows/install-wsl.ps1](../app/scripts/windows/install-wsl.ps1), published with
each release's x64 AppImage; see [Superego on Windows](getting-started.md#superego-on-windows-wsl). It makes a Start
menu shortcut of its own, on `wslg.exe` (no console), rather than a desktop entry for WSLg to list: WSLg's would be named
"Superego (superego)", in a folder of the distribution's name, and show up only once WSLg has started.

**Done** (the small gaps): notifications are Windows toasts (one Windows PowerShell kept while the app runs, its WinRT
toasts under an AppUserModelID of the app's own registered in HKCU, so they show "Superego" and its icon; a click
shows the thread and lets the window come to the front); Windows' fonts (Segoe UI, Cascadia Mono or Consolas, Segoe UI
Emoji) through a fontconfig file and font folder of the app's own, and GTK's file dialog at Windows' scale
(`GDK_SCALE`, `GDK_DPI_SCALE`). Both are read by GTK and fontconfig as the process starts, before the app's code runs,
so the app starts itself again in place (`execve`, ~50 ms) with them set, and its daemon (so agents and terminals) gets
the user's own values back. The tray can't be chosen (closing the last window quits); New project says a folder on
`/mnt/<drive>` is slow. On the trial PC: the toast shows as Superego with its icon, and its click comes back to the
app (Windows PowerShell can't subscribe to WinRT events itself, so a little C# does); in the distribution, the app's
fontconfig picks Segoe UI, Consolas (that Windows 11 has no Cascadia in its fonts folder) and Segoe UI Emoji. Not yet
seen: the app's window coming forward on a click, and its text and dialog on screen (WSLg showed no window for an app
started from a scheduled task, with or without these changes).
Clipboard: the app uses Electron's and Chromium's clipboard (X11 under WSLg), and WSLg syncs it with Windows' (text both
ways; not yet tried from the app, nor images and files). Updates: nothing WSL-specific when the AppImage is in the distribution (the install script's
place); on `/mnt/c` it's slow to start, and replacing it while it runs may fail as Windows holds the file.

**Left**, in order:

| What | Why | Size |
|---|---|---|
| Check on Windows | Started by hand at the PC: a toast's click bringing the window forward, the fonts and the dialog's scale on screen | 0.5 |
| Mixed DPI | X11 has one scale: the app keeps the main screen's on a screen at another scale (1.5× on the 100% screen). Per-screen needs Wayland with real output scales, which WSLg doesn't give (its HiDPI setting only magnifies). Document it; revisit if WSLg grows fractional scale | 0.5 |

Risks: virtualization off on many PCs, and turning it on is a BIOS trip; WSL's own updates (WSLg has changed its
scaling and clipboard before); the app's windows are remoted (RDP), so latency and focus quirks are WSLg's.

## 2. Hybrid

What it gives: the Windows app (native windows, scale per screen, Windows fonts, notifications, tray, Windows'
browser) with agents in WSL (Linux tools, bash, the Unix daemon as on any Linux machine). The app treats WSL as another
machine.

**What of the native app it needs**: the app, its local link, and the `via` transport (landed). Its own local daemon
can be off or idle: if all threads run in WSL, Windows needs none of processes, `terminal.run`, the process table, the
service, ssh login, or the agent tools on Windows. Left from the native list: the last window's close, notifications'
AppUserModelID, installer, signing and updates (the native app ships either way).

**The idle shutdown** is the problem to solve first. Options:

| Fix | How | Against |
|---|---|---|
| The link holds it | The app's `wsl.exe` keeps the VM up while the app runs | Agents stop 15 s after the app quits: a thread left working dies |
| `.wslconfig` | `[wsl2] vmIdleTimeout=-1` keeps the VM, but the distribution still stops on its own idle (`instanceIdleTimeout` in newer WSL, `-1` keeps it) | A user's global WSL setting, memory kept while idle; WSL's keys have moved between versions |
| A keep-alive on Windows | A small process started at logon (a Startup shortcut or a per-user scheduled task, no admin) running `wsl.exe -d <distro> -- <wait>` while the WSL daemon has work, and letting it go idle when not | One more thing to install and update; its own failure to surface |

Recommended: the keep-alive, owned by the app's installer and started at logon, waiting on the WSL daemon (exits when
the daemon says it's idle, so the VM can stop); `.wslconfig` only as a documented fallback.

**Setup UX**: one action, "Use WSL" (Settings → Machines, and in first-run setup on Windows): finds or offers to install
a distro, installs Superego in it (`scripts/install-machine.sh`, as for any Linux machine), adds the `via` machine with
the bridge, installs the keep-alive, and makes it the default machine for new threads.

**Left**, in order:

| What | Size |
|---|---|
| Keep-alive at logon, tied to the WSL daemon's work | 2 |
| "Use WSL" setup: detect WSL and distros, install Superego there, add the machine, default it | 3 |
| Paths: a thread's folder in WSL shown as such; opening a WSL file in a Windows editor (`\\wsl$\…`), `wslpath` both ways | 1–2 |
| Links from WSL agents' panes (their `localhost` forwarded: WSL's localhost forwarding covers most) | 1 |
| Drift: the app and the WSL install updated together (the machine's Update action exists) | 1 |

Risks: same virtualization prerequisite as WSLg; two installs to keep in step; WSL's networking modes (NAT vs
mirrored) for forwarded ports.

## 3. Native Windows

What it gives: no WSL, no virtualization, no second OS; agents run on Windows (PowerShell, Git Bash). The largest work.

**Gaps**, in the order to do them (sizes from the trial; the landed fixes are left out):

| What | Where | Why | Size |
|---|---|---|---|
| Processes extension | `extensions/processes/src/spawn.ts` | Runs every command through `/bin/sh` and a shell wrapper (`spawn /bin/sh ENOENT`); needs a Windows runner (cmd or PowerShell), job objects to stop a tree | 2–3 |
| Process table | `packages/daemon/src/process-group.ts` | Reads `ps` and `sysctl`; needs Windows' (CIM or `tasklist`) | 1 |
| `terminal.run`, resuming a program | `extensions/terminal/src/launch.ts` | `/usr/bin/env`, POSIX shell integration | 1–2 |
| Last window closed | `packages/app/src/main` | The app keeps running with no window, tray or taskbar entry | 0.5 |
| Notifications | `packages/app/src/main/notify.ts` | No AppUserModelID set: toasts likely don't show unpackaged; the installer sets it | 0.5 |
| Service | `packages/daemon/src/service.ts` | systemd and launchd only; a per-user scheduled task at logon | 1 |
| ssh login | `packages/client/src/ssh.ts` | Windows' OpenSSH has no ControlMaster: `machines login` can't share a connection. Plain key-based ssh works | 1–2 |
| Updates over `/bin/sh` | `packages/client/src/update.ts`, `packages/cli/src/cli.ts` | Remote updates run through `/bin/sh` | with the installer |
| CLI on the PATH | `app/bin`, `link:cli` | A `.ts` with a shebang, `ln -s`: needs a `superego.cmd` the installer puts on the PATH | 0.5 |
| Secrets | `packages/daemon/src/secrets.ts` | Falls back to the encrypted file; Electron's `safeStorage` (DPAPI) would be Windows' own | 1, optional |
| Small ones | `project-files.ts` (`id -gn`), named pipes' ACL (explicit owner-only), daemon start copying ~2,000 files into `builds/` (a minute with Defender scanning) | | 1 |
| Dev tooling | `scripts/check.ts` (`ps`, `lsof`, process groups, `tsc` without `.cmd`), `app/scripts/*.ts` (`URL.pathname` as a path: `C:\C:\…`) | So the repo builds and checks on Windows | 1–2 |

**Installer, signing, updates** (1–2 weeks):

- **Squirrel.Windows** (Electron's built-in `autoUpdater` on Windows): per-user, no admin, background updates, but
  deprecated in practice, awkward shortcuts and uninstall. **NSIS with electron-updater** (electron-builder, already
  used for Linux): per-user or per-machine install, delta updates, a feed beside the Linux one. NSIS + electron-updater
  fits the release script best.
- **Signing**: Authenticode, or SmartScreen warns on every download. An EV or OV certificate in a cloud HSM (Azure
  Trusted Signing is the cheapest path for an organisation), signed in CI.
- **Updates**: the feed and signatures as Linux's (the app checks its own signature on updates there).

**Tests and CI**: on the trial PC, 1,919 of 2,809 tests passed: 802 failed in 148 files, mostly the tests' own Unix
assumptions (`.sock` paths, `mkfifo`, `URL.pathname`, `/bin/sh`), a few real gaps (the ones above). Getting `pnpm test`
green on Windows is ~1 week, in lanes by package (daemon first, it has a third of the failures); then a
`windows-latest` job in `.github/workflows/ci.yml` running typecheck and the passing packages, widened as they go green.

Risks: process trees and signals (Windows has neither process groups nor SIGTERM; job objects are the substitute),
shells (agents expect bash; Git Bash isn't always there, PowerShell quoting differs), path forms (`C:\`, UNC, `/c/` from
Git Bash), antivirus slowing file-heavy work, and a long tail of tests.

## Recommendation

**Hybrid first.** It gives Windows users the better app (native windows, per-screen scaling, Windows fonts and
notifications) with agents on Linux, where everything already works, for a fraction of the native port: the Windows
side needs only what the native app needs anyway (installer, signing, notifications, the last window), and none of the
agent-side port (processes, process table, terminal launch, tools on Windows). WSLg is the stopgap it already is today
for those who have WSL; native Windows (agents on Windows) follows for users who can't or won't turn on virtualization,
on top of the same installer.

The first lanes:

1. **WSL keep-alive** (2 days): a per-user logon process that holds the WSL distribution up while its daemon has work,
   started by the app for now, so agents survive the app quitting.
2. **"Use WSL" setup** (3 days): from Settings → Machines and first-run setup on Windows, find a distro, install
   Superego there, add it as a `via` machine and the default for new threads.
3. **Windows installer** (3 days, then signing and the update feed as a follow-up lane): NSIS with electron-updater,
   per-user, AppUserModelID set, `superego.cmd` on the PATH, the last window's close fixed, unsigned at first.

Before asking users to turn on virtualization, say what it costs gamers (anti-cheat, the freeze seen on the trial PC),
and keep native Windows on the roadmap for them.
