#!/usr/bin/env node
// Runs a heavy check (tests, typecheck, smoke, screenshots) once a slot is free: at most SUPEREGO_CHECK_SLOTS (default
// 2; 0 for no limit) run at once on this machine, across every worktree, and none runs longer than its limit.
// `node scripts/check.ts [--timeout <VAR>=<seconds>] <command> [args…]`: the limit is $VAR if set, else the seconds
// given; without --timeout, SUPEREGO_CHECK_TIMEOUT (default 1200). A run over its limit is stopped with everything it
// started (its process group: SIGTERM, then SIGKILL 10s later) and exits 124.
//
// Each run takes a ticket, a file in ~/.superego/check-locks named by when it arrived, and runs once fewer than N live
// tickets are ahead of it: first come, first served. A ticket is live while its process is and keeps touching it; a
// crashed or killed run's ticket is cleared by whoever is waiting behind it. Commands run inside a slot don't take
// another (SUPEREGO_CHECK_SLOT is set for them).
//
// Nothing a run starts outlives it: when it ends, what's left of its process group is stopped, and so are the daemons
// it started (detached into sessions of their own): this checkout's processes writing a daemon.log in the temp folder,
// where tests keep their homes. Unless another check of this checkout is running, whose they might be.
//
// `--inputs <kind>` (tests, smoke: see INPUTS) remembers a pass: by a hash of what that kind of check reads (the files
// as they are now, committed or not, the installed packages, Node, the command and its arguments). Run again on the
// same inputs, in any worktree, it says it passed already and exits 0 without waiting for a slot. So it does after a
// clean rebase: on the same changes (the diff from where the branch leaves main, and its new files) onto a newer main, as
// AGENTS.md has it, that needs no checks again (main's own are the lead's). `--force` (anywhere in the arguments) or
// SUPEREGO_CHECK_FORCE=1 runs it all the same.
import { spawnSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { constants, homedir, tmpdir } from 'node:os'
import { basename, join, relative } from 'node:path'

/**
 * What each kind of check reads, as git pathspecs from the checkout's root. Leave out only what it can't: the docs and
 * the Markdown at the top but the changelog (nothing reads them); for tests, the public site; for smoke, the site, the
 * evals, the changelog, and the unit tests and their config (it runs the built app and its own scripts in app/test).
 */
const NOT_READ = [':(exclude)docs', ':(top,exclude)AGENTS.md', ':(top,exclude)README.md', ':(top,exclude)LICENSE', ':(top,exclude,glob)Dockerfile.site*']
const INPUTS: Record<string, string[]> = {
  // The site and the evals are projects of the root tsconfig.json too.
  typecheck: ['.', ...NOT_READ, ':(top,exclude)CHANGELOG.md'],
  // CHANGELOG.md and evals are read: packages/cli/test/repo-lint.test.ts checks them.
  tests: ['.', ...NOT_READ, ':(exclude)site'],
  smoke: ['.', ...NOT_READ, ':(exclude)site', ':(exclude)evals', ':(top,exclude)CHANGELOG.md', ':(exclude,glob)packages/*/test/**', ':(exclude,glob)extensions/*/test/**', ':(exclude,glob)profiles/*/test/**', ':(top,exclude)vitest.config.ts', ':(top,exclude)vitest.perf.config.ts'],
}

let argv = process.argv.slice(2)
let [limitVar, limitDefault] = ['SUPEREGO_CHECK_TIMEOUT', '1200']
let inputs: string | undefined
for (;;) {
  if (argv[0] === '--timeout') [limitVar, limitDefault] = argv[1]!.split('=') as [string, string]
  else if (argv[0] === '--inputs') inputs = argv[1]
  else break
  argv = argv.slice(2)
}
const force = argv.includes('--force') || process.env.SUPEREGO_CHECK_FORCE === '1'
if (inputs) argv = argv.filter((arg) => arg !== '--force')
const limit = Number(process.env[limitVar] || limitDefault)
const [command, ...args] = argv
if (!command || !(limit > 0) || (inputs !== undefined && !INPUTS[inputs])) {
  console.error(`usage: node scripts/check.ts [--timeout <VAR>=<seconds>] [--inputs ${Object.keys(INPUTS).join('|')}] <command> [args…] [--force]`)
  process.exit(2)
}
const slots = Number(process.env.SUPEREGO_CHECK_SLOTS ?? 2)
const dir = join(homedir(), '.superego', 'check-locks')
const HEARTBEAT = 5_000
const STALE = 60_000
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
const checkout = join(import.meta.dirname, '..')
const nested = Boolean(process.env.SUPEREGO_CHECK_SLOT)
const passes = join(homedir(), '.superego', 'check-passes')
const label = [command, ...args].join(' ')

if (!nested && process.env.SUPEREGO_THREAD && process.env.SUPEREGO_ALLOW_MAIN_CHECK !== '1' && mainCheckout()) {
  console.error(`${label}: refusing to run a check in the main checkout from an agent thread: every merge rewrites its files under a running check. Check main in a worktree of its own: git worktree add --detach <dir> main && cd <dir> && pnpm install (SUPEREGO_ALLOW_MAIN_CHECK=1 to run it here anyway)`)
  process.exit(2)
}

let key: string | undefined
let changes: string | undefined
let ticket: string | undefined
checkPass()
if (!nested) await takeSlot()
run()

function checkPass() {
  if (!inputs) return
  key = inputsKey(inputs)
  changes = changesKey(inputs)
  if (force) return
  const passed = readPass(key)
  if (passed) {
    console.error(`${label}: passed already at ${passed.commit} (${ago(passed.at)}, same ${inputs} inputs); --force to run it again`)
    process.exit(0)
  }
  const rebased = changes && readPass(changes)
  if (rebased) {
    console.error(`${label}: passed already at ${rebased.commit} (${ago(rebased.at)}, the same changes, rebased onto main since); --force to run it again`)
    process.exit(0)
  }
}

/** Take a ticket, and wait for a slot (with no limit, the ticket only says the run is there). */
async function takeSlot() {
  mkdirSync(dir, { recursive: true })
  const name = `${String(Date.now()).padStart(15, '0')}-${process.pid}`
  ticket = join(dir, name)
  writeFileSync(ticket, JSON.stringify({ pid: process.pid, cwd: process.cwd(), command: [command, ...args].join(' ') }), { flag: 'wx' })
  process.on('exit', release)
  for (const signal of SIGNALS) process.on(signal, () => process.exit(128 + constants.signals[signal]))
  // A heartbeat missed (the ticket cleared as this exits) costs nothing: the next one, or the exit, settles it.
  setInterval(() => { try { utimesSync(ticket!, new Date(), new Date()) } catch {} }, HEARTBEAT).unref()
  // Another run may have named its ticket just before this one but not written it yet.
  if (!(slots > 0)) return
  await sleep(100)
  let said = false
  for (;;) {
    const ahead = readdirSync(dir).filter((other) => /^\d+-\d+$/.test(other) && other < name).sort().filter((other) => live(join(dir, other)))
    if (ahead.length < slots) {
      // A check ahead may have passed, or the checkout changed, while we waited.
      if (said) checkPass()
      return
    }
    if (!said) {
      const running = ahead.slice(0, slots).map(describe).join(', ')
      console.error(`waiting for a check slot… (running: ${running})`)
      said = true
    }
    await sleep(500 + Math.random() * 500)
  }
}

/** Whether a ticket's run is still there; a dead one's ticket is cleared. */
function live(path: string): boolean {
  try {
    if (Date.now() - statSync(path).mtimeMs < STALE) {
      const { pid } = JSON.parse(readFileSync(path, 'utf8')) as { pid: number }
      process.kill(pid, 0)
      return true
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return false
    // Someone else's process, or a ticket its owner is writing right now.
    if (code === 'EPERM' || error instanceof SyntaxError) return true
  }
  // Cleared already, by another run waiting behind it.
  try { unlinkSync(path) } catch {}
  return false
}

function describe(name: string): string {
  try {
    const { cwd, command } = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { cwd: string; command: string }
    return `${basename(command.split(' ')[0]!)} in ${basename(cwd)}`
  } catch {
    return '?'
  }
}

function release() {
  // Cleared already: a run behind this one took it for a dead one's.
  if (ticket) try { unlinkSync(ticket) } catch {}
  ticket = undefined
}

function run() {
  // In a process group of its own, so that stopping it stops everything it started (Electron and its helpers, say).
  // Without what an agent started from the dev app inherits: ELECTRON_RUN_AS_NODE runs Electron as plain Node and
  // ELECTRON_RENDERER_URL loads the dev server's page instead of the build. What needs the first sets it itself.
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _renderer, ...env } = process.env
  const child = spawn(command!, args, { stdio: 'inherit', detached: true, env: { ...env, SUPEREGO_CHECK_SLOT: ticket ?? '1', SUPEREGO_CHECK_COMMAND: command } })
  // The group may be gone already, everything in it exited: nothing left to stop.
  const group = (signal: NodeJS.Signals) => { try { process.kill(-child.pid!, signal) } catch {} }
  // Ctrl-C reaches only this process now (the terminal's foreground group): it's passed on.
  for (const signal of SIGNALS) {
    process.removeAllListeners(signal)
    process.on(signal, () => group(signal))
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    console.error(`\n${[command, ...args].join(' ')}: still running after ${minutes(limit)}, stopping it (${limitVar}=<seconds> to allow longer)`)
    group('SIGTERM')
    setTimeout(() => group('SIGKILL'), 10_000).unref()
  }, limit * 1000)
  child.on('error', (error) => { console.error(`${command}: ${error.message}`); process.exit(127) })
  child.on('exit', async (code, signal) => {
    clearTimeout(timer)
    // What's left of its group: SIGKILL if it shrugged off SIGTERM on timing out.
    group(timedOut ? 'SIGKILL' : 'SIGTERM')
    if (!nested) await sweep()
    const status = timedOut ? 124 : signal ? 128 + constants.signals[signal] : code ?? 1
    if (status === 0 && key) remember(key)
    process.exit(status)
  })
}

