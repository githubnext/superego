#!/usr/bin/env node
// `pnpm smoke:remote [ref] [area… | --force]`: the full smoke (app/test/smoke.sh) of a commit, run on another machine
// (workbox, a Linux box: smoke runs there under xvfb-run) instead of this Mac, its output streamed here, exiting with
// smoke's status. The ref defaults to HEAD; only what's committed is run, so uncommitted changes aren't in it. What
// follows the ref goes to smoke as is (areas, `--force` to run it again where a pass on the same inputs is remembered).
// `pnpm smoke:remote --clean` removes the scratch worktrees there.
//
// The commit goes there by git over ssh, pushed to a ref of its own in the checkout there (SUPEREGO_SMOKE_REPO, default
// ~/dev/superego), deleted again once a scratch worktree has it checked out. The scratch worktrees
// (~/.cache/superego-smoke/<n>) are reused, so their installs and builds carry over from run to run: one per run at a
// time, a second run at once taking the next. Their files are the commit's, anything else in them but what git ignores
// (node_modules, builds) cleared. Stopping this (Ctrl-C, or the ssh connection dropping) stops the run there.
//
// SUPEREGO_SMOKE_HOST picks the machine (default workbox): ssh must reach it without a prompt, and it needs git, mise
// (for Node and pnpm, by the checkout's mise.toml) and xvfb-run with Electron's libraries.
import { spawn, spawnSync } from 'node:child_process'
import { constants } from 'node:os'

const host = process.env.SUPEREGO_SMOKE_HOST || 'workbox'
const repo = process.env.SUPEREGO_SMOKE_REPO || 'dev/superego'

let args = process.argv.slice(2)
const clean = args[0] === '--clean'
let ref = 'HEAD'
if (!clean && args[0] && !args[0].startsWith('-') && git('rev-parse', '--verify', '--quiet', `${args[0]}^{commit}`).status === 0) [ref, ...args] = args
const resolved = git('rev-parse', '--verify', `${ref}^{commit}`)
if (resolved.status !== 0) fail(`smoke:remote: no commit ${ref}`)
const sha = resolved.stdout.trim()

// What the run there does: as the argument of `bash -c`, so its stdin stays the ssh connection's, read for when it closes.
const REMOTE = String.raw`
set -euo pipefail
sha=$1; repo=$2; clean=$3; shift 3
base=$HOME/.cache/superego-smoke
mkdir -p "$base"
cd "$HOME/$repo" 2>/dev/null || cd "$repo"
repo=$PWD
if [ "$clean" = 1 ]; then
  for wt in "$base"/[0-9]*; do
    [ -d "$wt" ] || continue
    if [ -e "$wt.lock" ] && kill -0 "$(cat "$wt.lock/pid" 2>/dev/null)" 2>/dev/null; then echo "smoke:remote: $wt is in use, left"; continue; fi
    git -C "$repo" worktree remove --force "$wt" 2>/dev/null || rm -rf "$wt"
    rm -rf "$wt.lock"
    echo "smoke:remote: removed $wt"
  done
  git -C "$repo" worktree prune
  exit 0
fi
# A scratch worktree of its own: the first not in use by another run (a run's lock is a folder with its pid).
i=0
while :; do
  lock=$base/$i.lock
  if mkdir "$lock" 2>/dev/null; then echo $$ > "$lock/pid"; break; fi
  if ! kill -0 "$(cat "$lock/pid" 2>/dev/null)" 2>/dev/null; then sleep 1; if ! kill -0 "$(cat "$lock/pid" 2>/dev/null)" 2>/dev/null; then rm -rf "$lock"; continue; fi; fi
  i=$((i + 1))
done
wt=$base/$i
trap 'rm -rf "$lock"' EXIT
echo "smoke:remote: $(hostname -s):$wt at $sha"
if [ -e "$wt/.git" ]; then
  git -C "$wt" checkout --quiet --force --detach "$sha"
  git -C "$wt" clean -fdq
else
  rm -rf "$wt"
  git -C "$repo" worktree add --quiet --detach "$wt" "$sha"
fi
git -C "$repo" update-ref -d "refs/smoke-remote/$sha"
cd "$wt"
mise=$HOME/.local/bin/mise
"$mise" trust --quiet "$wt/mise.toml" >/dev/null 2>&1 || true
eval "$("$mise" env -s bash)"
pnpm install --frozen-lockfile || { echo "smoke:remote: pnpm install failed"; exit 1; }
# Smoke in a process group of its own, stopped when the connection closes (this side's stdin ends: a background job's
# stdin is /dev/null unless it's given one).
exec 3<&0
setsid pnpm smoke "$@" < /dev/null &
smoke=$!
( while read -r _; do :; done; echo "smoke:remote: the connection closed, stopping the run"; kill -TERM -"$smoke" 2>/dev/null ) <&3 &
watcher=$!
status=0
wait "$smoke" || status=$?
kill "$watcher" 2>/dev/null || true
exit "$status"
`

const started = Date.now()
if (!clean) {
  if (ref === 'HEAD' && git('status', '--porcelain', '--untracked-files=no').stdout.trim()) console.error('smoke:remote: uncommitted changes aren\'t in the run, only HEAD')
  console.error(`smoke:remote: ${sha.slice(0, 10)} (${ref}) to ${host}`)
  const push = spawnSync('git', ['push', '--quiet', '--no-verify', `${host}:${repo}`, `+${sha}:refs/smoke-remote/${sha}`], { stdio: 'inherit', timeout: 300_000 })
  if (push.status !== 0) fail(`smoke:remote: couldn't push ${sha.slice(0, 10)} to ${host}:${repo} (${push.error?.message ?? `exit ${push.status}`})`)
}
const quote = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`
const env = process.env.SUPEREGO_SMOKE_TIMEOUT ? `SUPEREGO_SMOKE_TIMEOUT=${Number(process.env.SUPEREGO_SMOKE_TIMEOUT)} ` : ''
const command = `${env}bash -c ${quote(REMOTE)} smoke-remote ${[sha, repo, clean ? '1' : '0', ...args].map(quote).join(' ')}`
// stdin a pipe this keeps open: it closes as this exits, however it does, and the run there stops.
const ssh = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=30', host, command], { stdio: ['pipe', 'inherit', 'inherit'] })
let stopped: NodeJS.Signals | undefined
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => { stopped = signal; ssh.stdin.end(); ssh.kill(signal) })
ssh.on('error', (error) => fail(`smoke:remote: ssh: ${error.message}`))
ssh.on('exit', (code, signal) => {
  const status = stopped ? 128 + constants.signals[stopped] : code ?? 1
  const outcome = stopped ? 'stopped' : status === 0 ? 'passed' : `FAILED (exit ${status}${status === 255 ? ', ssh' : ''})`
  if (!clean) console.error(`smoke:remote: ${outcome} on ${host} at ${sha.slice(0, 10)} in ${Math.round((Date.now() - started) / 1000)}s`)
  process.exit(status)
})

function git(...args: string[]) {
  return spawnSync('git', args, { encoding: 'utf8' })
}

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}
