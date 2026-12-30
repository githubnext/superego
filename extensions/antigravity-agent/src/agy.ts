// The user's own Antigravity CLI, as an Antigravity thread runs it: their installed `agy` (never one Superego ships),
// signed in with its own `agy acp --login`. Superego never reads, keeps or passes on a Google credential: whether it's
// signed in is whether `agy models` can list the plan's models.
import { spawn } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { LoginEnv } from '@superegotools/daemon'
import { withoutOwnVariables } from '@superegotools/daemon/own-env'
import { EFFORTS, FALLBACK_MODELS, type AgyInstalled, type AgyModel, type Effort } from './shared.ts'

/** The environment `agy` runs with: the daemon's, without the daemon's own variables (own-env.ts). */
export const agyEnv = (env: NodeJS.ProcessEnv = process.env): Record<string, string> => withoutOwnVariables(env)

const executable = (file: string) => access(file, constants.X_OK).then(() => true, () => false)

/** The first executable `agy` on `path`, if any. */
export async function onPath(path: string | undefined): Promise<string | undefined> {
  for (const dir of (path ?? '').split(delimiter).filter(Boolean)) {
    const file = join(dir, 'agy')
    if (await executable(file)) return file
  }
  return undefined
}

/**
 * Where the user's `agy` is: `given` (`<APPID>_AGY`, one of their choosing), else where its installer puts it
 * (`~/.local/bin/agy`), else on their login shell's PATH (`loginEnv`, the daemon's read of it), else on the daemon's.
 * Undefined when it isn't installed. Found nowhere and the login shell couldn't be read: why is the error.
 */
export async function findAgy(given?: string, loginEnv?: () => Promise<LoginEnv>, home = homedir()): Promise<string | undefined> {
  if (given) return given
  const installed = join(home, '.local', 'bin', 'agy')
  if (await executable(installed)) return installed
  const shell = loginEnv ? await loginEnv() : undefined
  const found = (shell && 'env' in shell ? await onPath(shell.env.PATH) : undefined) ?? await onPath(process.env.PATH)
  if (!found && shell && 'error' in shell) throw new Error(shell.error)
  return found
}

/** How long a look at `agy` may take: `agy models` asks Google. */
const CHECK_MS = 20_000
/** How long a check's process gets at each step of ending: from SIGTERM to SIGKILL, and from there (or its exit) for its output to close. */
const KILL_MS = 2_000

/**
 * What `file` prints, run with `args` in `env` (stdout, stderr), or why it failed. Settles by `timeout` and twice
 * `killMs` whatever it does: a process it started in a session of its own is out of our reach, and may hold its output
 * open for as long as it lives, so nothing waits on that (nor on `execFile`'s own timeout, which does).
 */
function run(file: string, args: string[], env: Record<string, string>, timeout: number, signal?: AbortSignal, killMs = KILL_MS): Promise<{ stdout: string; stderr: string; error?: Error }> {
  if (signal?.aborted) return Promise.resolve({ stdout: '', stderr: '', error: new Error('Aborted') })
  return new Promise((done) => {
    const detached = process.platform !== 'win32'
    const child = spawn(file, args, { env, detached, stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk))

    let settled = false
    /** Why it was told to end, if it was. */
    let ended: Error | undefined
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let closeTimer: ReturnType<typeof setTimeout> | undefined

    const send = (sig: NodeJS.Signals) => {
      if (detached && child.pid) {
        try {
          process.kill(-child.pid, sig)
          return
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') return
        }
      }
      child.kill(sig)
    }
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      clearTimeout(killTimer)
      clearTimeout(closeTimer)
      signal?.removeEventListener('abort', onAbort)
      done({
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        ...(error ? { error } : {}),
      })
    }
    const failure = () => {
      if (ended) return ended
      if (child.signalCode) return new Error(`Killed by ${child.signalCode}`)
      return child.exitCode === 0 ? undefined : new Error(`Exited with code ${child.exitCode}`)
    }
    /** Its output has a while yet to close; then go on with what it said, letting go of the pipes. */
    const closeSoon = () => {
      closeTimer ??= setTimeout(() => {
        send('SIGKILL')
        child.stdout.destroy()
        child.stderr.destroy()
        child.unref()
        finish(failure())
      }, killMs)
    }
    const end = (why: Error) => {
      if (ended) return
      ended = Object.assign(why, { killed: true })
      send('SIGTERM')
      killTimer = setTimeout(() => { send('SIGKILL'); closeSoon() }, killMs)
    }
    const onAbort = () => end(new Error('Aborted'))
    const timeoutTimer = setTimeout(() => end(new Error(`Command timed out: ${file} ${args.join(' ')}`)), timeout)
    timeoutTimer.unref()
    signal?.addEventListener('abort', onAbort, { once: true })

    child.on('error', finish)
    child.once('exit', () => { clearTimeout(timeoutTimer); closeSoon() })
    child.once('close', () => finish(failure()))
  })
}

