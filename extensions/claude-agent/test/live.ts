// A Claude Agent thread, end to end (live-*.test.ts): a daemon with the extension, a profile that picks it, and the
// user's own `claude` (skipped where it isn't installed) talking to a mock Messages API instead of Anthropic's, so
// nothing needs an account or costs anything. `claude` is started through a wrapper that writes down the environment it
// was given (to check no Anthropic credential reached it), then points it at the mock with a key of the mock's, in a
// config folder of its own. Each turn starts a real Claude Code, which is slow: the tests are in several files, which
// run side by side, each with its own mock and folder (`useClaudeAgent`).
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll } from 'vitest'
import type { LiveState } from '@earendil-works/pi-durable'
import type { ThreadInfo } from '@superegotools/protocol'
import { defineDaemonExtension, trusted } from '@superegotools/daemon'
import { testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import agentUi from '@superegotools/agent-ui/daemon'
import threadTools from '@superegotools/thread-tools/daemon'
import { threadReports } from '@superegotools/thread-reports/daemon'
import { claudeEnv } from '../src/claude.ts'
import { claudeAgent } from '../src/daemon.ts'
import { ANSWER, CLAUDE, WAITING, type Approval, type ClaudeCheck } from '../src/shared.ts'
import { mockAnthropic, type MockAnthropic } from './mock-anthropic.ts'

/** This checkout's `superego` command line. */
export const CLI = fileURLToPath(new URL('../../../app/bin/superego.ts', import.meta.url))
/** What stands between a test's `claude` and the SDK, to add what Claude Code would say (inject.mjs). */
export const INJECT = fileURLToPath(new URL('./inject.mjs', import.meta.url))
/** Its `superego` skill, as the app's daemon gives it. */
export const SKILL_DIR = fileURLToPath(new URL('../../../packages/cli/skill/', import.meta.url))

export const claude = (() => {
  try { return execFileSync('bash', ['-c', 'command -v claude'], { encoding: 'utf8' }).trim() || undefined } catch { return undefined }
})()

/** A profile that picks Claude Agent, with `claudeAgent` choices and instructions of its own when given. */
export const profileOf = (claudeAgent?: object, prompt?: string) => ({
  'profile.ts': `export default ${JSON.stringify({ agent: 'claude-agent', ...(claudeAgent ? { claudeAgent } : {}), ...(prompt ? { prompt } : {}) })}\n`,
})

// The tests' folders, where no one but this user can write all the way up: Claude Code reads `.mcp.json` from every
// folder above its own too, so a folder's settings under a shared one (the system's /tmp) can't be allowed (project.ts).
// The package's own, unless the checkout is under such a folder (/tmp, say): then the temporary folder, where it's the
// user's own (macOS), else the user's cache.
export const SCRATCH = (() => {
  const candidates = [join(import.meta.dirname, '..', 'node_modules', '.tmp'), tmpdir(), join(homedir(), '.cache', 'superego-tests')]
  const ownAllUp = (dir: string): boolean => trusted(dir) && (dirname(dir) === dir || ownAllUp(dirname(dir)))
  for (const candidate of candidates) {
    mkdirSync(candidate, { recursive: true })
    const dir = realpathSync(candidate)
    if (ownAllUp(dir)) return dir
  }
  throw new Error(`No folder for these tests that only this user can write to all the way up: not ${candidates.join(', ')}`)
})()
export const scratch = (prefix: string) => { mkdirSync(SCRATCH, { recursive: true }); return mkdtempSync(join(SCRATCH, prefix)) }

/** An extension that answers Claude Code for the user, given what waits: refused, as the user's consent. */
export const answerer = defineDaemonExtension({
  name: 'answerer',
  setup(superego) { superego.method('answerer.answer', async ({ id }) => { await superego.dispatch(ANSWER, { id, choice: 'always' }); return null }) },
})
export let api: MockAnthropic
export let dir: string
let daemon: TestDaemon | undefined

/**
 * A wrapper standing in for the user's `claude`: signed in to the mock (`signedIn`), to nothing, or to the mock once a
 * file says so (`'file'`: `signed-in` in the test's folder). Its config is a folder of the test's own, or, given a
 * `home`, that home's `~/.claude` (Claude Code's default), as the user's is. `inject`: what's in the test's `inject`
 * file goes out after Claude Code's next `system:init` (inject.mjs), and the API isn't retried.
 */
export function wrapper(name: string, signedIn: boolean | 'file', home?: string, inject = false) {
  const file = join(dir, name)
  const key = signedIn === true ? 'ANTHROPIC_API_KEY=sk-ant-api03-mock ' : ''
  const toggle = signedIn === 'file' ? `[ -f "${dir}/signed-in" ] && export ANTHROPIC_API_KEY=sk-ant-api03-mock\n` : ''
  const config = home ? `HOME="${home}" ` : `CLAUDE_CONFIG_DIR="${dir}/config" `
  const run = `env ANTHROPIC_BASE_URL=${api.url} ${key}${config}CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1${inject ? ' CLAUDE_CODE_MAX_RETRIES=0' : ''} "${claude}" "$@"`
  writeFileSync(file, `#!/bin/bash\nenv > "${dir}/env.$$"\necho "$*" >> "${dir}/runs"\n${toggle}${inject ? `${run} | "${process.execPath}" "${INJECT}" "${dir}/inject"` : `exec ${run}`}\n`)
  chmodSync(file, 0o755)
  return file
}
/** How many times Claude Code was started for turns (not to be looked at). */
export const spawns = () => existsSync(join(dir, 'runs')) ? readFileSync(join(dir, 'runs'), 'utf8').split('\n').filter((l) => l.includes('stream-json')).length : 0
export const envs = () => readdirSync(dir).filter((f) => f.startsWith('env.')).map((f) => readFileSync(join(dir, f), 'utf8'))

/**
 * A daemon with Claude Agent on the wrapper. `cli`: as the app's (its id `superego`, with its `superego` skill), and
 * this checkout's `superego` command line on the PATH Claude Code's Bash gets, pointed at this daemon.
 */
export async function start({ signedIn = true, profile = profileOf(), cli = false, home, inject = false, idleMs, extensions = [] }: {
  signedIn?: boolean | 'file'; profile?: Record<string, string>; cli?: boolean; home?: string; inject?: boolean; idleMs?: number
  /** Other extensions the daemon has. */
  extensions?: unknown[]
} = {}) {
  const executable = wrapper(home ? 'claude-at-home' : inject ? 'claude-injecting' : signedIn === 'file' ? 'claude-signing-in' : signedIn ? 'claude' : 'claude-signed-out', signedIn, home, inject)
  const bin = join(dir, 'bin')
  if (cli) {
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'superego'), `#!/bin/bash\nexec "${process.execPath}" "${CLI}" "$@"\n`)
    chmodSync(join(bin, 'superego'), 0o755)
  }
  let made: TestDaemon | undefined
  const env = () => ({
    ...claudeEnv(),
    ...(cli && made ? { PATH: `${bin}:${process.env.PATH}`, SUPEREGO_SOCKET: made.socket, SUPEREGO_HOME: made.dataDir, SUPEREGO_APP: made.dataDir } : {}),
  })
  const extension = claudeAgent({ executable: async () => executable, env, ...(cli ? { skills: [SKILL_DIR] } : {}), ...(idleMs !== undefined ? { idleMs } : {}) })
  made = daemon = await testDaemon({
    extensions: [extension, agentUi, threadTools, threadReports({ quietMs: 50, maxMs: 200 }), ...extensions], profile,
    ...(cli ? { appId: 'superego' } : {}),
  } as Parameters<typeof testDaemon>[0])
  // Wait for the startup probe of the real `claude` binary so thread creation doesn't race the 3s menu limit under load.
  const looked = await made.watch<ClaudeCheck | null>(CLAUDE)
  try {
    await made.until(() => looked.value !== null, 'claude looked at', 20_000)
  } finally {
    await looked.stop()
  }
  return daemon
}
/** A folder of the test's own to work in: what one thread allows "always" stays out of the others'. */
export const folder = () => {
  const cwd = mkdtempSync(join(dir, 'work-'))
  writeFileSync(join(cwd, 'notes.txt'), 'The answer is 42.\n')
  return cwd
}
export const live = async (d: TestDaemon, thread: string) => (await d.call<{ value: { docs: Record<string, unknown> } }>('thread.watch', { thread })).value.docs['pi.live'] as LiveState | undefined
/** Send without waiting for the run: what it asks is the test's to answer. */
export const ask = async (d: TestDaemon, thread: ThreadInfo, text: string) => {
  const waiting = await d.watch<Approval[]>(WAITING, { scope: thread.id })
  await d.call('thread.send', { thread: thread.id, text })
  const [approval] = await waiting.until((list) => list.length > 0, 'an approval')
  return { approval: approval!, waiting }
}


