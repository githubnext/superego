# First match: schedule trial

**Keep ordinary branches.** For a repeated independent check with an explicit first-hit contract, stopping after delivery removed redundant work when cancellation was late or absent. It saved no starts or wakes against prompt cancellation. The ordered version saved nothing over the ordinary fix. This is a [policy experiment](agent-execution-policy.md), **not** a rollout or evidence of demand.

## What actually ran

First committed and ran the count oracle against the unchanged [scheduler](../../extensions/schedules/src/scheduler.ts) (A), then the ordinary opt-in (B), then extracted a common comparison point. In the final [trial](../../extensions/schedules/test/trial.test.ts), A/B are the direct selector without/with opt-in, C/D the ordered test selector without/with opt-in. The initial A and B commits freeze the unextracted implementations; their counts reproduced. Full trace comparisons are between contemporary variants, not recorded historical binaries.

One schedule, 5-minute virtual interval, 20-run cap, 13 ticks, reload after tick 3. Red twice then continuously green; file absent twice then present; continuous output changes every time. Unlimited healthy host budget. Old first-hit intent uses `until`; the script calls cancel after the first or second hit or not at all. No implicit agent for notify. New intent replaces prose with `stopOnMatch: true`, no cancel. Counts are **process starts / accepted wakes / reminders** (not administrative notices).

| Script | A = C | B = D | Explicit cancels old → new |
| --- | --- | --- | --- |
| CI prompt | 3 / 1 / 0 | 3 / 1 / 0 | 1 → 0 |
| CI one interval late | 4 / 2 / 0 | 3 / 1 / 0 | 1 → 0 |
| CI omitted | 13 / 11 / 0 | 3 / 1 / 0 | 0 → 0 |
| File appears, notify | 13 / 0 / 11 | 3 / 0 / 1 | 0 → 0 |
| Continuous `changed`, unchanged input | 13 / 12 / 0 | 13 / 12 / 0 | 0 → 0 |

First wanted hit at minute 15 after two misses (continuous: baseline then first change at minute 10). All healthy terminal cases delivered once, zero more starts over ten intervals. The prompt case removes the cancellation action, not necessarily a model turn. Late cancellation here means after another accepted wake, not a thread still busy.

Separate [daemon check](../../extensions/schedules/test/daemon.test.ts), A/B only: isolated test home, Processes with a tiny shell fixture appending a line per start, two green 10-minute intervals, scripted answers without cancellation. Seeded B in the stopped daemon's JSON rather than expose an API. Observed **2 vs 1** lines, transcript schedule inputs and answered turns; after restart 2 counted runs still live vs 1 ended `done`. Replay must be supplied on restart (initial setup timed out without it). These are actual scripted answers; the virtual host above only accepts wakes and simulates turn end. No provider, real user data, load or token-cost estimate.

## Precedence and differential evidence

Eligibility, manual overrides, routing, approvals, observation identity, serialization and effects stay in their existing owner. One choice per eligible pending schedule: observe receipt → check missing result → wait if wake blocked → terminal hit → generic fire. No rescan. Both use the same four derived booleans; `both` cannot even remind before idle. Only the selected terminal plan changes `next` to null and supplies `done` absent a stronger reason. The wake hears last run. Completion still waits for channel acknowledgements, not inference success.

- Zero paired differences on five episodes × two contracts, six save cuts × two contracts, and **600 paired tapes** (wake/notify/both × legacy/opt-in × seeds 1–100; ten events each). Seeded variations: skipped intervals, duplicate ticks, busy/free, restart, delayed results, stopped and matching/missing exits. Compared deterministic in-memory host traces including saves, observations, messages/context, attempts and change signals; tapes also compare accepted effects and final state. Synthetic strings only. Not 100 seeds for every named fault or a full cross-product; some tapes finish pending. Shared bugs can pass parity.
- Independent assertions cover paused manual budget bypass, cap and deadline reasons, timeout vs stopped, ten busy ticks coalescing, continuation, pending edits including opt-in on an old hit, pause/archive discard, stale observer and reused process ID. Disabling by an agent can require renewed approval; no start while waiting. `changed` without opt-in still runs. Existing scheduler and daemon tests also ran.
- **8/8 adjacent swaps killed**, four in each implementation. Receipt below check redispatched (equivalent to removing the guard); busy above check suppressed dispatch; terminal above busy leaked delivery; generic above terminal kept repeating. The list makes priority visible; direct returns were just as testable. This measures the oracles, not maintainability.

