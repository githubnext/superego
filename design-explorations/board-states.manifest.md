# board-states: data manifest

Fixture: Hamster Farm 1.0 (the site's board shots). Classes from the code, not a dataset: Lead keeps no history to count.

| Element | Field / source | Class |
|---|---|---|
| Plan title, summary | `state.plan.title`, `.summary` | ✅ Real (gone after `board_clear`) |
| Now line, Doing | lead thread status, `board.own` via `Doing` | ✅ Real |
| Landed lanes | reports `merged`, plan `landed` | ✅ Real |
| Sha per landed lane | plan `landed: { sha }` only; Land's `tip` isn't kept per lane | ⚠️ Sometimes (lead-landed or planned-landed only) |
| +/− and files per plan | sum of reports' `changes` | ✅ Real (while reports stay) |
| Checks count | sum of reports' `proof.checks` | ✅ Real (while reports stay) |
| Push gate, "pushed" | a `gate` lane + its decision; "pushed" = gate passed | ⚠️ Sometimes (only when the lead plans a push gate) |
| origin/main tag, pushed sha | nothing tracks origin | ❌ Aspirational |
| Last plan after clear (E2, C2 strips) | `board_clear` drops plan and reports | ❌ Aspirational (needs a kept summary) |
| Lead's recent calls (E3 trail) | only the current call is known | ❌ Aspirational |
| Next scheduled check (E3) | lead's schedules (`knownOf`) | ✅ Real |
| "Opened by Lead" (T2) | panes don't record who opened them for this | ❌ Aspirational |
| Auto-close countdown, receipt (C3) | no `pane.close` caller; no receipt block | ❌ Aspirational |
