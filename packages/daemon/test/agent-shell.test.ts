// The agent's shell kept from hanging: a command given no timeout is stopped after the default, with all it started,
// and the agent told how to run it longer; one that looks like a server or watcher is noted for process_start; ssh and
// git fail rather than prompt, unless the user has an ssh command of their own for git.
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolDiagnostic } from '@earendil-works/pi-durable'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { agentBashTool, QUIET_GIT_SSH, quietSsh, serverLike } from '../src/agent-shell.ts'

const isRunning = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-shell-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

/** Run the agent's `bash` as a call would, its default timeout `seconds`: what it answered or threw, and its diagnostics. */
async function run(args: { command: string; timeout?: number }, seconds = 1) {
  const diagnostics: ToolDiagnostic[] = []
  let output = ''
  const api = {
    env: new NodeExecutionEnv({ cwd: dir }),
    output: (text: string) => { output += text },
    retainedOutput: () => ({ text: output, truncated: false }),
    diagnostic: (d: ToolDiagnostic) => diagnostics.push(d),
  }
  const tool = agentBashTool(seconds)
  const result: { value?: unknown; error?: Error } = await tool.execute(args, api as never, {} as never).then((value) => ({ value }), (error: Error) => ({ error }))
  return { ...result, diagnostics }
}

describe.skipIf(process.platform === 'win32')("the agent's bash", () => {
  it('stops a command given no timeout after the default, with everything it started, and says how to run it longer', async () => {
    const { error } = await run({ command: 'sleep 30 & echo $! > sleeper.pid; sleep 30' })
    expect(error?.message).toBe("Command timed out after 1 second (the default, as no timeout was given) and was stopped, with everything it started. If it's expected to take this long, run it again with a longer timeout; if it's a server or watcher, start it with process_start instead.")
    const sleeper = Number(await readFile(join(dir, 'sleeper.pid'), 'utf8'))
    for (let i = 0; i < 50 && isRunning(sleeper); i++) await new Promise((resolve) => setTimeout(resolve, 20))
    expect(isRunning(sleeper)).toBe(false)
  })

  it("keeps to a timeout it's given, longer or shorter, and says it was the one given", async () => {
    expect((await run({ command: 'sleep 1.5; echo done', timeout: 5 })).value).toMatchObject({ structuredOutput: { exitCode: 0, output: 'done\n' } })
    expect((await run({ command: 'sleep 30', timeout: 0.5 }, 60)).error?.message).toMatch(/^Command timed out after 0\.5 seconds and was stopped/)
  })

  it('tells the model its default timeout', () => {
    const tool = agentBashTool()
    expect(tool.description).toContain('Stopped after a timeout in seconds: 15 minutes unless given. Never run a server or watcher here: start it with process_start.')
    expect(JSON.stringify(tool.parameters)).toContain('Timeout in seconds (15 minutes unless given)')
  })

  it('notes a server or watcher for process_start, without stopping it any sooner', async () => {
    const { value, diagnostics } = await run({ command: 'echo vite --port 5173 || vite --port 5173' })
    expect(value).toMatchObject({ structuredOutput: { exitCode: 0 } })
    expect(diagnostics).toEqual([{ severity: 'warn', code: 'foreground_server', message: expect.stringContaining('`vite --port 5173` looks like a server or watcher, which runs until stopped: start it with process_start instead') }])
    expect((await run({ command: 'echo hi' })).diagnostics).toEqual([])
  })
})

describe('serverLike', () => {
  it('finds servers and watchers, in any part of a command, past the words that run them', () => {
    for (const command of [
      'vite', 'npx vite --port 3000', './node_modules/.bin/vite dev', 'pnpm exec vite preview',
      'bin/rails s', 'bundle exec rails server -p 3001', 'bin/dev', 'python3 -m http.server 8000',
      'npm run dev', 'pnpm dev', 'pnpm --filter superego dev', 'yarn start', 'bun run serve',
      'bun --watch src/index.ts', 'tsc --watch', 'cd app && PORT=3000 pnpm dev', 'pnpm build && pnpm start &',
      'npx next dev', 'wrangler dev', 'nodemon server.js', 'tail -n 50 -f log/development.log',
    ]) expect(serverLike(command), command).toBeDefined()
  })

  it("leaves what ends by itself: builds, tests, a mention in a search, and one bounded by timeout", () => {
    for (const command of [
      'vite build', 'pnpm vitest run', 'pnpm test', 'npm run build', 'rg -n vite package.json', 'cat vite.config.ts',
      'grep "rails s" README.md', 'pnpm typecheck', 'timeout 30 pnpm dev', 'vitest --watch=false', 'tail -n 20 log.txt',
      'bin/rails test', 'git status',
    ]) expect(serverLike(command), command).toBeUndefined()
  })
})

describe('quietSsh', () => {
  it('keeps ssh from asking and puts git\'s ssh in batch mode', () => {
    expect(quietSsh({}, () => false)).toEqual({ SSH_ASKPASS: '', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=10' })
    expect(QUIET_GIT_SSH).toBe('ssh -o BatchMode=yes -o ConnectTimeout=10')
  })

  it("leaves the user's own ssh command for git as it is", () => {
    expect(quietSsh({ GIT_SSH_COMMAND: 'ssh -i ~/.ssh/work' }, () => false)).toEqual({ SSH_ASKPASS: '' })
    expect(quietSsh({ GIT_SSH: '/usr/local/bin/my-ssh' }, () => false)).toEqual({ SSH_ASKPASS: '' })
    expect(quietSsh({}, () => true)).toEqual({ SSH_ASKPASS: '' })
  })
})