/** Stop the test daemons this checkout left running (see the top), unless another check of it is running. */
async function sweep() {
  const others = readdirSync(dir).filter((name) => /^\d+-\d+$/.test(name) && join(dir, name) !== ticket && live(join(dir, name)))
  if (others.some((name) => { try { return (JSON.parse(readFileSync(join(dir, name), 'utf8')) as { cwd: string }).cwd.startsWith(checkout) } catch { return true } })) return
  const temp = [...new Set([tmpdir(), realpathSync(tmpdir()), '/tmp', '/private/tmp'])].map((path) => `n${path.replace(/\/$/, '')}/`)
  const daemons = () => {
    const ours = spawnSync('ps', ['-A', '-o', 'pid=,command='], { encoding: 'utf8' }).stdout.split('\n')
      .filter((line) => line.includes(`${checkout}/`)).map((line) => Number.parseInt(line)).filter((pid) => pid && pid !== process.pid)
    if (!ours.length) return []
    // Only these processes: lsof over every process on a busy machine takes minutes.
    const open = spawnSync('lsof', ['-a', '-p', ours.join(','), '-Fpn'], { encoding: 'utf8' }).stdout ?? ''
    const found = new Set<number>()
    let pid = 0
    for (const line of open.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1))
      else if (line.endsWith('/daemon.log') && temp.some((path) => line.startsWith(path))) found.add(pid)
    }
    return [...found]
  }
  let left = daemons()
  if (!left.length) return
  console.error(`stopping ${left.length} daemon${left.length === 1 ? '' : 's'} the check left running`)
  // One that's exited since it was found needs no stopping.
  for (const pid of left) try { process.kill(pid, 'SIGTERM') } catch {}
  for (let i = 0; i < 25 && left.length; i++) {
    await sleep(200)
    left = left.filter((pid) => { try { process.kill(pid, 0); return true } catch { return false } })
  }
  // Likewise: gone between the last look and now.
  for (const pid of left) try { process.kill(pid, 'SIGKILL') } catch {}
}

