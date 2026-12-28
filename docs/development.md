# Developing Superego

[AGENTS.md](../AGENTS.md) has the house rules and which checks to run when. [design.md](design.md) describes the
architecture; [the skill's `bundled` topic](../packages/cli/skill/bundled.md) adding a bundled extension.

## Commands

```sh
pnpm install
pnpm dev                # the app; its daemon lives in ~/.superego
pnpm dev --fresh        # the app as it comes: a new, empty data dir (or --home <dir> for one of your own)
pnpm typecheck          # tsc -b (TypeScript 7, native), incremental
pnpm test [paths…]      # unit + daemon/CLI end to end, with scripted models; a file or folder alone
pnpm test:related <file…>   # the tests that import these files
pnpm check:diff         # what the branch's diff needs, once: typecheck, the tests near a change, its smoke areas (--plan: say which)
pnpm smoke <area…>      # the app end to end, headless (nothing reaches the screen); an area alone, or all of them; --force: again
pnpm smoke:remote [ref] # the full smoke of a commit, on workbox (SUPEREGO_SMOKE_HOST), its output here
pnpm test:perf          # the performance tests
pnpm profile:daemon <dir> [scenario…]        # the daemon under load, profiled (scripts/profile-daemon.ts)
pnpm --filter superego showcase /tmp/shots   # scripted threads, screenshotted
app/test/look.sh /tmp/shots [script…]        # the window in the states the design covers, screenshotted
pnpm ui:playground      # the component kit's playground (packages/ui)
pnpm clips example      # a clip of the app, recorded as MP4 and GIF into /tmp/superego-clips (app/test/clips/README.md)
pnpm --filter superego package               # Superego.app in app/dist, signed ad hoc for this Mac
pnpm bundle             # …signed with a Developer ID and notarized (see releasing.md)
pnpm release 0.4.0      # main, notarized, tagged and published as a GitHub release (releasing.md)
pnpm link:cli           # `superego` on your PATH (~/.local/bin/superego -> app/bin/superego.ts)
pnpm --filter @superegotools/site dev   # the docs site, with live reload
pnpm eval               # how well agents extend Superego (evals/README.md)
```

Tests, typecheck, smoke, showcase, look and clips take turns across the machine (two at a time;
`SUPEREGO_CHECK_SLOTS`), each stopped after a while (smoke and showcase 8 minutes, clips 10: `SUPEREGO_SMOKE_TIMEOUT`
and the like, in seconds). Tests, typecheck and smoke remember a pass: on the same inputs, in any worktree, they say so and don't run
again (`--force` to). Smoke and the screenshot scripts
build the app only when its sources changed. Run tests through `pnpm test`, not `vitest` straight: it refuses, as it
wouldn't wait for a slot.

Before merging, run `pnpm check:diff` on the branch and `pnpm test:perf` for performance changes. An ordinary
push still needs permission, but doesn't require the full test or smoke suite. Follow CI for the pushed commit in
the background, report failures promptly and prioritize fixing them.

GitHub Actions runs `pnpm typecheck`, `pnpm test` and the site's build on every push to `main` and every pull request
to it, on Linux ([.github/workflows/ci.yml](../.github/workflows/ci.yml)). It doesn't run Electron smoke tests.

Before a [release](releasing.md), both full suites must pass afresh on the release commit: `pnpm test --force`
from that checkout and `pnpm smoke:remote <commit> --force` on workbox. A green CI run doesn't replace either.

After changing daemon code, `superego daemon restart` runs it (the dev app offers the same).

## Layout

| | |
|---|---|
| `app` | the Superego app: Electron main, window, daemon entry, the `superego` command, icons |
| `packages/protocol` | the contract: methods, JSON-RPC peer, actions, status; blocks (the JSON UI agents and data views draw) |
| `packages/settings` | the settings registry, used by daemons (per machine) and the app |
| `packages/daemon` | the daemon: pi-durable harness, threads, files, profiles, models and sign-in; the daemon half of the extension API |
| `packages/client` | reaching daemons: local socket, ssh, any stdio command; the machine list |
| `packages/cli` | the command line, and the skill (`packages/cli/skill`) |
| `packages/ui` | component kit and design tokens |
| `packages/app` | main process, window, preload, build and packaging; panes, the editor, All threads, notifications; the blocks renderer; the UI half of the extension API |
| `packages/sdk` | what an extension's author imports: `superego`, `superego/ui`, `superego/testing`, `superego/unstable` |
| `site` | the website and docs, built from `docs/` and the skill (`site/pages.ts`) |
| `evals` | agents extending Superego with only the skill and docs, scored |

The bundled extensions, in `extensions/`. Required ones can't be turned off; the rest can, per machine (Settings →
Extensions & MCP) or per profile (`without`).

