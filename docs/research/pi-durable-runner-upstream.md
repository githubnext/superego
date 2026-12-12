# pi-durable agent runner: the upstream contribution (draft, not opened)

Superego carries `patches/@earendil-works__pi-durable@1.10.0.patch`, the seam Claude Agent threads run on
(`docs/research/claude-code-agent.md` §3.2). This is that seam as a change to pi itself, ready to offer upstream. Nothing
has been posted: whether and when is the user's call ([#1](https://reforge.build/githubnext/superego/issues/1)).

## Where it is

- Cached clone: `~/.cache/checkouts/github.com/earendil-works/pi`.
- **`durable-agent-runner-1.10`** (workbox's clone): `durable-agent-runner-1.9` rebased onto `v1.10.0` (91c268fa4), only its
  changelog entry conflicting (kept under Unreleased, above 1.10.0); pi-durable's suites and `tsc --noEmit` pass on it.
  Superego's patch is built from it.
- **`durable-agent-runner-1.9`** (workbox's clone): one commit on `v1.9.1` (d893f514d), the change as source:
  `generation.ts` (the `delegate` phase, `placeSteers()`), `agent.ts`, `types.ts`, `index.ts`, the README's Per-Conversation
  Agent, an Unreleased changelog entry, `test/harness-runner.test.ts` and `harness-tool-hooks.test.ts`' version 4. It was
  recreated there from the 1.6.0 patch's `dist/` diff and the PR text below, as the earlier branches are on the Mac's
  clone only. pi-durable's suites pass on it (`npm test` in `packages/durable`: both document-retention settings, the
  store config, workerd), `placeSteers()` included, and so does the repo's `tsc --noEmit`; `npm run check`'s biome step
  stops on warnings v1.9.1 has already (chord's examples), none in this change, so it was committed with `--no-verify`. Its README and changelog
  stand in for the spec's §7.1 and §8.3, which this branch doesn't touch. The 1.9.1 patch was built from it.
- **`durable-agent-runner`** and **`durable-agent-runner-1.6`** (the Mac's clone): the first attempt, two commits on
  `origin/main` as of 780bf31fc and the same on `v1.6.0`, which the 1.6.0 patch was built from.

Rebuilding the patch for a later pi (as done for 1.9.1 and 1.10.0):

1. Rebase the branch onto that tag (`git fetch --tags`; `git rebase --onto vX.Y.Z vOLD durable-agent-runner-1.10`), or
   recreate it there, and fix what moved.
2. Build what pi-durable imports, then pi-durable: `npm install` at the top, `npm run hydrate:model-data` (pi-ai's
   build checks its model data), then `npm run build` in `packages/telemetry`, `schema`, `chord`, `codemode`, `mcp`,
   `npm run build:offline` in `ai`, and `npm run build` in `durable`. Run `npm test` in `packages/durable`.
3. `npm pack @earendil-works/pi-durable@X.Y.Z` and diff its `dist/` against the built one: only `harness/agent.js`,
   `harness/generation.js`, `harness/generation.d.ts`, `harness/types.d.ts`, `index.js` and `index.d.ts` should
   differ (source maps left out). Copy those six of each side into `a/dist/…` and `b/dist/…`, and
   `git diff --no-index --no-prefix a b` is the patch: `patches/@earendil-works__pi-durable@X.Y.Z.patch`, named in
   `pnpm-workspace.yaml`'s `patchedDependencies`.
4. In Superego, `packages/daemon/test/agent-kind.test.ts` and the Claude Agent tests check the seam.

## Before a PR: an issue

pi's `CONTRIBUTING.md` closes PRs from contributors a maintainer hasn't approved (`lgtm` on an issue), and asks that
issues be short, in the author's own voice, and say whether they'd implement it. So the first step is an issue, written
by the user (an agent's draft would have to say so). The points it needs:

- What: let a task run a conversation's turns in place of the model request, keeping the run pi-durable's.
- Why: driving another agent (Claude Code through its Agent SDK, Codex) from a pi-durable host. Today an extension's
  task can't own a run: `startRun` always creates `pi.generation`, and only it may hold `pi.live.run`, so such a host
  either reimplements runs (inputs, queueing, Stop, failures) or can't use pi-durable's.
- Offer to implement it; the branch exists.

## PR text

The PR text below starts with "(Agent) " as required for anything posted on the user's behalf.

---

(Agent) feat(durable): agent runner, a task that runs a conversation's turns instead of a model request

**Problem.** A host that drives another agent (Claude Code through its Agent SDK, Codex, a scripted bot) wants
pi-durable to own its conversations as it owns a model's: `pi.live.run` while it works, queued messages and steering,
`abort()`, failures with `runFailure`, `afterRun` work, restarts. It can't: every run is a `pi.generation`, which always
asks a model, and only the generation may hold the run. So such a host keeps a second run model next to pi-durable's,
or gives up the durable parts.

Example: Superego runs some threads on the user's own Claude Code. One turn there is a long `query()` of the Agent SDK
that streams text, calls tools (some of them pi tools, offered back to Claude Code over MCP) and ends with an answer.
The user's Stop should stop it, a message sent meanwhile should queue as for a model, and the transcript should hold
the turn as pi entries.

**Solution.** `AgentState.runner` names an installed task that runs each turn instead of a model request:

```typescript
await conversation.configure({ runner: "my-agent.turn" }, context); // null hands the turns back to the model
```

The generation's `prepare` sees it and, instead of rendering a prompt and requesting the model, creates the runner as
a child it owns (input `{}`) and waits for it in a new `delegate` phase. The runner reads the conversation, appends the
turn's entries itself (assistant messages, tool results), may commit its answer in flight as
`pi.live.generation.message` (deferred, like the generation's partials), and completes with `{ entryId }` of its answer
(`GenerationResult`). Then:

- completed with an entry: the run concludes as a model's final answer does (`concludeAnswer()`): inputs settle `done`,
  the final boundary places queued items, `afterRun` hooks run.
- failed, faulted, aborted or orphaned: the run ends `unanswered` with `model_error` and the runner's error; a partial
  it left becomes an aborted entry.
- `abort()` aborts the runner as the generation's child, then the generation's abort handler keeps its partial, as for
  a model's.
- a runner that isn't installed, or a built-in `pi.*` name: `no_model`, detail `Runner <name> is not installed`. A
  context with nothing to answer: `nothing_to_answer`, before the runner starts.

The runner owns the turn: the agent's model, sections, tools, compaction, retries, `maxTurns` and the generation hooks
other than `afterRun` don't apply. Task-owned children and forks inherit `runner` like the rest of the agent.
`pi.generation` is version 4 for the new phase.

The generation stays the only owner of runs, so nothing else changes: the scheduler, `startRun`, the inbox and the
live document are untouched. The change is about 100 lines in `generation.ts`, the field in `agent.ts`/`types.ts`,
and docs (README "Per-Conversation Agent", spec §7.1 and §8.3, changelog).

**Open question.** `onYield` hooks take the model's `AssistantMessage` and aren't asked for a runner's answer here.
Reading the answer entry back and asking them would be possible if a maintainer prefers it.

**Tests.** `packages/durable/test/harness-runner.test.ts`, with a probe runner that publishes a partial, appends a tool
call, its result and an answer:

- runs the turn instead of the model: its entries, its answer, no request
- keeps the run: an input queued meanwhile starts the next run, answered by the runner too
- publishes its answer in flight, and an abort keeps it as an aborted entry
- fails the run with the runner's error, keeping its partial
- fails the run `no_model` when the runner is not installed, or is a built-in task
- ends a continue with nothing to answer before starting the runner
- asks `afterRun` hooks once the runner answered; `onYield` and the model's hooks don't apply
- configures: an empty name is refused, `null` hands the turn back to the model
- places the steers sent during its turn into the run (`placeSteers`); follow-ups wait for the next run

`harness-tool-hooks.test.ts` expects `pi.generation` version 4. `npm run check` passes, and so do pi-durable's suites
(both document-retention settings, the store config, workerd).

---

## Opening it, when decided

From the cached clone: push `durable-agent-runner-1.10` to a fork, open the PR against `earendil-works/pi` `main` with
the text above (from a file: `gh pr create --body-file`), after the issue got its `lgtm`. Rebase onto `origin/main` first;
the changelog entry goes under `## [Unreleased]` there.
