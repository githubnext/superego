# Working on Superego

Many agents work on this repo at once, each in a git worktree of its own, all on one machine.

## Early days

The app is in its infancy and under heavy development. This means, we barely have users but ourselves. It is therefore important and timely that we always opt for the proper fixes and implementations. Rather going one step back and getting it right at the cost of compatibility than patching on patches.

## Errors

Surface every failure: to the console and somewhere in the UI the user can see (a notice, the row it belongs to, the
pane). No silent `catch(() => {})`: swallowing an error needs a comment saying why that failure is expected and harmless.

## Changelog

User-visible changes go in `CHANGELOG.md`'s top `## Unreleased` section, in the same change: short bullets from the
user's point of view. Leave out implementation details, internal refactors, tests, docs and tooling. At release, the
notes are consolidated under the version (see `docs/releasing.md`). Put a plain upgrade warning first when something a
user has (a profile, an extension, a script) needs changing.

A note says what the user can now do or what's fixed, in a line: "Fix pasting into a terminal", not how it works or
every way to reach it. Users' changes first, then extension authors'. At release they're grouped by area
(`docs/releasing.md`).

## Selecting text

Selection is off by default: the app should feel like an app, not a web page. Turn it on only where reading or copying
text matters (output, logs, code, descriptions, paths, errors), with `superego-selectable` (`packages/ui`; see
`packages/cli/skill/ui.md`, Selecting text); never on rows, tabs or controls you click.

## House rules

- Work in your own worktree. Never reset, stash or overwrite anything in the main checkout.
- Merge to `main` by rebasing onto the local `main`, then `git -C <main checkout> merge --ff-only <your branch>` (the main
  checkout is the first in `git worktree list`). If that fails, rebase again and retry.
- Don't push.
- A lane on another machine doesn't merge: it rebases onto the lead's main mirrored there (the ref its brief names; the
  lead keeps it current), runs the before-merging checks there, commits and reports. The lead lands it (`lane_land`).
- Don't use `git stash`: it's shared by every worktree of the repo, so a pop can take another agent's changes. Use a
  WIP commit instead.

## Checks

Every lane's checks share this machine. Run each once, and only what your change can break.

- **While working:** `pnpm typecheck` (incremental) and your package's own tests: `pnpm test packages/cli`.
- **Before merging:** `pnpm typecheck` and `pnpm test:related <the files you changed>`. Add `pnpm smoke` only when you
  changed `app/`, `packages/app` or the protocol (`packages/protocol`).
- **After a rebase:** `pnpm install` if `pnpm-lock.yaml` changed, then the same commands again. Each remembers its
  last pass by what it reads, so one the rebase didn't touch says "passed already" and is done (smoke doesn't read docs
  or unit tests). `--force` runs one anyway.
- **The full suite** (`pnpm test` with no path) is the lead's: on main, once before a push. Not a lane's, unless its
  change reaches across many packages (a rename, an API change).
- **Performance tests** (`*.perf.ts`: work at full scale, such as 2,000 changed files) are `pnpm test:perf`, in neither
  `pnpm test` nor `test:related`: run them when you change what they measure.
- **A failure:** read it before running anything again. Rerun only once you know why, and say so in your report.

Tests go through `pnpm test` and `pnpm test:related`, not `pnpm vitest`: those wait for a check slot. Run checks with
`ELECTRON_RUN_AS_NODE` and `ELECTRON_RENDERER_URL` unset (`env -u ELECTRON_RUN_AS_NODE -u ELECTRON_RENDERER_URL pnpm
smoke`): agents started from the dev app inherit them, and they make Electron run as plain Node or load the dev server's
page instead of the build. Never check main in the main checkout, where every merge rewrites files under a running
check: use a detached worktree (`git worktree add --detach <dir> main`, then `pnpm install`).

`pnpm test`, `pnpm test:related`, `pnpm typecheck`, smoke, showcase and `app/test/look.sh` share a few slots across the
whole machine (`scripts/check.ts`; `SUPEREGO_CHECK_SLOTS`, default 2), so "waiting for a check slot…" and a short wait
are normal. Each is stopped if it runs too long: smoke, showcase and look after 8 minutes (`SUPEREGO_SMOKE_TIMEOUT`,
`SUPEREGO_SHOWCASE_TIMEOUT`, in seconds), the rest after 20 (`SUPEREGO_CHECK_TIMEOUT`). Smoke, showcase and look build
the app first only when its sources changed. A new package or extension also goes in the root `tsconfig.json`'s
references, or `pnpm typecheck` skips it.

Load to reproduce a flake (busy loops, parallel full runs) goes on another machine, not this Mac, which the user works on: workbox (`ssh workbox`, node and pnpm through `zsh -ilc`; never its `~/dev/superego` checkout: a scratch worktree of your own, your commits carried over with `git bundle`, removed after). Keep it bounded, with room left for the work itself, and stop it before you report.

Give any other long-running command a timeout of its own. Never use ImageMagick's `compare -subimage-search` on
screenshots: it can run for hours.