## Fault boundaries

These are simulated reloads from cloned successful saves, **not** OS kills. Same results for direct and ordered. One `both` firing, replayable process outcome, stable process + run receipt:

| Boundary | Observed |
| --- | --- |
| Fallback save refused before launch | No start; reload and tick start once. |
| Receipt save refused after launch | One start; reload finds paused warning, no redispatch. |
| Busy match save failed | Reobserve run on reload, one reminder then one wake. |
| Reminder accepted, wake throws, commit fails | Reload repeats reminder: two reminders, one wake. |
| Both accepted, completion save fails | Reload repeats both: two reminders, two wakes, one counted run. |
| Same failure, dirty process survives until successful tick | One of each, no repeat on subsequent reload. |

With successful error persistence, a thrown reminder retries before waking; a thrown wake retries alone. Budget refusal after a reminder instead pauses, drops the hit and counts zero; resume checks anew. No new dispatch ambiguity observed, but **terminal does not mean exactly once**. Require duplicate tolerance or a separate receiver reconciliation protocol. No lost-reply transport, real crash, concurrent daemon or mixed-version test.

## Decision and scope

Ordinary B changed production source by +15/−3 lines including validation/edit handling. Extracting the comparison point cost another +24/−6 plus the test-only rules. One policy change in the firing plan was sufficient; no evidence the extra indirection pays back. No blinded held-outs, author counterbalancing, timing/overhead benchmark or observed change frequency: the architecture adoption gates are **not met**. Nothing here tests model judgment, the agent loop or held notes.

Keep these prototypes on the lane. Before product work verify demand vs process wait, then handle schema/editor/listings/approval disclosure, partial delivery and downgrade safety. The prototype conservatively rejects even no-op non-label patches while pending with the option. An older daemon ignoring the field could resume repeats. No UI or public tool changes.

## Reproduce from lane tip

```sh
pnpm install --offline --frozen-lockfile  # if needed, with populated store
pnpm test extensions/schedules/test/trial.test.ts -t 'A/C' --disableConsoleIntercept
pnpm test extensions/schedules/test/{trial,scheduler,daemon}.test.ts --silent
pnpm check:diff
```

For original A and B run the trial file without `-t` at the first and second research commits on this branch. Expected fault injections log errors without `--silent`. To repeat mutations **only in a disposable clean copy** (rewrites and restores files, run from repo root):

```sh
python3 - <<'PY'
from pathlib import Path
import subprocess
trial = 'extensions/schedules/test/trial.test.ts'
for design, file, first in [('direct', 'extensions/schedules/src/scheduler.ts', '  if (f.receipt)'), ('ordered', trial, '  f => f.receipt')]:
    path = Path(file)
    original = path.read_text()
    lines = original.splitlines(True)
    start = next(i for i,line in enumerate(lines) if line.startswith(first))
    for offset, name in enumerate(['observe beats', 'check beats', 'busy beats terminal', 'terminal beats']):
        i = start + offset
        try:
            path.write_text(''.join(lines[:i] + [lines[i+1], lines[i]] + lines[i+2:]))
            test = design + ': ' + name
            r = subprocess.run(['pnpm','test',trial,'-t',test],capture_output=True,text=True,timeout=60)
            out = r.stdout + r.stderr
            assert r.returncode and test in out and 'AssertionError' in out, out[-1200:]
            print('killed:', test)
        finally:
            path.write_text(original)
PY
```