/** Whether what `agy` said means it isn't signed in. */
export const signedOutSaid = (text: string) => /please sign in|not signed in|not logged in|authentication required|login required/i.test(text)

/**
 * `agy` on this machine as a thread would run it: its version (`agy --version`), and whether it's signed in, with the
 * plan's models, as `agy models` lists them. Signed out, the models it last offered (`FALLBACK_MODELS`).
 */
export async function checkAgy(file: string, env: Record<string, string> = agyEnv(), timeout = CHECK_MS, signal?: AbortSignal, killMs = KILL_MS): Promise<Omit<AgyInstalled, 'installed' | 'path'>> {
  const [version, models] = await Promise.all([run(file, ['--version'], env, timeout, signal, killMs), run(file, ['models'], env, timeout, signal, killMs)])
  const number = /\d+\.\d+\.\d+\S*/.exec(version.stdout)?.[0]
  const said = `${models.stdout}\n${models.stderr}`
  const listed = parseModelsOutput(models.stdout)
  const base = number ? { version: number } : {}
  if (!models.error && listed.length) return { ...base, loggedIn: true, models: listed }
  if (signedOutSaid(said)) return { ...base, loggedIn: false, models: FALLBACK_MODELS }
  const why = models.error
    ? (models.error as Error & { killed?: boolean }).killed ? `agy models took over ${timeout / 1000}s` : lastLine(said) ?? models.error.message
    : 'agy models listed none'
  return { ...base, loggedIn: false, models: FALLBACK_MODELS, error: why }
}

const lastLine = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean).at(-1)

/** Effort levels as `agy models` writes them (`XHigh`), each as Superego says it. */
const LEVEL = new Map<string, Effort>(EFFORTS.map((e) => [e, e]))

/**
 * `agy models`' lines (`<modelId>\t<label>`: `gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)`) as the model menu offers
 * them: one per base model, in the order first listed, with the levels listed for it, ordered as `EFFORTS`. A model
 * without a level suffix is one of its own, taking none. Other lines (`Fetching available models...`) aren't models.
 */
export function parseModelsOutput(stdout: string): AgyModel[] {
  const models = new Map<string, { label: string; thinking: Set<Effort> }>()
  for (const raw of stdout.split('\n')) {
    const line = raw.replace(/\r$/, '')
    const tab = line.indexOf('\t')
    if (tab <= 0) continue
    const id = line.slice(0, tab).trim()
    const name = line.slice(tab + 1).trim()
    if (!id || /\s/.test(id)) continue
    const suffix = /^(.+)-([a-z]+)$/.exec(id)
    const level = suffix ? LEVEL.get(suffix[2]!) : undefined
    const value = level ? suffix![1]! : id
    const label = level ? name.replace(/\s*\([^)]*\)\s*$/, '') || value : name || id
    const model = models.get(value) ?? models.set(value, { label, thinking: new Set() }).get(value)!
    if (level) model.thinking.add(level)
  }
  return [...models].map(([value, { label, thinking }]) => ({ value, label, thinking: EFFORTS.filter((e) => thinking.has(e)) }))
}

/** The message for a machine without `agy`. */
export const NOT_INSTALLED = "Antigravity isn't installed on this machine: see antigravity.google"
