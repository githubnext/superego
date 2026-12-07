// The user's own Antigravity CLI, as an Antigravity thread runs it: their installed `agy` (never one Superego ships),
// signed in with its own `agy acp --login`. Superego never reads, keeps or passes on a Google credential: whether it's
// signed in is whether `agy models` can list the plan's models.
import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { LoginEnv } from '@superego/daemon'
import { EFFORTS, FALLBACK_MODELS, type AgyInstalled, type AgyModel, type Effort } from './shared.ts'

/** The daemon's own: it runs as Electron's Node, which nothing it starts should be. */
const OURS = /^ELECTRON_(RUN_AS_NODE|RENDERER_URL|NO_ATTACH_CONSOLE)$/

/** The environment `agy` runs with: the daemon's, without the daemon's own variables. */
export function agyEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) if (value !== undefined && !OURS.test(key)) out[key] = value
  return out
}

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

/** What `file` prints, run with `args` in `env` (stdout, stderr), or why it failed. */
function run(file: string, args: string[], env: Record<string, string>, timeout: number): Promise<{ stdout: string; stderr: string; error?: Error }> {
  return new Promise((done) => {
    execFile(file, args, { timeout, env }, (error, stdout, stderr) => done({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), ...(error ? { error } : {}) }))
  })
}

/** Whether what `agy` said means it isn't signed in. */
export const signedOutSaid = (text: string) => /please sign in|not signed in|not logged in|authentication required|login required/i.test(text)

/**
 * `agy` on this machine as a thread would run it: its version (`agy --version`), and whether it's signed in, with the
 * plan's models, as `agy models` lists them. Signed out, the models it last offered (`FALLBACK_MODELS`).
 */
export async function checkAgy(file: string, env: Record<string, string> = agyEnv(), timeout = CHECK_MS): Promise<Omit<AgyInstalled, 'installed' | 'path'>> {
  const [version, models] = await Promise.all([run(file, ['--version'], env, timeout), run(file, ['models'], env, timeout)])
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
