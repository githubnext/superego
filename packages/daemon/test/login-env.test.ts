// The user's login shell's environment, taken in by the daemon as it starts: under its own (what it was started with
// wins, the PATH merged), so what it starts (agents' commands, processes, MCP servers) has the user's registries and
// tools however it was started (launchd, the Dock); a shell that can't be read said in Settings, the daemon going on
// with its own.
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { defineApp, PROTOCOL_VERSION, type Hello } from '@superegotools/protocol'
import { connectSocket, listen, openDaemon, type LoginEnv } from '../src/index.ts'
import { quietSsh } from '../src/agent-shell.ts'
import { readLoginEnv, resolvingMark, withLoginEnv } from '../src/login-env.ts'

const APP = defineApp({ name: 'superego', id: 'loginenvtest' })

let dir: string
let saved: NodeJS.ProcessEnv
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-login-env-'))
  saved = { ...process.env }
})
afterEach(async () => {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
  Object.assign(process.env, saved)
  await rm(dir, { recursive: true, force: true })
})

describe('withLoginEnv', () => {
  it("puts the daemon's own over the shell's, the shell's PATH first", () => {
    const own = { PATH: '/usr/bin:/bin:/opt/superego/bin', HOME: '/Users/me', OPENAI_API_KEY: 'given', UNSET: undefined }
    const login = {
      PATH: '/opt/homebrew/bin:/Users/me/.local/share/mise/shims:/usr/bin:/bin', HOME: '/Users/me', OPENAI_API_KEY: 'from-zshrc',
      NPM_CONFIG_REGISTRY: 'https://packagefeedproxy.microsoft.io/npm/', UV_DEFAULT_INDEX: 'https://pypi.example/simple',
    }
    expect(withLoginEnv(own, login, APP)).toEqual({
      PATH: '/opt/homebrew/bin:/Users/me/.local/share/mise/shims:/usr/bin:/bin:/opt/superego/bin',
      HOME: '/Users/me', OPENAI_API_KEY: 'given',
      NPM_CONFIG_REGISTRY: 'https://packagefeedproxy.microsoft.io/npm/', UV_DEFAULT_INDEX: 'https://pypi.example/simple',
    })
  })

  it("leaves out the shell's own, the daemon's own and the app's settings", () => {
    const login = { PWD: '/Users/me', OLDPWD: '/', SHLVL: '1', _: '/usr/bin/env', ELECTRON_RUN_AS_NODE: '1', LOGINENVTEST_HOME: '/elsewhere', EDITOR: 'nvim' }
    expect(withLoginEnv({}, login, APP)).toEqual({ EDITOR: 'nvim' })
  })
})

describe.skipIf(process.platform === 'win32')('readLoginEnv', () => {
  it("reads a shell's env, marked as it's read, the mark not in what's read", async () => {
    // bash, as the fixture is (fixtures/login-shell says why), standing in for `zsh -ilc <command>`.
    const shell = join(dir, 'shell')
    await writeFile(shell, `#!/bin/bash\necho "a greeting"\nif [ -z "$${resolvingMark(APP)}" ]; then sleep 30; fi\nexport NPM_CONFIG_REGISTRY=https://registry.example/npm/\neval "$2"\n`)
    await chmod(shell, 0o755)
    const read = await readLoginEnv({ shell, mark: resolvingMark(APP) })
    expect('env' in read && read.env.NPM_CONFIG_REGISTRY).toBe('https://registry.example/npm/')
    expect('env' in read && read.env).not.toHaveProperty(resolvingMark(APP))
  })
})

/** A daemon that takes in what `loginEnv` reads, as the served one does, and its hello. */
async function open(loginEnv: () => Promise<LoginEnv>) {
  const daemon = await openDaemon({ app: APP, dataDir: dir, defaultCwd: dir, agentsDir: join(dir, 'agents'), localServers: [], loginEnv, takeLoginEnv: true })
  const server = await listen(daemon, join(dir, 'd.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'd.sock'))
  const hello = await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })
  return { hello, close: async () => { socket.destroy(); server.close(); await daemon.close() } }
}

/** What an agent's command sees of `names`, run as the daemon runs it (daemon.ts: quietSsh over the process's). */
async function agentSees(names: string[]) {
  const env = new NodeExecutionEnv({ cwd: dir, shellEnv: quietSsh() })
  let out = ''
  const result = await env.exec(names.map((name) => `printf '%s=%s\\n' ${name} "$${name}"`).join('; '), { onOutput: (text) => { out += text } }, {} as never)
  if (!result.ok) throw result.error
  return Object.fromEntries(out.trim().split('\n').map((line) => line.split(/=(.*)/s).slice(0, 2)))
}

describe.skipIf(process.platform === 'win32')('the daemon, taking the login shell in', () => {
  it("gives agents' commands the shell's variables and PATH, its own ssh and git settings over them", async () => {
    process.env.PATH = '/usr/bin:/bin'
    delete process.env.NPM_CONFIG_REGISTRY
    delete process.env.GIT_SSH_COMMAND
    delete process.env.GIT_SSH
    const { hello, close } = await open(async () => ({ env: { PATH: `${dir}/bin:/usr/bin`, NPM_CONFIG_REGISTRY: 'https://packagefeedproxy.microsoft.io/npm/', SSH_ASKPASS: '/usr/bin/ssh-askpass' } }))
    try {
      expect(hello.machine.problems).toBeUndefined()
      expect(await agentSees(['NPM_CONFIG_REGISTRY', 'PATH', 'SSH_ASKPASS'])).toEqual({
        NPM_CONFIG_REGISTRY: 'https://packagefeedproxy.microsoft.io/npm/', PATH: `${dir}/bin:/usr/bin:/bin`, SSH_ASKPASS: '',
      })
    } finally { await close() }
  })

  it("says in hello it couldn't read the shell, and goes on with its own", async () => {
    process.env.PATH = '/usr/bin:/bin'
    const { hello, close } = await open(async () => ({ error: "Couldn't read your login shell's environment (/bin/zsh): it didn't answer within 5s" }))
    try {
      expect(hello.machine.problems).toEqual([expect.stringMatching(/^Couldn't read your login shell's environment \(\/bin\/zsh\): it didn't answer within 5s\. Agents' commands have the daemon's own environment/)])
      expect(process.env.PATH).toBe('/usr/bin:/bin')
    } finally { await close() }
  })
})
