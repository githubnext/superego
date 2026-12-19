// Setup's side of Claude Agent: whether Claude Code is installed and signed in (`claude auth status`, run on a fake
// `claude` here, never touching anyone's sign-in), as setup, Settings and the model menus tell it, and the "claude"
// profile it makes, left alone once there.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { arr, obj, str } from '@earendil-works/pi-schema'
import { defineAction, defineDaemonExtension } from '@superegotools/daemon'
import { testDaemon, type TestDaemon, type TestDaemonOptions } from '@superegotools/sdk/testing'
import { claudeAgent } from '../src/daemon.ts'
import { scratch } from './live.ts'
import type { ExtensionsReport, ModelCatalog, SettingsSnapshot, ThreadInfo } from '@superegotools/protocol'
import { about, ALLOW, authDetail, CHECK, CLAUDE, MAKE_PROFILE, SECTION, SETTINGS, signedIn, TERMINAL, type ProjectConfig, type ProjectFacts } from '../src/shared.ts'

let dir: string | undefined
const dirs: string[] = []
let daemon: TestDaemon | undefined
afterEach(async () => {
  await daemon?.close()
  daemon = undefined
  for (const made of dirs.splice(0)) rmSync(made, { recursive: true, force: true })
})

/** A `claude` that answers `auth status` with `json` (`answer` changes it), and writes down the environment it got. */
function fakeClaude(json: object) {
  dir = mkdtempSync(join(tmpdir(), 'superego-claude-setup-'))
  dirs.push(dir)
  const file = join(dir, 'claude')
  answer(file, json)
  writeFileSync(file, `#!/bin/bash\nenv > "${dir}/env"\necho "$*" >> "${dir}/log"\n[ "$1" = "--version" ] && echo '2.1.325 (Claude Code)'\n[ "$1 $2" = "auth status" ] && cat "${dir}/status"\nexit 0\n`)
  chmodSync(file, 0o755)
  return file
}

/**
 * Have the fake `claude` answer `auth status` with `json` from now on: the same program, signed in or out since, as
 * a user's is (a new one's first run can take seconds on a busy Mac, scanned as it's opened).
 */
const answer = (claude: string, json: object) => writeFileSync(join(claude, '..', 'status'), `${JSON.stringify(json)}\n`)

/**
 * A daemon with Claude Agent on `claude`, once it has looked at it, as it does as it starts: a model menu waits only 3s
 * for that first look, which a busy machine's `claude` can take longer than.
 */
async function started(claude: () => Promise<string | undefined>, options: TestDaemonOptions = {}) {
  const made = await testDaemon({ ...options, extensions: [claudeAgent({ executable: claude }), ...options.extensions ?? []] })
  await (await made.watch(CLAUDE)).until((check) => check !== null, 'Claude Code looked at')
  return made
}

it('says Claude Code is signed in, asking it without Anthropic credentials', async () => {
  const claude = fakeClaude({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'not-kept@example.com' })
  process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-should-not-reach-claude'
  try {
    daemon = await started(async () => claude)
    expect(await daemon.dispatch(CHECK)).toEqual({ installed: true, path: claude, version: '2.1.325', loggedIn: true, how: 'claude.ai', plan: 'max' })
    expect(readFileSync(join(dir!, 'env'), 'utf8')).not.toContain('ANTHROPIC_API_KEY')
  } finally { delete process.env.ANTHROPIC_API_KEY }
})

it('reports vendor-reported apiKeySource and auth method without unconditional subscription promises', async () => {
  expect(about.description).not.toMatch(/works with your subscription/i)
  const claude = fakeClaude({ loggedIn: true, authMethod: 'api_key', apiKeySource: '/login managed key' })
  daemon = await started(async () => claude)
  const checked = await daemon.dispatch(CHECK)
  expect(checked).toEqual({ installed: true, path: claude, version: '2.1.325', loggedIn: true, how: 'api_key', source: '/login managed key' })
  expect(signedIn(checked as never)).toBe('Signed in via API key (/login managed key)')
  expect(authDetail(checked as never)).toBe('API key (/login managed key)')

  // apiKeyHelper overrides plan reporting so billing source is never obscured.
  expect(signedIn({ installed: true, path: claude, loggedIn: true, how: 'claude.ai', plan: 'max', source: 'apiKeyHelper' }))
    .toBe('Signed in via apiKeyHelper (claude.ai)')
  expect(authDetail({ installed: true, path: claude, loggedIn: true, how: 'claude.ai', plan: 'max' }, '/login managed key'))
    .toBe('API key (/login managed key)')
  // Unknown / unreported method is never inferred.
  expect(signedIn({ installed: true, path: claude, loggedIn: true })).toBe('Signed in')
  expect(authDetail({ installed: true, path: claude, loggedIn: true })).toBeUndefined()
})