| Extension | Purpose |
|---|---|
| `threads` | a thread's details and model, the thread tools' rows and `thread:` links (UI; required) |
| `worktrees` | a git worktree of its own for a thread that asks; the branch in the title bar (required) |
| `thread-tools` | the agent's `thread_*` tools |
| `thread-reports` | a thread started by another tells it when it finishes, fails or waits on a question |
| `superego-agent` | Superego's own agent: one hidden thread per machine, its prompt and setup tools |
| `agent-ui` | `ask_user`, `ask_ui`, `show_ui`, `open_ui`/`update_ui`: questions and blocks from the agent |
| `decisions` | a project's decisions: `decide` and `decision_fix`, and an answer its asker keeps as one (`decisions.keep`), each machine its own threads' (`kept.ts`; what may happen to one, `records.ts`), what stands told to new agents, the card in threads and the section on Lead's board, folded away there as the board's cleared (`decisions.clearFrom`), Clear decisions… (asked first, the user's alone); `superego do decisions.list` |
| `git` | Changes (`⌘⇧D`): the thread's folder's changes, drawn by the kit's diffs (@pierre/diffs, loaded only when shown), each file's patch read as it's scrolled to |
| `github` | a thread's pull requests: attached by `gh pr create`, its branch or by hand; their state in the title bar and sidebar, their own pane (with the description and conversation, and the files changed with their diffs, drawn by the kit's diffs as Changes draws them), `pr_view` |
| `browser` | Browser: a web page or an HTML file the agent wrote, beside the thread, and the agent's `browser_*` tools to use its page |
| `files` | the file tree beside the editor and quick open (`⌘P`) |
| `images` | `show_images`, and the images in the thread |
| `canvas` | Canvas: a board beside a thread of pages captured, images made from prompts (the image models the user sets up in Settings → Models & Providers → Image models, as `provider/model`: OpenAI's Images API or ChatGPT plan, Google's Nano Banana, OpenRouter's Images API, Replicate's predictions (each model's inputs mapped, any `owner/name` by its prompt alone); each provider behind one seam in `images.ts`, with what each model takes, its shapes, qualities and references, and OpenRouter's list kept by `catalog.ts`; picked per prompt; the prompt on the board between its references and its images, to edit and run again) and images dropped or pasted in, to move, mark up, prompt from and send to the agent, with the agent's notes to read and comment on; `canvas_add`, `canvas_generate`, `canvas_read`, `canvas_resolve` |
| `unread` | `⌘U` and `⌘.`: what agents have for you that you haven't seen (UI) |
| `focus` | focus mode (`⌘⇧F`): the sidebar narrowed to the threads you focus (`⌘⌥F`) and what needs you (UI) |
| `links` | `⌃O`: the links in the thread (UI) |
| `mermaid` | ```` ```mermaid ```` blocks drawn as diagrams, by Pele, in threads and rendered files (UI) |
| `mentions` | `@` in the composer names another thread, a file, or an extension's thing (`composer.mention`) |
| `skills` | skills from `~/.agents/skills` and the project's `.agents/skills`: in the prompt, `$name` in the composer, a view listing them |
| `suggestions` | after each answer, what you might send next |
| `artifacts` | `publish_artifact` adds an item under Artifacts in the thread header. It should appear beside its thread. |
| `schedules-page` | View schedules across connected machines, pause or resume them and open their threads. Requires the shipped `schedules` extension on each machine you want to manage. |
| `schedules` | wake a thread or remind the user at a time, every so often or on the calendar (`schedule`); the clock in its header and on its row, its form, `/schedule`, every schedule on the machine |
| `tasks` | `task_start`/`task_finish`, and the transcript folded by task |
| `terminal` | a shell beside a thread, run by the machine; drawn by ghostty-web |
| `processes` | servers, watchers and long builds a thread (or a folder) runs, outliving the daemon; `process_*`, the chip, the Processes pane, reports when one ends |
| `mcp-servers` | MCP servers for the agents in threads ([mcp.md](mcp.md)) |
| `claude-agent` | threads that run the user's own Claude Code ([claude-agent.md](claude-agent.md)) |
| `antigravity-agent` | threads that run the user's own Antigravity CLI (`agy acp`), experimental |

Archiving a thread hides its schedules from live lists and counts for up to 30 days, then ends them.
Restoring the thread leaves previously active schedules paused. Choose Resume in the thread to skip missed repeats,
or Run now or Cancel for a missed one-time schedule. Manual pauses and command approvals still apply.
`schedules.list` includes held and ended records.

### Sidebar destinations

App extensions (not profiles) can register destinations with `api: '^5.84'`. Schedules registers a sidebar row in `setup(api)` with
`api.destination({ id, label, icon: <Icon size={15} aria-hidden />, count: Count, component: Page })`.
Use a unique id. `Count` is an optional React component (return a number or `null`); `Page` gets `{ close }`.
The shell provides the sheet, title, back navigation and error boundary. Use `useSelection().select` to open a thread.
Keep each page’s imports and styles in its own package.

## Environment

Besides the variables in [the command's docs](../packages/cli/skill/cli.md#environment), for tests and development:

| Variable | |
|---|---|
| `SUPEREGO_MODEL` | also `replay:<file>`: a recording as the default model |
| `SUPEREGO_REPLAY` | offer a recording as the model `replay/replay` beside the default |
| `SUPEREGO_RECORD` | append every real model answer to this JSONL file, for replaying later |
| `SUPEREGO_REPLAY_SPEED` | replay pace in tokens per second (default 120; 0 is instant) |
| `SUPEREGO_HEADLESS` | the app shows nothing: no window, Dock icon, notification or focus |
| `SUPEREGO_LOGIN_ENV` | `off`: the daemon doesn't read the login shell's environment as it starts |
| `SUPEREGO_UPDATE_FEED` | another update feed for a packaged app ([releasing.md](releasing.md#automatic-updates)) |

## A machine on main

A remote machine can run a checkout of `main` instead of a release ([machines](machines.md#install-superego-there)):

```sh
gh repo clone githubnext/superego ~/dev/superego && ~/dev/superego/scripts/install-machine.sh   # again to update
```

On a Mac with Superego.app, or a `~/.local/bin/superego` of another install, it refuses unless given `--checkout`.

It pulls, installs the dependencies (no Electron: the daemon runs on Node 22.18+, from mise when it's there) and builds
the window, then writes `~/.local/bin/superego` and restarts a running daemon. Update in the app runs it again.

## A registry mirror

`pnpm-lock.yaml` names only the public npm registry: integrity hashes, no tarball URLs, so pnpm fetches each package
from whatever registry the machine is configured with. A machine that can't reach registry.npmjs.org names its mirror
in its own pnpm config, never in the repo (a project `.npmrc` would override every machine's):

```sh
cd ~ && pnpm config set --global registry https://packagefeedproxy.microsoft.io/npm/
```

(or `registry=` in `~/.npmrc`, `PNPM_CONFIG_REGISTRY` for one shell, `SUPEREGO_REGISTRY` for one run of
install-machine.sh). A frozen install (`pnpm install --frozen-lockfile`, or any install in CI) never rewrites the
lockfile, and neither does a plain `pnpm install` while the manifests match it.

Adding or updating a dependency does resolve through the mirror, whose metadata names tarballs on another host and
often only sha1 hashes. `.pnpmfile.mjs` puts each package resolved that way back as registry.npmjs.org has it: no
tarball URL, npm's sha512, once npm's metadata for that version confirms the mirror's tarball is the same one. That
needs registry.npmjs.org's metadata (not its tarballs); where it can't be reached, the change fails, naming the
packages, and leaves the lockfile alone: make it with `--registry=https://registry.npmjs.org/`, or on a machine that
reaches npm. The lockfile records the pnpmfile's checksum, so a change to `.pnpmfile.mjs` goes with a `pnpm install`
that updates it. Resolving takes only versions a week old or more (`minimumReleaseAge` in `pnpm-workspace.yaml`), so a
mirror a few days behind npm carries all of them.

pnpm itself, where registry.npmjs.org is blocked, verifies the version `packageManager` pins against the registry in
its own config, not `NPM_CONFIG_REGISTRY` (`ERR_PNPM_PNPM_ENGINE_IDENTITY_UNVERIFIABLE`): set the mirror there as above.
