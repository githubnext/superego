# Superego

- Early days, barely any users but ourselves: proper fixes over patching on patches.
- Surface every failure, to the console and the UI.
- User-visible app changes, including extension API changes: one plain line in `CHANGELOG.md`'s `## Unreleased`. Skip website, docs, distribution-only changes, refactors, tests and tooling.
- Open work (bugs, plans, ideas) is tracked as Issues and Tasks on Reforge, project `githubnext/superego`, with the `reforge` CLI.
- Research, plans, reviews and war stories are Reforge Documents (Reports, Plans), not files in the repo; their index is https://reforge.build/githubnext/superego/documents/141.
- `superego-selectable` only where text is read or copied, never on rows, tabs or controls.
- For lazy extension prompts, test what reaches the model before and after `load_extension` in the daemon transcript.
- Orient in a turn or two: independent greps and reads as parallel tool calls in one turn, small files read whole, `rg -n -C3` rather than grep then `sed -n`.
- Own worktree; never reset, `git stash`, push or touch main. Land: rebase onto `main`, `git -C <main> merge --ff-only <branch>`.
- Before merge: iterate on the narrowest (the test file by path, a smoke area by name: `pnpm smoke panes`); once before reporting, `pnpm check:diff` (typecheck, tests and smoke areas picked from the branch's diff); `pnpm test:perf` for perf.
- Lead: no full tests or full smoke required for an ordinary authorized push. Follow CI for the pushed commit in the background; tell the user promptly if it fails and fix it first.
- Before release, Lead must get fresh passes on the release commit: `pnpm test --force` and `pnpm smoke:remote <commit> --force` (workbox, never full smoke on the Mac).
- Rebase once, right before reporting; a clean rebase needs no checks again (after conflicts, the resolved files' tests and typecheck).
- Checks in the foreground with a timeout, their result in the transcript (`| tail -20`, `set -o pipefail`), not only a file. A flake that isn't yours: rerun that file alone, once.
- Time out long commands; no `compare -subimage-search`.
- Load (busy loops, parallel full runs, reproducing a flake) goes on workbox, never the user's Mac: a scratch worktree there, removed after.