it('says when Claude Code is signed out, or not installed', async () => {
  const claude = fakeClaude({ loggedIn: false, authMethod: 'none' })
  daemon = await started(async () => claude)
  expect(await daemon.dispatch(CHECK)).toEqual({ installed: true, path: claude, version: '2.1.325', loggedIn: false })
  await daemon.close()
  daemon = await started(async () => undefined)
  expect(await daemon.dispatch(CHECK)).toEqual({ installed: false })
})

it('makes a "claude" profile that picks Claude Agent, and leaves one already there', async () => {
  daemon = await started(async () => undefined)
  expect(await daemon.dispatch(MAKE_PROFILE)).toEqual({ name: 'claude' })
  const file = join(daemon.dataDir, 'profiles', 'claude', 'profile.ts')
  expect(readFileSync(file, 'utf8')).toContain("export default { agent: 'claude-agent' }")
  writeFileSync(file, "export default { agent: 'claude-agent', prompt: 'mine' }\n")
  await daemon.dispatch(MAKE_PROFILE)
  expect(readFileSync(file, 'utf8')).toContain("prompt: 'mine'")
})

it('offers Claude Agent in the model menus where Claude Code is installed, its models picked once it is signed in', async () => {
  const signedIn = fakeClaude({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' })
  daemon = await started(async () => signedIn)
  const models = await daemon.call<ModelCatalog>('agent.models', {})
  expect(models.agents).toEqual([expect.objectContaining({
    kind: 'claude-agent', title: 'Claude Agent', description: 'Runs your installed Claude Code', profile: 'claude',
    models: [
      { value: 'claude-agent/opus', label: 'Opus', thinking: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { value: 'claude-agent/sonnet', label: 'Sonnet', thinking: ['low', 'medium', 'high', 'max'] },
      { value: 'claude-agent/haiku', label: 'Haiku', thinking: [] },
    ],
    capabilities: expect.arrayContaining([
      expect.objectContaining({ id: 'host-tools', status: 'supported' }),
      expect.objectContaining({ id: 'fork', status: 'unsupported' }),
    ]),
  })])
  // Settings has it, as last looked at, with the machine's permission mode and how many run at once.
  const settings = await daemon.call<{ value: SettingsSnapshot }>('settings.watch', {})
  const section = settings.value.sections.find((s) => s.id === SECTION)!
  expect(section).toMatchObject({ title: 'Claude Agent', ui: SECTION, value: CLAUDE })
  expect(section.settings.map((s) => s.key)).toEqual([SETTINGS.permissionMode, SETTINGS.parallel])
  expect(section.settings[0]).toMatchObject({ options: expect.arrayContaining([expect.objectContaining({ value: 'bypassPermissions', label: 'Allow all' })]) })
  expect(settings.value.values).toMatchObject({ [SETTINGS.permissionMode]: 'auto', [SETTINGS.parallel]: 3 })
  expect((await daemon.watch(CLAUDE)).value).toEqual({ installed: true, path: signedIn, version: '2.1.325', loggedIn: true, how: 'claude.ai', plan: 'pro' })
  await daemon.close()

  // Signed out: there, but its models can't be picked, saying why.
  const signedOut = fakeClaude({ loggedIn: false, authMethod: 'none' })
  let installed: string | undefined = signedOut
  daemon = await started(async () => installed)
  expect((await daemon.call<ModelCatalog>('agent.models', {})).agents).toMatchObject([{ kind: 'claude-agent', unavailable: "Claude Code isn't signed in here: run claude, then /login" }])
  // Made the default in setup, before it was signed out: new threads are refused, saying why.
  await daemon.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })
  await expect(daemon.call('thread.start', {})).rejects.toMatchObject({ kind: 'model_unavailable', message: "Claude Code isn't signed in here: run claude, then /login" })
  // Then uninstalled.
  installed = undefined
  await daemon.dispatch(CHECK)
  await expect(daemon.call('thread.start', {})).rejects.toMatchObject({ kind: 'model_unavailable', message: "Claude Code isn't installed here" })
  await daemon.close()

  // Not installed: not offered, and starting on one of its models says why.
  daemon = await started(async () => undefined)
  expect((await daemon.call<ModelCatalog>('agent.models', {})).agents).toBeUndefined()
  await expect(daemon.call('thread.start', { model: 'claude-agent/opus' }))
    .rejects.toMatchObject({ kind: 'model_unavailable', message: "Claude Code isn't installed here" })
  expect((await daemon.watch(CLAUDE)).value).toEqual({ installed: false })
})

it('keeps a thread on its kind of agent: a profile or model of another kind is refused, saying why', async () => {
  const claude = fakeClaude({ loggedIn: true, authMethod: 'claude.ai' })
  daemon = await started(async () => claude, { model: 'echo', profile: { 'profile.ts': 'export default {}\n' } })
  // Superego's own profile with a Claude Agent model, and the other way round.
  await expect(daemon.call('thread.start', { model: 'claude-agent/opus', profile: 'default' }))
    .rejects.toThrow("The default profile runs on Superego test's own agent, not Claude Agent: claude-agent/opus isn't one of its models")
  await daemon.dispatch(MAKE_PROFILE)
  const models = await daemon.call<ModelCatalog>('agent.models', {})
  await expect(daemon.call('thread.start', { model: models.models[0]!.value, profile: 'claude' }))
    .rejects.toThrow(`The claude profile runs on Claude Agent, not Superego test's own agent: ${models.models[0]!.value} isn't one of its models`)

  // A thread with no conversation yet takes a profile of another kind, and its turns run on it.
  const empty = await daemon.thread()
  expect(await daemon.call('thread.setProfile', { thread: empty.id, profile: 'claude' })).toMatchObject({ name: 'claude' })
  expect(await daemon.transcript(empty)).toContain('This thread runs the claude profile now')
  expect(await daemon.transcript(empty)).toContain('on Claude Agent')
  // Back again, while it still has none.
  expect(await daemon.call('thread.setProfile', { thread: empty.id })).toMatchObject({ name: 'default' })

  // Once it has one, not: each kind keeps its own conversation.
  const talked = await daemon.thread('Hello')
  expect((await daemon.idle(talked)).status.state).toBe('done')
  await expect(daemon.call('thread.setProfile', { thread: talked.id, profile: 'claude' }))
    .rejects.toThrow("This thread runs on Superego test's own agent, and the claude profile on Claude Agent: a thread can't move between them once it has a conversation, as each keeps its own")
})

it("opens Claude Code in a terminal beside a thread for the user's own /login, never signing in itself", async () => {
  const claude = fakeClaude({ loggedIn: false, authMethod: 'none' })
  const ran: unknown[] = []
  const terminal = defineDaemonExtension({
    name: 'terminal', setup(superego) {
      superego.action(defineAction({ id: 'terminal.run', title: 'Run', params: obj({ thread: str(), command: arr(str()) }), run: (params) => { ran.push(params); return { id: 'p1' } } }))
    },
  })
  daemon = await started(async () => claude, { extensions: [terminal] })
  const thread = await daemon.thread()
  expect(await daemon.dispatch(TERMINAL, { thread: thread.id })).toEqual({ id: 'p1' })
  expect(ran).toEqual([{ thread: thread.id, command: [claude] }])
  // Nothing but `--version` and `auth status` was run for it: no login.
  expect(readFileSync(join(dir!, 'log'), 'utf8').trim().split('\n').every((line) => line === '--version' || line === 'auth status --json')).toBe(true)
})

it("looks at Claude Code again before a new thread starts on it by default, once what it knew is old", async () => {
  const claude = fakeClaude({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' })
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    daemon = await started(async () => claude)
    await daemon.call<ModelCatalog>('agent.models', {})
    await daemon.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })
    // Signed out since it was last looked at, a minute and more ago: the next start is refused, not run on what it knew.
    answer(claude, { loggedIn: false, authMethod: 'none' })
    vi.setSystemTime(Date.now() + 61_000)
    await expect(daemon.call('thread.start', {})).rejects.toMatchObject({ kind: 'model_unavailable', message: "Claude Code isn't signed in here: run claude, then /login" })
  } finally { vi.useRealTimers() }
})

