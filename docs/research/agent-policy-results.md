# Agent policy trials: fix held notes first

**Keep pi-durable and ordinary branches. Merge neither prototype.** The [plan](agent-execution-policy.md) asked two different questions. Changing the delivery contract helped in specific cases; changing how guards were ordered showed no additional benefit. Neither trial tested the agent loop. This is a source and assertion review of local commits; counts below are the trials’ reported results, not independent reruns or production rates.

A/B use direct checks, C/D ordered selectors; A/C keep the old contract, B/D change it. Both histories pin baseline assertions before the fix. The selectors share effects within each pair, so agreement cannot rule out shared bugs.

## Lead: a demonstrated loss window

On **both local and linked daemons**, A and C each passed 4/4 by reproducing failures: throwing before receiver invocation left no transcript copy and no held note; replacing Alpha with Beta just before deletion sent Alpha and erased Beta. The latter aborts and re-enters the store edit around a real replacement, not two racing database transactions.

B and D each passed 12/12. A persisted claim before send let Beta win that race. Across six ambiguous cases per variant (pre-send rejection, lost reply after acceptance, failed acknowledgement save × two transports), the receiver had respectively zero, one and one Alpha copies. Text and an unconfirmed board problem survived sender restart; no new attempt over four tick intervals. This trades possible loss for **manual resolution**, blocking successors. Retrying unknown replies produced duplicates. Removing the revision guard still delivered Beta: only a new internal assertion caught the stale claim, not the transcript oracle.

**Next:** build the direct claim protocol separately. Fix two remaining counterexamples visible in `lead.ts`: board `lead.dropNote` takes only a lane, so a stale click can delete a replacement; remote archive calls `forget` before RPC and restores only the remote record on failure, losing unclaimed text. Require revision-aware drops, recoverable archive failures, visible orphan/claim resolution and migration before rollout. Test takeover after preflight, overlapping ticks, hard kills and disconnects; reconcile claims before downgrade. Matching endpoint counts on unequal suites are not seeded trace parity or proof of exactly-once delivery.

## Schedules: benefit depends on cancellation

13 five-minute ticks, cap 20, reload after tick three. First hit after two misses. Counts are **starts / accepted wakes / reminders**.

| Script | A/C | B/D |
| --- | --- | --- |
| Cancel promptly | 3/1/0 | 3/1/0 |
| Cancel after second wake | 4/2/0 | 3/1/0 |
| Never cancel | 13/11/0 | 3/1/0 |
| File appears, notify only | 13/0/11 | 3/0/1 |
| Continuous changed-output control | 13/12/0 | 13/12/0 |

Healthy opt-ins delivered once with no starts for ten more intervals. Prompt cancellation saves only a scripted cancel action. Virtual wakes aren't turns. A separate two-green-interval daemon check without cancellation saw two starts and scripted answers vs one, seeding the option in storage, not via public API.

No direct/ordered differences reported across five scripts and six save cuts per contract, or 600 paired ten-event tapes (100 seeds × three actions × two contracts). These compare **post-extraction** selectors, not historical binaries; tapes can end pending. All eight adjacent swaps were caught, evidence for tests, not maintainability. Reload after both channels accepted but completion save failed produced **two reminders and two wakes for one counted run** under either contract. Budget refusal after reminder instead discarded the hit, counting zero; resume checked anew.

**Next:** verify demand and cancellation frequency against process wait before building anything. If justified, use a direct opt-in with approval, editor/API and downgrade safeguards. Disclose partial delivery and require duplicate tolerance or receiver reconciliation. No measured model savings.

## Architecture gate: not met

Neither trial covers 100 seeds per scenario or real crash boundaries. Reopen only for recurring competing decisions at one boundary. Require safety and trace parity first, then ≥20% median paired change-time reduction, ≥3/4 blinded wins, extraction repaid within six changes and ≤1 ms added p95 over 1,000 warmed pairs without extra I/O or calls. Those measurements are absent; suite durations cannot substitute.

## Reproduce locally

Use separate disposable checkouts with workspace dependencies installed. Trial files are **not on main**; preserve the local refs. At each indicated commit, from its root in Bash:

```bash
# 32d779cad24d127d0927e10ceee092278f4f72d3
git show HEAD:docs/research/held-note-trial.md  # includes mutation commands
for v in A C B D; do
  timeout 110 python3 profiles/lead/test/held-trial.py "$v" 6d10fe45d0bcfa849701d391d3d26da72a9bbce9 || break
done

# 4d4258384399e2808bb5d898d092fbc51bc3e409
git show HEAD:docs/research/schedule-trial.md  # includes mutation commands
pnpm test extensions/schedules/test/{trial,scheduler,daemon}.test.ts --silent
# Original counts: run separately at 9d96425168d13fe4ebba6364aaadeb1116aa0f2c (A)
# and 9d385f56dc3a37b52032410851b89a2b3092c3fa (B)
pnpm test extensions/schedules/test/trial.test.ts
```
