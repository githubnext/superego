# Held notes: claim before sending

**Research branch only.** Reproduced both losses on both transports. Pursue a local claim protocol, not ordered dispatch. Don't roll out this prototype. These are injected counterexamples, not incident rates or estimates of savings. Scope: Lead only, not the report outbox, scheduler or agent loop. See [plan](agent-execution-policy.md).

## Oracle and sequence

At `35573f61` both ticks read Alpha, remove by lane key, then send the snapshot. A replacement before removal should win; after claim a successor must remain separate. Only the winner can dispatch. An accepted note must be delivered, explicitly replaced/dropped or recoverable. A reply failure is not proof of non-delivery. Prove the difference using receiver transcript, not just sender state. The first lane commit records the baseline assertions and probes, run **before** changing Lead; passing A means reproducing the bug.

`held.test.ts` uses the actual profile daemon module with instrumented state and transport APIs, temporary daemon homes, scripted answers, FIFO-held bash, real lane_send and 100 ms ticks. Remote uses a second daemon, disposable Git project and machine link. No real model, user thread or external machine. The race aborts the first proposed removal inside the store callback before it commits, commits a replacement through a separate stored.update, then re-enters the original edit against the changed state. This schedules a writer deterministically, not two overlapping DB transactions. The overlap case separately runs a real second lane_send while the first transport promise is gated.

## Results

Rows for both apply independently on local and box. Tuple = transport attempts / Alpha transcript occurrences / Beta occurrences / outstanding claims before restart. No pending unclaimed text at observation except takeover. Dash = outside old-contract run.

| Injection | A and C | B and D |
|---|---|---|
| Both: throw instead of invoking receiver | 1/0/0/0 | 1/0/0/1 |
| Both: replace at removal | 1/1/0/0 | 1/0/1/0 |
| Both: invoke receiver then throw instead of returning reply | — | 1/1/0/1 |
| Both: throw before committing receipt removal | — | 1/1/0/1 |
| Local: free writer during dispatch | — | 2/1/1/0; Beta held while Alpha claimed |
| Local: lane starts another bash before send | — | 1/1/0/0; accepted while busy, drained after release |
| Box: injected taken response | — | 0 attempts, Alpha held |
| Box: one failed preflight thread.read | — | 1/1/0/0 after retry |

All six ambiguous cases per fixed variant showed an unconfirmed board problem before and after restarting the lead daemon on the same store. Original text persisted, zero new attempts and unchanged receiver counts through four more tick intervals. Four also exercised explicit clearing. The rejection probe knows it never called the receiver; Lead sees only an ordinary exception, so conservatively quarantines it too. In contrast a preflight exception **is** known to precede dispatch.

A/C 4/4 each, B/D 12/12 each. No differing normalized observation lines within pairs (`attempts`, replacement barrier, held/claim counts and transcript counts; takeover uses attempts and held). Example Vitest suite wall times A 4.68 s, C 5.11 s, B 16.07 s, D 15.29 s. Different suite sizes; not decision timings. Earlier B/D 26.43/23.42 s: don't draw speed conclusions.

## What changed

B (+125/−54 across Lead and shared types) assigns revisions on write, including legacy-note mutation. Busy and free writers and card replies enqueue through one path. The serialized edit checks snapshot identity and any prior claim, moves the note to `sending` with a fresh attempt ID and commits before IO. Recheck destination and availability; a failed preflight leaves a retry ahead of newer text. Only matching acceptance clears that attempt. Missing ownership confirmation fails closed for delivery. Active IDs are process-local; persisted claims without proven preflight failure never auto-replay. Drop only addresses unclaimed text. Board problems and console identify uncertainty; user-only CLI actions `lead.claims` (id) and `lead.clearClaim` (id, lane key, revision) allow inspection and explicit discard after checking the transcript. Clearing does not retract or resend. Reconcile before downgrade: old readers ignore `sending`.

C/D are disposable source substitutions, not a second running sender. Pure first-match selectors for missing/busy/available at the existing tick sites; D also checks ownership, unresolved claim and stale snapshot before generic claim under the same lock. IO, acknowledgment, waiting-note filtering and takeover/report processing unchanged within each pair. Most guards converge on waiting; precedence matters against the generic action, not between those guards. No measured reason to add the indirection.

Mutation: removing B's revision comparison / moving D's generic claim before stale **survived** both transcript-only race tests: the edit reads current Beta anyway. Added a boundary probe requiring no claim from the stale edit itself. Both mutants then failed both transports (a protocol violation, not demonstrated user harm). Treating an unknown reply as retryable in the common executor failed both lost-reply cases in each design: observed four attempts and four Alpha copies per case in the sampling window. Counts depend on timing. This measures tests, not architectural superiority.

## Reproduce

From this branch's root with installed workspace dependencies, Python 3 and `timeout`. A is the first lane commit, not the live main branch. The runner emits a temporary sibling module and removes it on exit. Normal tests exercise B directly.

```bash
set -o pipefail
base=$(git log -1 --format=%H --grep='^Research: reproduce lost held notes on both transports')
trial=profiles/lead/test/held-trial.py
for v in A C B D; do
  timeout 110 python3 "$trial" "$v" "$base" 2>&1 | tee "/tmp/held-$v" | tail -10 || break
done
for pair in 'A C' 'B D'; do
  set -- $pair
  diff <(rg 'attempts' /tmp/held-$1) <(rg 'attempts' /tmp/held-$2)
done
# Each expected to fail two assertions; inspect the reason, not just exit status.
for v in B D; do
  MUTATE=stale timeout 90 python3 "$trial" "$v" "$base" -t race
  MUTATE=receipt timeout 90 python3 "$trial" "$v" "$base" -t lost
done
timeout 120 pnpm test profiles/lead/test/held.test.ts
timeout 600 pnpm check:diff
```

## Not established

No hard process kill, physical disk fault, real socket partition, or receiver deduplication. Restart after a retained claim models the durable ambiguity, not every instruction cut. A takeover after the final check can still race acceptance. Repeated ticks and concurrent writers aren't two daemon owners. Missing local rows retain unclaimed text; remote removal still discards unclaimed text, including the existing forget-before-archive path if archiving fails. Revisit archive rollback, orphan visibility, stale board drops and legacy migration before shipping. CLI recovery is a research affordance; no visual changes or screenshot claim. Tested board data, not rendered recovery (harness warns about missing proof.ts and suggestions). No exhaustive drop/archive/takeover permutations, independent duplicate tick injection, seeded sequences, full priority mutation grid, usage/turn trace, warmed performance runs or blinded maintenance trials. No load or paid calls. The plan's rollout and architecture gates are **not** met.
