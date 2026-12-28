#!/bin/bash
# Two app processes against one daemon, which must outlive the first; then a third against a daemon of another protocol
# generation, which it restarts. Cleans up the daemon afterwards. `test/smoke.sh [area…]` runs only those areas and what
# they need (smoke/areas.mjs), the lot without: `pnpm check:diff` picks them by what a change touched.
set -e
cd "$(dirname "$0")/.."
# A heavy check: it waits for a slot (../scripts/check.ts), is stopped after 8 minutes (SUPEREGO_SMOKE_TIMEOUT, in
# seconds), and builds the app first if its sources changed. A pass is remembered: on the same inputs (the app and what
# it's built from, not docs or unit tests) it isn't run again, unless with --force.
[ "$SUPEREGO_CHECK_COMMAND" = test/smoke.sh ] || exec node ../scripts/check.ts --timeout SUPEREGO_SMOKE_TIMEOUT=480 --inputs smoke test/smoke.sh "$@"
# A Linux box without a display (a server, CI): under a virtual one, once it has its slot.
if [ "$(uname)" = Linux ] && [ -z "$DISPLAY" ] && [ -z "$WAYLAND_DISPLAY" ] && [ -z "$SUPEREGO_XVFB" ]; then
  command -v xvfb-run >/dev/null || { echo "smoke: no display, and no xvfb-run to make one" >&2; exit 1; }
  exec env SUPEREGO_XVFB=1 xvfb-run -a bash "$0" "$@"
