# Working on Superego

Many agents work on this repo at once, each in a git worktree of its own.

## Early days

We barely have users but ourselves: always opt for the proper fix, even at the cost of compatibility, over patching on
patches.

## Errors

Surface every failure: to the console and somewhere the user can see it (a notice, the row it belongs to, the pane). A
`catch` that swallows one says in a comment why that failure is expected and harmless.

## Changelog

User-visible changes go in `CHANGELOG.md`'s `## Unreleased`, in the same change: a plain line each from the user's
point of view ("Fix pasting into a terminal"), users' changes before extension authors'. Leave out internal refactors,
tests, docs and tooling. An upgrade warning (a profile, extension or script needing changes) goes first.

## Selecting text

Selection is off by default. Add `superego-selectable` (`packages/ui`) only where reading or copying text matters
(output, logs, code, paths, errors); never on rows, tabs or controls you click.

## House rules

- Work in your own worktree; never reset, stash or overwrite anything in the main checkout. No `git stash` anywhere
  (every worktree shares it): use a WIP commit.
- Merge by rebasing onto the local `main`, then `git -C <main checkout> merge --ff-only <your branch>`. Don't push.
- A lane on another machine doesn't merge: it rebases onto the lead's main mirrored there (the ref its brief names),
  runs the checks, commits and reports. The lead lands it.

## Checks

Run each once, and only what your change can break; they share a few slots across the machine. Iterate on the
narrowest check that tells you something; the wide ones run once, at the end.

- **While working:** the test files you're changing, by path (`pnpm test packages/daemon/test/projects.test.ts`), and
  `pnpm typecheck` when you've changed types across files.
- **Before reporting, once:** `pnpm typecheck` and `pnpm test:related <the files you changed>`; add `pnpm smoke` when
  you changed `app/`, `packages/app` or `packages/protocol`, and look scenes only for what you changed on screen.
- **Rebase once,** right before reporting; the lead rebases a clean branch itself when main moves after. A clean
  rebase needs no checks again. After conflicts, rerun the tests of the files you resolved, and typecheck
  (`pnpm install` first if the lockfile changed).
- **In the foreground,** with a timeout, reading the output when it ends; never started in the background and polled
  with `sleep`. Let its result reach the transcript (`| tail -20`, with `set -o pipefail`), not only a file
  (`> log`): the lead reads a lane's proof from there.
- **Performance tests** (`*.perf.ts`) are `pnpm test:perf`: run them when you change what they measure.
- **The full suite** (`pnpm test` with no path) is the lead's, unless your change reaches across many packages.
- **A failure:** read it before running anything again, and say why in your report if you rerun. A test that fails
  under load and isn't yours: rerun that file alone, once.

Checks stop themselves after 20 minutes, smoke, showcase and look after 8 (`SUPEREGO_CHECK_TIMEOUT`,
`SUPEREGO_SMOKE_TIMEOUT`, `SUPEREGO_SHOWCASE_TIMEOUT`, in seconds). Give any other long-running command a timeout of
its own. Never use ImageMagick's `compare -subimage-search` on screenshots: it can run for hours.

Load to reproduce a flake (busy loops, parallel full runs) goes on workbox, not the user's Mac (`ssh workbox`, node and
pnpm through `zsh -ilc`): a scratch worktree of your own, never its `~/dev/superego`, removed after. Keep it bounded
and stop it before you report.