/**
 * The key of a check of `kind` here: a hash of its inputs' files as they are now (the index's blobs, and the content of
 * what's changed or new beside them), what's installed, Node, where it runs and the command.
 */
function inputsKey(kind: string): string {
  const specs = INPUTS[kind]!
  const files = new Map<string, string>()
  for (const entry of git('ls-files', '-s', '-z', '--', ...specs).split('\0')) {
    const match = /^\d+ ([0-9a-f]+) \d+\t(.+)$/s.exec(entry)
    if (match) files.set(match[2]!, match[1]!)
  }
  // What differs from the index in the work tree, and what's new: read as it is. A rename's line names the old path next.
  const status = git('--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...specs).split('\0')
  for (let i = 0; i < status.length; i++) {
    const [x, y, path] = [status[i]![0], status[i]![1], status[i]!.slice(3)]
    if (x === 'R' || x === 'C') i++
    if (!path || (y === ' ' && x !== '?')) continue
    const file = join(checkout, path)
    files.set(path, existsSync(file) && statSync(file).isFile() ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'gone')
  }
  const hash = createHash('sha256').update(JSON.stringify([kind, ...around()]))
  for (const path of [...files.keys()].sort()) hash.update(`${path}\0${files.get(path)}\0`)
  return hash.digest('hex')
}

/**
 * The key of a check of `kind` by its changes alone: a hash of the diff of its inputs from where this branch leaves main
 * (context lines and all, so a change of main's next to the branch's is a change), the content of its new files, and
 * what's installed, Node, where it runs and the command. None for a checkout with no changes of its own, or no main.
 */
function changesKey(kind: string): string | undefined {
  const specs = INPUTS[kind]!
  const base = spawnSync('git', ['merge-base', 'main', 'HEAD'], { cwd: checkout, encoding: 'utf8' })
  if (base.status !== 0) return undefined
  const diff = git('diff', '--binary', '--full-index', '--no-renames', base.stdout.trim(), '--', ...specs)
  const added = git('ls-files', '--others', '--exclude-standard', '-z', '--', ...specs).split('\0').filter(Boolean).sort()
  if (!diff && !added.length) return undefined
  const hash = createHash('sha256').update(JSON.stringify(['changes', kind, ...around()]))
  hash.update(diff)
  for (const path of added) {
    const file = join(checkout, path)
    hash.update(`\0${path}\0`)
    if (existsSync(file) && statSync(file).isFile()) hash.update(readFileSync(file))
  }
  return hash.digest('hex')
}

/** What a pass is of besides its files: the command, where it runs, Node, and what's installed. */
function around() {
  const installed = join(checkout, 'node_modules/.pnpm/lock.yaml')
  return [label, relative(checkout, process.cwd()), process.version, process.platform, process.arch,
    existsSync(installed) ? createHash('sha256').update(readFileSync(installed)).digest('hex') : '']
}

type Pass = { command: string; commit: string; at: number; cwd: string }

function readPass(key: string): Pass | undefined {
  try {
    return JSON.parse(readFileSync(join(passes, key), 'utf8')) as Pass
  } catch (error) {
    // None yet; an unreadable one (cut short as it was written) counts as none, and is written again on the next pass.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    return undefined
  }
}

/** Remember a pass, unless its inputs changed while it ran (then what passed isn't what's there now). */
function remember(key: string) {
  if (inputsKey(inputs!) !== key) {
    console.error(`${label}: passed, but its inputs changed while it ran, so the pass isn't remembered`)
    return
  }
  const head = git('rev-parse', '--short', 'HEAD').trim()
  const dirty = git('--no-optional-locks', 'status', '--porcelain', '--', ...INPUTS[inputs!]!).trim() !== ''
  mkdirSync(passes, { recursive: true })
  const pass = JSON.stringify({ command: label, commit: dirty ? `${head} with uncommitted changes` : head, at: Date.now(), cwd: process.cwd() } satisfies Pass)
  writeFileSync(join(passes, key), pass)
  // By its changes too, for the same changes rebased.
  if (changes) writeFileSync(join(passes, changes), pass)
  // Passes older than two weeks are of trees long gone.
  for (const name of readdirSync(passes)) {
    // Gone already: another run pruned it.
    try { if (Date.now() - statSync(join(passes, name)).mtimeMs > 14 * 86_400_000) rmSync(join(passes, name), { force: true }) } catch {}
  }
}

/** Whether this is the repository's main checkout rather than a worktree of it (not a git checkout at all: no). */
function mainCheckout(): boolean {
  const result = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], { cwd: checkout, encoding: 'utf8' })
  if (result.status !== 0) return false
  const [gitDir, commonDir] = result.stdout.trim().split('\n').map((path) => realpathSync(path))
  return Boolean(gitDir) && gitDir === commonDir
}

function git(...args: string[]): string {
  const result = spawnSync('git', args, { cwd: checkout, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout
}

function ago(at: number) {
  const m = Math.round((Date.now() - at) / 60_000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`
}

function minutes(seconds: number) {
  return seconds % 60 ? `${seconds}s` : `${seconds / 60} min`
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