fi
AREAS=$(node test/smoke/areas.mjs "$@") || exit 2
has() { [[ " $AREAS " == *" $1 "* ]]; }
[ $# = 0 ] || echo "smoke: areas $AREAS"
node scripts/build.ts
node test/smoke/bundle.mjs
# Beside the app's runs, needing nothing of them nor they of it, each with a data folder of its own: `superego extension
# new` and `test` with only what the build carries, out of the repo's reach; and the providers' OAuth flows, which pi
# loads by a path the bundle can't follow, loading in the build. Their results are checked once the app's runs pass.
BESIDE=$(mktemp -d)
AUTHOR_TEST= OAUTH=
if has author; then bash test/author-test.sh > "$BESIDE/author-test" 2>&1 & AUTHOR_TEST=$!; fi
if has oauth; then bash test/oauth.sh > "$BESIDE/oauth" 2>&1 & OAUTH=$!; fi
# What runs beside, passed or failed: its output, and whether it passed.
beside() { wait "$2" && cat "$BESIDE/$1" || { echo "$1 failed:"; cat "$BESIDE/$1"; return 1; }; }
unset ANTHROPIC_API_KEY ANTHROPIC_OAUTH_TOKEN OPENAI_API_KEY GEMINI_API_KEY OPENROUTER_API_KEY
export SUPEREGO_HOME="$(mktemp -d)" SUPEREGO_MODEL=faux SUPEREGO_HEADLESS=1
# Threads start in the home folder (made a project as the smoke starts: the sidebar lists a project's threads); those
# outside any project, Superego's at the sidebar's foot, start in a folder of their own (smoke/outside.mjs).
export SUPEREGO_CWD="$SUPEREGO_HOME"
# A recorded agent that asks the user something, then uses the answer: offered as the model "replay/replay".
export SUPEREGO_REPLAY="$SUPEREGO_HOME/ask.jsonl" SUPEREGO_REPLAY_SPEED=0
# Skills from a folder of the test's own, not this machine's ~/.agents.
export SUPEREGO_AGENTS="$SUPEREGO_HOME/agents"
# ssh's socket directory, when the data dir's path is too long for one: the test's own, not the shared /tmp.
export XDG_RUNTIME_DIR="$SUPEREGO_HOME/run"
mkdir -p "$SUPEREGO_AGENTS/skills/smoke-skill"
printf -- '---\nname: smoke-skill\ndescription: Checks the smoke.\n---\n\nSay smoke.\n' > "$SUPEREGO_AGENTS/skills/smoke-skill/SKILL.md"
# A user profile: every thread here starts with it, loaded by the daemon on Electron's own Node.
mkdir -p "$SUPEREGO_HOME/profiles/default/ui"
cat > "$SUPEREGO_HOME/profiles/default/profile.ts" <<'PROFILE'
import { defineProfile } from 'superego'
export default defineProfile({ description: 'smoke', prompt: 'Be brief.', ui: ['./ui/badge.ts'] })
PROFILE
# Its UI, loaded by the window at runtime: a badge in the header of its threads.
cat > "$SUPEREGO_HOME/profiles/default/ui/badge.ts" <<'UI'
import { defineUiExtension, h } from 'superego/ui'
import { label } from './label.ts'
export default defineUiExtension({
  name: 'badge',
  setup(superego) {
    superego.view('badge.label', { title: 'Badge', context: 'thread', fits: ['header'], default: 'header',
      component: ({ thread }) => h('span', { className: 'smoke-badge' }, `${label}: ${thread.title}`) })
    // One that throws as it draws until the smoke says otherwise: it shows that it failed, in its own place, and the
    // rest of the window carries on.
    superego.view('badge.crash', { title: 'Crash', context: 'thread', fits: ['header'], default: 'header', component: () => {
      if (!globalThis.__smokeFixed) throw new Error('smoke crash')
      return h('span', { className: 'smoke-fixed' }, 'fixed')
    } })
    // A mark on its threads' rows, styled by a rule the second machine's default brings too, for its own.
    superego.style('.smoke-scoped { color: rgb(0, 128, 0); }')
    superego.slot('thread.badge', () => h('span', { className: 'smoke-scoped' }))
  },
})
UI
printf "export const label: string = 'profile ui'\n" > "$SUPEREGO_HOME/profiles/default/ui/label.ts"
# Another user profile whose UI marks its threads' rows in the sidebar: shown after a reopen without opening one.
mkdir -p "$SUPEREGO_HOME/profiles/marked/ui"
cat > "$SUPEREGO_HOME/profiles/marked/profile.ts" <<'PROFILE'
import { defineProfile } from 'superego'
export default defineProfile({ description: 'marked', ui: ['./ui/mark.ts'] })
PROFILE
cat > "$SUPEREGO_HOME/profiles/marked/ui/mark.ts" <<'UI'
import { defineUiExtension, h } from 'superego/ui'
export default defineUiExtension({
  name: 'mark',
  setup(superego) { superego.slot('thread.badge', ({ thread }) => h('span', { className: 'smoke-mark' }, `marked: ${thread.title}`)) },
})
UI
# The second machine's own default profile, with UI too: it runs in this window only once allowed here.
mkdir -p "$SUPEREGO_HOME/second/profiles/default/ui"
cat > "$SUPEREGO_HOME/second/profiles/default/profile.ts" <<'PROFILE'
import { defineProfile } from 'superego'
export default defineProfile({ description: 'remote', ui: ['./ui/badge.ts'] })
PROFILE
cat > "$SUPEREGO_HOME/second/profiles/default/ui/badge.ts" <<'UI'
import { defineUiExtension, h } from 'superego/ui'
import { label } from './label.ts'
export default defineUiExtension({
  name: 'remote-badge',
  setup(superego) {
    superego.view('remote-badge.label', { title: 'Remote badge', context: 'thread', fits: ['header'], default: 'header', component: () => h('span', { className: 'remote-badge' }, label) })
    superego.style('.smoke-scoped { color: rgb(255, 0, 0); }')
    superego.slot('thread.badge', () => h('span', { className: 'smoke-scoped' }))
  },
})
UI
printf "export const label: string = 'remote ui'\n" > "$SUPEREGO_HOME/second/profiles/default/ui/label.ts"

# Project and browser can run with or without images: match their turns by prompt before the unscoped ones.
cat > "$SUPEREGO_REPLAY" <<'TURNS'
{"thread":"Publish the release checklist","at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"toolCall","id":"publish","name":"publish_artifact","arguments":{"path":"checklist.md","title":"Release checklist","summary":"Checks before shipping."}}],"stopReason":"toolUse"}}
{"thread":"Publish the release checklist","at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"text","text":"Published the checklist."}],"stopReason":"stop"}}
{"thread":"Drive the kept page","at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"toolCall","id":"drive-1","name":"browser_snapshot","arguments":{}}],"stopReason":"toolUse"}}
{"thread":"Drive the kept page","at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"toolCall","id":"drive-2","name":"ask_user","arguments":{"question":"Anything to change on the page first?","options":["No, go on"]}}],"stopReason":"toolUse"}}
{"thread":"Drive the kept page","at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"toolCall","id":"drive-3","name":"browser_snapshot","arguments":{}}],"stopReason":"toolUse"}}
{"thread":"Drive the kept page","at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"toolCall","id":"drive-4","name":"browser_wait","arguments":{"text":"never there","timeout":30000}}],"stopReason":"toolUse"}}
{"thread":"Drive the kept page","at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"text","text":"The page is yours for now."}],"stopReason":"stop"}}
{"thread":"Drive the kept page","at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"toolCall","id":"drive-5","name":"browser_snapshot","arguments":{}}],"stopReason":"toolUse"}}
{"thread":"Drive the kept page","at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"text","text":"Went on with the page."}],"stopReason":"stop"}}
{"thread":"Open the gated page","at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"toolCall","id":"gated-1","name":"browser_navigate","arguments":{"url":"https://gated.example/"}}],"stopReason":"toolUse"}}
{"thread":"Open the gated page","at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"toolCall","id":"gated-2","name":"browser_wait","arguments":{"text":"never there","timeout":30000}}],"stopReason":"toolUse"}}
{"thread":"Open the gated page","at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"text","text":"The page is yours for now."}],"stopReason":"stop"}}
{"at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"toolCall","id":"ask-1","name":"ask_user","arguments":{"question":"Which colour?","options":["red","blue"]}}],"stopReason":"toolUse"}}
{"at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"text","text":"Blue it is."}],"stopReason":"stop"}}
{"at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"text","text":"Noted for later."}],"stopReason":"stop"}}
TURNS
# Then an agent showing images (made by smoke.mjs): one alone, three in a grid (one gone by the time it's looked at),
# six in a carousel, and a very tall one and a very wide one alone. Then its answer, with images inline: by a path relative to its folder (the shots), by an
# absolute one in it, and one outside it.
S="$SUPEREGO_HOME/shots"
cat >> "$SUPEREGO_REPLAY" <<TURNS
{"at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"toolCall","id":"img-1","name":"show_images","arguments":{"images":[{"path":"$S/wide.png","caption":"The home page, at full width"}]}},{"type":"toolCall","id":"img-2","name":"show_images","arguments":{"title":"Before and after","images":[{"path":"$S/a.png","caption":"Before"},{"path":"$S/b.png","caption":"After"},{"path":"$S/gone.png","caption":"Gone"}]}},{"type":"toolCall","id":"img-3","name":"show_images","arguments":{"images":[{"path":"$S/1.png","caption":"First"},{"path":"$S/2.png","caption":"Second"},{"path":"$S/3.png","caption":"Third"},{"path":"$S/4.png"},{"path":"$S/5.png"},{"path":"$S/6.png","caption":"Last"}]}},{"type":"toolCall","id":"img-4","name":"show_images","arguments":{"images":[{"path":"$S/tall.png","caption":"A tall one"}]}},{"type":"toolCall","id":"img-5","name":"show_images","arguments":{"images":[{"path":"$S/panorama.png"}]}}],"stopReason":"toolUse"}}
{"at":0,"provider":"x","model":"x","message":{"role":"assistant","content":[{"type":"text","text":"Those are the screens.\\n\\n![The wide one](wide.png)\\n\\n![Before](file:$S/a.png) and ![Before, by its whole path]($S/a.png)\\n\\n![Elsewhere](/etc/elsewhere.png)"}],"stopReason":"stop"}}
TURNS
. test/run-app.sh
cleanup() {
  # What runs beside, if the app's runs ended first (it stops what it started as it ends).
  [ -z "$AUTHOR_TEST$OAUTH" ] || { kill $AUTHOR_TEST $OAUTH 2>/dev/null || true; wait $AUTHOR_TEST $OAUTH 2>/dev/null || true; }
  rm -rf "$BESIDE"
  stop_started
  rm -rf "$SUPEREGO_HOME"
  # The build as it was: the extra file gone, its build written in again (a failure may have left it in).
  if [ -e out/main/zz-smoke-restart.js ]; then
    rm out/main/zz-smoke-restart.js
    node -e "import('../packages/daemon/src/build.ts').then((b) => b.writeBuild('out/main'))"
  fi
}
trap cleanup EXIT
ELECTRON=node_modules/.bin/electron
export SUPEREGO_SMOKE_AREAS="$AREAS"
# The app's runs: every area of theirs needs the first thread (smoke/areas.mjs), so none without it.
if has threads; then
  run_app env SUPEREGO_SMOKE_PHASE=first $ELECTRON test/smoke.mjs
  kill -0 "$(cat "$SUPEREGO_HOME/daemon.pid" 2>/dev/null)" 2>/dev/null || { echo "daemon did not outlive the app"; exit 1; }
fi
if has restart; then run_app env SUPEREGO_SMOKE_PHASE=reopen $ELECTRON test/smoke.mjs; fi
# A daemon of another protocol generation in its place: it refuses the app, which offers to restart it all the same.
if has generation; then
  pid=$(cat "$SUPEREGO_HOME/daemon.pid")
  kill "$pid"
  i=0
  while kill -0 "$pid" 2>/dev/null && [ $i -lt 50 ]; do sleep 0.2; i=$((i + 1)); done
  export SUPEREGO_SOCKET="$SUPEREGO_HOME/generation.sock"
  rm -f "$SUPEREGO_HOME/daemon.pid"
  node test/old-generation.mjs "$SUPEREGO_SOCKET" "$SUPEREGO_HOME/daemon.pid" &
  i=0
  while [ ! -e "$SUPEREGO_HOME/daemon.pid" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
  run_app env SUPEREGO_SMOKE_PHASE=generation $ELECTRON test/smoke.mjs
fi
# Another install's daemon in its place: this build, run from another app's folder. The app says so, and switches it over
# to itself when asked, once no agent is working there.
if has owner; then
  pid=$(cat "$SUPEREGO_HOME/daemon.pid")
  kill "$pid"
  i=0
  while kill -0 "$pid" 2>/dev/null && [ $i -lt 50 ]; do sleep 0.2; i=$((i + 1)); done
  other="$SUPEREGO_HOME/Other.app/Contents/Resources/app.asar/out/main"
  mkdir -p "$other"
  ln -sf "$PWD/out/main/daemon.js" "$other/daemon.js"
  rm -f "$SUPEREGO_HOME/daemon.pid"
  # An agent at work in it, to switch while it works (refused, headless) and then not.
  cat > "$SUPEREGO_HOME/owner.jsonl" <<'TURNS'
{"at":0,"provider":"x","model":"x","thread":"hold on","message":{"role":"assistant","content":[{"type":"toolCall","id":"hold-1","name":"bash","arguments":{"command":"sleep 600"}}],"stopReason":"toolUse"}}
TURNS
  SUPEREGO_REPLAY="$SUPEREGO_HOME/owner.jsonl" ELECTRON_RUN_AS_NODE=1 $ELECTRON "$other/daemon.js" >> "$SUPEREGO_HOME/daemon.log" 2>&1 &
  i=0
  while [ ! -e "$SUPEREGO_HOME/daemon.pid" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
  run_app env SUPEREGO_SMOKE_PHASE=owner $ELECTRON test/smoke.mjs
fi
[ -z "$AUTHOR_TEST" ] || beside author-test $AUTHOR_TEST
[ -z "$OAUTH" ] || beside oauth $OAUTH
