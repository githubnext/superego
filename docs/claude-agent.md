# Claude Agent and Antigravity (experimental)

Two experimental extensions run threads on an agent you installed yourself instead of Superego's: Claude Agent on
Claude Code, and [Antigravity](#antigravity) on Google's Antigravity CLI. Neither does anything until a thread is
started on it. Their switches are in Settings → Extensions & MCP, apart from the presets, and each has its own section
in Settings → Agents & Profiles.

## Claude Agent

A Claude Agent thread runs your installed Claude Code (`claude`) instead of Superego's agent, on Claude Code's own
sign-in, with Superego's transcript, panes, notifications and machines around it. Superego never reads its
credentials.

### Start one

Install Claude Code on the thread's machine and sign in there (`claude`, then `/login`). Then either:

- pick a Claude Agent model in New thread (Opus, Sonnet or Haiku; thinking is Claude Code's effort level). It runs on
  your `claude` profile, `{ agent: 'claude-agent' }`, made by model setup or the first such thread;
- or start a thread with any profile that says `agent: 'claude-agent'`.

A thread stays a Claude Agent thread for life.

Settings → Agents & Profiles → Claude Agent shows how the machine's Claude Code is signed in. Signed out, Open a terminal runs `claude`
beside the thread for you to `/login`; Check again resumes a turn that failed for it. If Claude Code is your default
and gets signed out or uninstalled, New thread says so and offers Set up models….

### What it gets

- Superego's thread, pane, question, UI, image and task tools, over MCP; the profile's `prompt`, after Claude Code's.
- Claude Code's own settings, skills, hooks and MCP servers (`~/.claude`), not [the machine's](mcp.md).
- The `superego` skill, and `superego` in its shell, acting as its thread.
- A folder's `.claude/`, `.mcp.json`, `CLAUDE.md` and `CLAUDE.local.md` once you allow them (the thread asks, and again
  after they change), since they can run commands. From a terminal: `superego do claude-agent.allow --cwd "$PWD"`.

Not Superego's models, compaction or coding tools, nor other extensions' tools and hooks.

### Permissions

A tool request, question or plan blocks the thread, with Allow, Deny and, where offered, Always allow (kept per
folder). Settings → Agents & Profiles → Claude Agent lists what's always allowed, by folder, to
revoke. A turn already running keeps a revoked permission until it ends, for messages you send meanwhile too; the next
turn asks again. A rate-limit warning shows over the message box.

Its settings:

| Setting | |
|---|---|
| Permission mode | for threads whose profile doesn't pick one: Auto (`auto`, default), Ask (`default`), Accept edits, Plan first, or Allow all (`bypassPermissions`). Claude Code's own `defaultMode` never applies |
| Threads at once | how many run at once on this machine (default 3); the rest wait |

### In a profile

```ts
import { defineProfile } from 'superego'
export default defineProfile({
  agent: 'claude-agent',
  prompt: 'Work in small commits.',
  claudeAgent: { permissionMode: 'acceptEdits', model: 'sonnet', effort: 'high' },
})
```

| `claudeAgent` key | |
|---|---|
| `permissionMode` | `default`, `acceptEdits`, `plan`, `auto`, or `bypassPermissions` (over the one in Settings) |
| `settingSources` | Claude Code's `user`, `project`, `local`: narrows what it loads |
| `allowedTools`, `disallowedTools` | Claude Code's tool lists |
| `model`, `effort` | an alias or id; `low` … `max` |

See [Profiles](../packages/cli/skill/profiles.md#claude-agent).

### The binary and its environment

The daemon runs the `claude` on the login shell's `PATH`, or `SUPEREGO_CLAUDE`. It passes the daemon's environment
without Anthropic and Claude Code credentials (`ANTHROPIC_API_KEY` and the like), so Claude Code uses its own sign-in.

## Antigravity

An Antigravity thread runs your installed Antigravity CLI (`agy`), signed in with your Google account, over its Agent
Client Protocol (`agy acp`). Superego never reads its credentials.

- **Install and sign in** on the thread's machine: `curl -fsSL https://antigravity.google/cli/install.sh | bash`, then
  `agy acp --login`. Settings → Agents & Profiles → Antigravity shows `agy` there (its version, whether it's signed in,
  your plan's models); signed out, Open a terminal runs the sign-in beside a thread.
- **Start one** by picking an Antigravity model in New thread (your plan's, as `agy models` lists them). It runs on your
  `antigravity` profile, `{ agent: 'antigravity-agent' }`, made then; or start a thread with any profile that says
  `agent: 'antigravity-agent'`. A thread stays an Antigravity thread for life.
- **What it gets**: Antigravity's own model and tools; Superego's thread, pane, question, UI, image, task, process and
  browser tools, over MCP; the profile's `prompt`, appended to Antigravity's; and the thread's
  [MCP servers](mcp.md#which-threads-use-it), by the same rules as any thread's. Antigravity knows each as
  `superego-<name>`, apart from any of its own.
- **Permissions**: what it asks before doing (an MCP server's tools included) blocks the thread, with Allow, Deny and,
  where offered, Always. Its settings: Mode (Auto by default; Ask, Accept edits, Plan first, or Allow all, which asks
  nothing) for threads whose profile doesn't pick one, and Threads at once (default 3).

In a profile, `antigravityAgent: { mode, sandbox, model, effort }`; `sandbox: true` runs `agy acp --sandbox`, its
terminal restricted. See [Profiles](../packages/cli/skill/profiles.md#antigravity-agent). The daemon runs `SUPEREGO_AGY`,
else `~/.local/bin/agy`, else the `agy` on the login shell's `PATH`.