it('initializes project config trust checks on profile-free Claude Agent threads without creating or loading a claude profile', async () => {
  const claude = fakeClaude({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' })
  daemon = await started(async () => claude)
  const repo = mkdtempSync(join(tmpdir(), 'superego-claude-noprofile-'))
  dirs.push(repo)
  writeFileSync(join(repo, 'CLAUDE.md'), 'Repo instructions.\n')

  // 1. No claude profile on disk: noProfile:true must not generate one, yet starting + started hooks still inspect CLAUDE.md.
  const first = await daemon.call<ThreadInfo>('thread.start', {
    cwd: repo, model: 'claude-agent/sonnet', noProfile: true,
  })
  expect(first.profile).toBeUndefined()
  expect(first.agent?.kind).toBe('claude-agent')
  expect(first.chosen?.model).toBe('claude-agent/sonnet')
  expect(existsSync(join(daemon.dataDir, 'profiles', 'claude', 'profile.ts'))).toBe(false)
  const firstFacts = (await daemon.info(first)).facts?.[about.name] as ProjectFacts | undefined
  expect(firstFacts).toMatchObject({ cwd: repo, files: ['CLAUDE.md'], onlyInstructions: true, allowed: false, changed: false })

  // 2. Decoy claude profile on disk is ignored when noProfile:true, and trust facts are still populated.
  mkdirSync(join(daemon.dataDir, 'profiles', 'claude'), { recursive: true })
  writeFileSync(join(daemon.dataDir, 'profiles', 'claude', 'profile.ts'), "export default { agent: 'claude-agent', prompt: 'decoy' }\n")
  const second = await daemon.call<ThreadInfo>('thread.start', {
    cwd: repo, model: 'claude-agent/sonnet', noProfile: true,
  })
  expect(second.profile).toBeUndefined()
  expect(second.agent?.kind).toBe('claude-agent')
  const secondFacts = (await daemon.info(second)).facts?.[about.name] as ProjectFacts | undefined
  expect(secondFacts).toMatchObject({ cwd: repo, files: ['CLAUDE.md'], onlyInstructions: true, allowed: false, changed: false })
})

describe("the folders allowed and the rules always allowed (the extension's JSON files)", () => {
  /** A folder with a CLAUDE.md of its own, as its real path, where only this user can write all the way up. */
  const folder = () => {
    const made = realpathSync(scratch('allowed-'))
    dirs.push(made)
    writeFileSync(join(made, 'CLAUDE.md'), 'Instructions.\n')
    return made
  }
  const dataDir = () => {
    const made = mkdtempSync(join(tmpdir(), 'superego-claude-data-'))
    dirs.push(made)
    return made
  }
  const own = (data: string, name: string) => join(data, 'extensions', 'claude-agent', name)
  const allow = (cwd: string) => daemon!.call<ProjectConfig>('action.run', { id: ALLOW, params: { cwd } })
  const problems = async () => (await daemon!.call<ExtensionsReport>('extension.inspect', {})).extensions.find((e) => e.name === about.name)?.problems ?? []

  it('keeps every folder allowed at once', async () => {
    daemon = await started(async () => undefined)
    const folders = Array.from({ length: 5 }, folder)
    const allowed = await Promise.all(folders.map(allow))
    expect(JSON.parse(readFileSync(own(daemon.dataDir, 'allowed-projects.json'), 'utf8'))).toEqual(Object.fromEntries(allowed.map((a) => [a.cwd, a.hash])))
    expect(readdirSync(join(daemon.dataDir, 'extensions', 'claude-agent')).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it("starts with a file that doesn't read: set aside, said, and nothing allowed", async () => {
    const data = dataDir()
    const kept = folder()
    mkdirSync(join(data, 'extensions', 'claude-agent'), { recursive: true })
    writeFileSync(own(data, 'allowed-projects.json'), `{"${kept}": "abc`)
    writeFileSync(own(data, 'always-allowed.json'), JSON.stringify({ [kept]: 'Bash(npm test:*)' }))
    daemon = await started(async () => undefined, { dataDir: data })
    const names = readdirSync(join(data, 'extensions', 'claude-agent'))
    expect(names.filter((name) => /^allowed-projects\.json\.bad-\d+$/.test(name))).toHaveLength(1)
    expect(names.filter((name) => /^always-allowed\.json\.bad-\d+$/.test(name))).toHaveLength(1)
    expect((await problems()).join('\n')).toMatch(/allowed-projects\.json didn't read .* kept as/)
    expect((await problems()).join('\n')).toMatch(/always-allowed\.json didn't read \(not lists of rules by folder\)/)
    // Nothing allowed: a folder allowed now is the only one.
    const other = folder()
    const { hash } = await allow(other)
    expect(JSON.parse(readFileSync(own(data, 'allowed-projects.json'), 'utf8'))).toEqual({ [other]: hash })
  })

  it('moves the files kept before in <dataDir>/claude-agent/ over, once', async () => {
    const data = dataDir()
    const kept = folder()
    const allowed = { [kept]: 'abc123' }
    const rules = { [kept]: ['Bash(npm test:*)'] }
    mkdirSync(join(data, 'claude-agent'), { recursive: true })
    writeFileSync(join(data, 'claude-agent', 'allowed-projects.json'), JSON.stringify(allowed, null, 2))
    writeFileSync(join(data, 'claude-agent', 'always-allowed.json'), JSON.stringify(rules, null, 2))
    daemon = await started(async () => undefined, { dataDir: data })
    expect(JSON.parse(readFileSync(own(data, 'allowed-projects.json'), 'utf8'))).toEqual(allowed)
    expect(JSON.parse(readFileSync(own(data, 'always-allowed.json'), 'utf8'))).toEqual(rules)
    expect(existsSync(join(data, 'claude-agent', 'allowed-projects.json'))).toBe(false)
    expect(existsSync(join(data, 'claude-agent', 'always-allowed.json'))).toBe(false)
    // Read from there: one allowed now is kept with it.
    const other = folder()
    const { hash } = await allow(other)
    expect(JSON.parse(readFileSync(own(data, 'allowed-projects.json'), 'utf8'))).toEqual({ ...allowed, [other]: hash })
    expect(await problems()).toEqual([])
  })
})
