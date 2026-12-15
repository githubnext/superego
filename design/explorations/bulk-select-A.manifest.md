# Bulk select, direction A: data manifest

Reference: `bulk-select.html?only=a` (direction A rendered alone; `&theme=dark` for dark). Built in
`packages/app/src/renderer/bundle.tsx` and `sidebar/held.ts`.

| Element | Field | Class | Decision |
|---|---|---|---|
| Card title, status glyph | `ThreadInfo.title`, `status` | ✅ Real | As drawn |
| Project icon and name | `ThreadInfo.project.icon`, `.name` | ✅ Real | As drawn (folder glyph without an icon) |
| Status word | `statusWord(status, quiet)` | ✅ Real (none while idle) | As drawn; idle shows none, as the sidebar |
| Last active ("20m") | `ThreadInfo.activeAt` | ✅ Real | As drawn |
| Machine | machine entry's label | ✅ Real | Added after the project where the window has several machines |
| "You" bubble (last user message) | none | ❌ Aspirational, 0% | Cut: no daemon method for last messages (follow-up) |
| Agent's last line | `status.msg` (a done thread's recap, a question, a failure) | ⚠️ Sometimes | Shown when present |
| — | `ThreadInfo.cwd`, `model`, `profile` | ✅ Real | Derived filler: folder, model · profile, so a sparse card still reads |

Deliberate deviations: the notice sits at the top right of the thread's place (its foot is the composer's); the
snooze icon is a clock, as the threads' own snooze button's; Snooze all offers the threads' own snooze choices
(snooze.tsx), Pick a time… among them.