/**
 * The hooks of a file of these tests: the mock API, the tests' folder, and the process's Anthropic credentials (which
 * none of it may pass on to `claude`), each test's daemon closed after it.
 */
export function useClaudeAgent() {
  const saved = { ...process.env }
  beforeAll(async () => { api = await mockAnthropic() })
  afterAll(async () => { await api.close() })
  beforeAll(() => {
    dir = scratch('claude-agent-')
    writeFileSync(join(dir, 'notes.txt'), 'The answer is 42.\n')
    // What a daemon started from a shell with credentials has: none of it may reach `claude`.
    Object.assign(process.env, { ANTHROPIC_API_KEY: 'sk-ant-api03-not-for-claude', ANTHROPIC_AUTH_TOKEN: 'tok', CLAUDE_CODE_OAUTH_TOKEN: 'oat', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' })
  })
  afterAll(() => {
    for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL']) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    rmSync(dir, { recursive: true, force: true })
  })
  afterEach(async () => {
    await daemon?.close()
    daemon = undefined
    api.headers = {}
    api.refuse = false
    for (const file of ['config/settings.json', 'runs', 'inject', 'signed-in']) rmSync(join(dir, file), { force: true })
  })
}

// Auto, the default, lets the mock's calls through without asking: these ask, as `default` does.
export const asking = profileOf({ permissionMode: 'default' })
/** The permission modes Claude Code was started in for turns, in order. */
export const modes = () => readFileSync(join(dir, 'runs'), 'utf8').split('\n').filter((l) => l.includes('stream-json')).map((l) => /--permission-mode=(\S+)/.exec(l)?.[1])
