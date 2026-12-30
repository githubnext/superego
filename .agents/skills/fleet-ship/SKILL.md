---
name: fleet-ship
description: Ship Superego changes across all connected machines in the fleet, regroup every checkout onto trunk, rebuild all UIs, and restart all daemons. Use when the user asks to ship on all fleet, fleet-ship, or sync, rebuild, and restart Superego across all machines.
---

# Fleet Ship

Ship committed and intended local Superego work across the entire connected
fleet, regroup every reachable checkout onto `origin/main`, rebuild every
machine's UI, and restart every machine's daemon so the whole fleet speaks the
same commit and extension API version.

Follow `AGENTS.md` and the project's push rules before every push. Run every SSH
command with `timeout 60 ssh -o BatchMode=yes …`. Never hardcode machine names.

## Workflow

### 1. Discover the fleet and audit every machine

- Run `superego machines --json` to list `local` and every enabled remote
  machine (`config.target`, `state`, `version.commit`, `drift`). Note any
  unreachable machines and continue with the rest.
- Locate each reachable machine's Superego checkout via
  `superego project list --json -m <machine>` (matching the
  `githubnext/superego` remote), falling back over SSH to `~/dev/superego` or
  `~/dev/gh/superego`.
- Check active threads on each machine (`superego threads --json -m <machine>`)
  and note any checkout or worktree with a working thread.
- On every reachable checkout (read-only first), run `git fetch --all --prune`
  and inspect:
  - current branch and `HEAD` SHA
  - `git status --short --branch` (staged, unstaged, untracked)
  - ahead/behind counts vs. `origin/main`
  - stashes (`git stash list`)

### 2. Ship across the fleet

- Respect push permissions: if the user has not explicitly asked to ship or
  push, stop after auditing/verifying and ask before pushing.
- **Local checkout**: if there are intended uncommitted changes, review the
  diffs and commit them in logical commits matching `git log --format=%s -30`
  (include a `CHANGELOG.md` line under `## Unreleased` for user-visible app or
  extension API changes). Do not include secrets, ignored files, or stray
  artifacts.
- **Remote checkouts**: never silently commit dirty WIP on another machine —
  skip dirty remote checkouts and report them.
- **Reconcile diverged `main` commits**:
  - For every clean, idle machine whose `main` is ahead of `origin/main`,
    rebase its commits onto `origin/main` (if multiple machines are ahead, pick
    one, rebase and push it first, then rebase the next onto the updated
    `origin/main`).
  - Resolve straightforward, mechanical conflicts (such as `CHANGELOG.md`
    `## Unreleased` entries) carefully and continue. Never resolve conflicts
    wholesale with `ours` or `theirs`.
  - On any substantive conflict (competing behavior changes, ambiguous intent,
    potential data loss), leave the rebase paused, explain both sides, and ask
    the user.
- **Verify before pushing**: per `AGENTS.md`, run `pnpm check:diff` (or the
  narrowest required checks for the diff) on the commits being pushed. Full
  tests and full remote smoke are for releases, not ordinary authorized pushes.
- **Push to `origin/main`**: push with a normal fast-forward
  (`git push origin HEAD:main`). Never force-push or use `--force-with-lease`.
  After pushing, follow CI in the background (e.g. `gh run watch --exit-status`
  in a background process) and alert the user promptly if it fails.

### 3. Regroup all machines onto `origin/main`

- On every reachable, clean, idle checkout in the fleet:
  - Run `git fetch --all --prune`.
  - On `main`, fast-forward with `git pull --ff-only`.
  - If a clean, idle checkout is on another branch, leave its branch intact and
    note it in the report (or rebase onto `origin/main` only if the user asked).
- Skip any checkout or worktree where an agent thread is actively working or
  has dirty WIP, and report it.

### 4. Rebuild all UIs and restart all daemons

Always update **remote machines first**, then the **local machine** last.

- **Remote machines**:
  - Run `superego machines update <machine>` (pass `--now` only if the user
    explicitly asked to interrupt working agents; otherwise a busy daemon
    refuses safely and you report it).
  - `superego machines update` runs `scripts/install-machine.sh` on that
    machine, which:
    1. Installs dependencies (`pnpm install --frozen-lockfile`, skipping
       Electron binary download on headless installs).
    2. Rebuilds the UI (`cd app && pnpm exec electron-vite build --logLevel error`)
       and removes `app/out/main` and `app/out/preload` so the checkout daemon
       runs `app/src/daemon.ts` on Node while serving `app/out/renderer` for
       Web access.
    3. Restarts the remote daemon onto the new commit.
  - Re-run `superego machines --json` to confirm each remote machine answers at
    the new `version.commit` with no `drift`.

- **Local machine**:
  - If `pnpm-lock.yaml` changed across the synced commits, run
    `pnpm install --frozen-lockfile`.
  - Rebuild the UI:
    - On macOS running Electron from the checkout: run `pnpm build` (keeps
      `app/out/main`, `app/out/preload`, and `app/out/renderer`).
    - On a headless / Node-only checkout: run `scripts/install-machine.sh`.
  - Restart the local daemon carefully:
    - If this skill is running inside a Superego thread on the local machine,
      calling `superego daemon restart` synchronously will refuse (this thread
      is working), and `--now` will kill this turn mid-flight.
    - Check `superego threads --json`:
      - If no *other* local thread is working, schedule a detached post-turn
        restart without `--now` right before your final reply:
        ```bash
        nohup sh -c 'sleep 2 && superego daemon restart' >/dev/null 2>&1 &
        ```
        (Without `--now`, it restarts cleanly as soon as this turn goes idle
        and never interrupts other working agents.)
      - If other local threads are working, skip restarting the local daemon
        and tell the user to run `superego daemon restart` once they finish (or
        with `--now`).
  - On macOS with an open Electron window, remind the user to reload or restart
    the Superego window so it picks up the rebuilt UI.

### 5. Report

Keep the report compact and narrow-pane friendly (no wide tables):

- Lead with a one-line outcome naming the shipped `main` SHA.
- One bullet per machine:
  `- **<machine>** — \`main\` @ \`<short-sha>\` (<git action>; UI rebuilt; daemon restarted / skipped: <reason>)`
- Note CI tracking if a push happened, any skipped dirty/busy/unreachable
  machines, and a reminder to reload/restart the local Electron window if open.

## Guardrails

- Never discard local work, run `git reset --hard`, or clean untracked files.
- Never force-push or use `--force-with-lease`.
- Never touch a checkout or worktree with an active working thread.
- Never silently commit dirty WIP on a remote machine.
- Never run `superego daemon restart --now` on the machine hosting the current
  thread.
- Do not abort the entire fleet run if one machine is unreachable, dirty, or
  busy; finish the rest and report what was skipped.
