// End-to-end tests of subscription-backed Lead coordination over real MCP transports (Claude Agent's in-process SDK
// MCP server and Antigravity's local stdio MCP bridge) against a real Superego daemon with bundled `app:lead`,
// `worktrees`, `agent-ui`, `thread-tools`, and `thread-reports`. No live inference or installed vendor CLIs required.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { connectSocket, listen, openDaemon } from '../../../packages/daemon/src/index.ts'
import { defineApp, PROTOCOL_VERSION, type RpcPeer, type ThreadInfo } from '../../../packages/protocol/src/index.ts'
import agentUi from '@superegotools/agent-ui/daemon'
import { threadReports } from '@superegotools/thread-reports/daemon'
import threadTools from '@superegotools/thread-tools/daemon'
import worktrees from '@superegotools/worktrees/daemon'
import { claudeAgent } from '../../../extensions/claude-agent/src/daemon.ts'
import { antigravityAgent } from '../../../extensions/antigravity-agent/src/daemon.ts'
import { AGY, CHECK as AGY_CHECK, type AgyCheck } from '../../../extensions/antigravity-agent/src/shared.ts'
import { BOARD, LANES_PROFILE, type Board } from '../shared.ts'
import { profile as leadProfile } from './harness.ts'

const APP = defineApp({ name: 'superego', id: 'superego' })
const FAKE_CLAUDE = fileURLToPath(new URL('./fake-lead-claude.mjs', import.meta.url))
const FAKE_AGY = fileURLToPath(new URL('./fake-lead-agy.mjs', import.meta.url))

const LEAD_TOOLS = [
  'lane_start', 'lane_send', 'lane_drop_note', 'lane_read', 'lane_dismiss_stall', 'lane_list', 'lane_archive', 'lane_land',
  'board_plan', 'board_ask', 'board_close', 'board_clear',
]
const THREAD_TOOLS = ['thread_start', 'thread_read', 'thread_send', 'thread_list', 'thread_machines', 'thread_archive']

type ConcurrencyLog = {
  active: number
  maxActive: number
  events: { sessionId: string; role: string; note: string; active: number; at: number }[]
}

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  while (cleanups.length) {
    try { await cleanups.pop()!() } catch {}
  }
})

function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  return dir
}

function makeRepo() {
  const root = join(tempDir('lead-sub-repo-'), 'main')
  execFileSync('git', ['init', '-q', '-b', 'main', root])
  writeFileSync(join(root, 'README.md'), 'hello\n')
  execFileSync('git', ['-C', root, 'add', '.'])
  execFileSync('git', ['-C', root, '-c', 'user.email=test@test', '-c', 'user.name=Test', 'commit', '-qm', 'init'])
  return root
}

function makeAppProfiles(root: string) {
  const appProfiles = join(root, 'app-profiles')
  const leadDir = join(appProfiles, 'lead')
  mkdirSync(leadDir, { recursive: true })
  const files = leadProfile({ tickMs: 50 })
  for (const [name, content] of Object.entries(files)) writeFileSync(join(leadDir, name), content)
  return appProfiles
}

async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string, timeoutMs = 15_000): Promise<T> {
  const end = Date.now() + timeoutMs
  let last: T | undefined
  while (Date.now() < end) {
    last = await read()
    if (ok(last)) return last
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(`Timed out waiting for ${what} (last: ${JSON.stringify(last)})`)
}

async function startHarness(repo: string) {
  const root = tempDir('lead-sub-daemon-')
  const dataDir = join(root, 'data')
  mkdirSync(dataDir, { recursive: true })
  const appProfiles = makeAppProfiles(root)

  const claudeDir = join(root, 'fake-claude')
  mkdirSync(claudeDir, { recursive: true })
  const claudeBin = join(claudeDir, 'claude')
  writeFileSync(claudeBin, `#!/bin/bash\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`)
  chmodSync(claudeBin, 0o755)

  const agyDir = join(root, 'fake-agy')
  mkdirSync(agyDir, { recursive: true })
  writeFileSync(join(agyDir, 'signed-in'), '')
  const agyBin = join(agyDir, 'agy')
  writeFileSync(agyBin, `#!/bin/bash\nexport FAKE_LEAD_AGY_DIR="${agyDir}"\nexec "${process.execPath}" "${FAKE_AGY}" "$@"\n`)
  chmodSync(agyBin, 0o755)

  const daemon = await openDaemon({
    app: APP,
    dataDir,
    defaultCwd: repo,
    agentsDir: join(dataDir, 'agents'),
    appProfiles,
    localServers: [],
    extensions: [
      worktrees,
      agentUi,
      threadTools,
      threadReports({ quietMs: 50, maxMs: 100 }),
      claudeAgent({
        executable: async () => claudeBin,
        env: () => ({ PATH: process.env.PATH ?? '', FAKE_LEAD_CLAUDE_DIR: claudeDir }),
        idleMs: 300,
      }),
      antigravityAgent({
        executable: async () => agyBin,
        idleMs: 300,
      }),
    ],
  })
  const sock = join(dataDir, 'superego.sock')
  const server = await listen(daemon, sock)
  const { peer, socket } = await connectSocket(sock)
  cleanups.push(async () => {
    socket.destroy()
    await new Promise<void>((r) => server.close(() => r()))
    await daemon.close()
  })

  await peer.call('hello', { client: 'superego-app', version: PROTOCOL_VERSION })

  const call = <T = any>(method: string, params: Record<string, unknown> = {}) =>
    peer.call(method, params) as Promise<T>
  const dispatch = <T = any>(action: string, params: Record<string, unknown> = {}) =>
    peer.call('action.run', { id: action, params }) as Promise<T>
  const threadOf = async (id: string) => {
    const list = await call<ThreadInfo[]>('thread.list', {})
    return list.find((t) => t.id === id)
  }
  const boardOf = async (leadId: string) => {
    const { sub, value } = await call<{ sub: string; value: Board }>('value.watch', { key: BOARD, scope: leadId })
    await call('unwatch', { sub })
    return value
  }
  const readSessions = <T = any>(dir: string): T[] => {
    const sdir = join(dir, 'sessions')
    if (!existsSync(sdir)) return []
    return readdirSync(sdir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(sdir, f), 'utf8')) as T)
  }
  const readConcurrency = (dir: string): ConcurrencyLog =>
    JSON.parse(readFileSync(join(dir, 'concurrency.json'), 'utf8')) as ConcurrencyLog

  // Wait for Antigravity initial check to settle.
  await until(async () => {
    const { sub, value } = await call<{ sub: string; value: AgyCheck | null }>('value.watch', { key: AGY })
    await call('unwatch', { sub })
    return value
  }, (v) => v !== null, 'agy check')

  // Enforce 1 concurrent vendor turn on both adapters.
  await dispatch('settings.set', { key: 'claude-agent.parallel', value: 1 })
  await dispatch('settings.set', { key: 'antigravity-agent.parallel', value: 1 })

  return { daemon, peer: peer as RpcPeer, call, dispatch, threadOf, boardOf, claudeDir, agyDir, readSessions, readConcurrency }
}

describe('subscription-backed Lead coordination e2e', () => {
  it('runs a supervised local Claude Agent child lane with cap 1, board decision, proof landing, and no recursive delegation or profile override', async () => {
    const repo = makeRepo()
    // Decoy pinned profile and project setting to prove subscription-backed Lead never overrides child runtime.
    mkdirSync(join(repo, '.superego', 'profiles', 'pinned'), { recursive: true })
    writeFileSync(join(repo, '.superego', 'profiles', 'pinned', 'profile.ts'), 'export default { model: "openai/gpt-5" }\n')

    const h = await startHarness(repo)
    const project = await h.dispatch<{ id: string }>('project.create', { path: repo })
    await h.dispatch('project.update', { id: project.id, here: { [LANES_PROFILE]: 'pinned' } })

    const lead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'claude-agent/sonnet',
      title: 'Lead',
      prompt: 'Coordinate greeting',
    })
    expect(lead.agent?.kind).toBe('claude-agent')
    expect(lead.chosen?.model).toBe('claude-agent/sonnet')

    // Wait for the child lane to be created, run, report, and be landed + archived by the resumed parent.
    const boardWithDecision = await until(
      () => h.boardOf(lead.id),
      (b) => b.decisions.length === 1 && Boolean(b.plan),
      'initial plan and decision on board',
    )
    const decision = boardWithDecision.decisions[0]!
    expect(decision.question).toBe('Include exclamation mark?')

    // Wait for the child to finish and the parent to land + archive it (greeting.txt reaches main).
    await until(
      async () => existsSync(join(repo, 'greeting.txt')),
      (ok) => ok,
      'greeting.txt landed onto main',
    )
    expect(readFileSync(join(repo, 'greeting.txt'), 'utf8')).toBe('Hello from supervised lane!\n')

    // Answer the board decision and verify it is recorded on the board and relayed to the resumed parent.
    await h.dispatch('lead.decide', { id: lead.id, decision: decision.id, text: 'Yes' })
    const finalBoard = await until(
      () => h.boardOf(lead.id),
      (b) => b.decisions[0]?.answer?.text === 'Yes' && b.plan?.summary === 'Landed and archived.',
      'answered decision and updated board plan',
    )
    expect(finalBoard.decisions[0]!.answer?.by).toBe('user')

    // Wait for Lead to settle idle.
    await until(() => h.threadOf(lead.id), (t) => t?.status.state !== 'working', 'lead idle')

    // Verify independent sessions, MCP tool inventory, instructions, and no recursive delegation.
    const sessions = h.readSessions<{
      sessionId: string; cwd: string; appendSystemPrompt?: string; mcpTools: string[]; calls: { name: string; result: { isError?: boolean } }[]
    }>(h.claudeDir)
    const leadSession = sessions.find((s) => s.mcpTools.includes('lane_start'))
    const childSession = sessions.find((s) => !s.mcpTools.includes('lane_start'))
    expect(leadSession).toBeTruthy()
    expect(childSession).toBeTruthy()
    expect(childSession!.sessionId).not.toBe(leadSession!.sessionId)
    // Child ran in its own worktree, not the main checkout.
    expect(childSession!.cwd).not.toBe(repo)

    // Lead has all 12 lane_* / board_* tools and NO thread_* tools.
    for (const name of LEAD_TOOLS) expect(leadSession!.mcpTools).toContain(name)
    for (const name of THREAD_TOOLS) expect(leadSession!.mcpTools).not.toContain(name)
    expect(leadSession!.appendSystemPrompt).toContain("You run this project's work.")

    // Child has NO lane_*, NO board_*, NO thread_* (no recursive delegation), and receives <thread_reports>.
    for (const name of [...LEAD_TOOLS, ...THREAD_TOOLS]) expect(childSession!.mcpTools).not.toContain(name)
    expect(childSession!.appendSystemPrompt).toContain('<thread_reports>')

    // Verify child thread metadata (archived after landing): same agent/model as parent, without thread-tools.
    const archived = await h.call<ThreadInfo[]>('thread.list', { archived: true })
    const childThread = archived.find((t) => t.parent === lead.id)
    expect(childThread).toBeTruthy()
    expect(childThread!.agent?.kind).toBe('claude-agent')
    expect(childThread!.chosen?.model).toBe('claude-agent/sonnet')
    expect(childThread!.without).toContain('thread-tools')
    expect(childThread!.facts?.worktrees).toBeTruthy()

    // Verify strict single concurrent execution slot across parent and child.
    const conc = h.readConcurrency(h.claudeDir)
    expect(conc.maxActive).toBe(1)
    expect(conc.active).toBe(0)
  }, 30_000)

  it('runs a supervised local Antigravity child lane over the real local stdio MCP bridge with cap 1 and board update', async () => {
    const repo = makeRepo()
    const h = await startHarness(repo)

    const lead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'antigravity-agent/gemini-4-neon',
      title: 'Agy Lead',
      prompt: 'Coordinate agy',
    })
    expect(lead.agent?.kind).toBe('antigravity-agent')
    expect(lead.chosen?.model).toBe('antigravity-agent/gemini-4-neon')

    const boardWithAsk = await until(
      () => h.boardOf(lead.id),
      (b) => b.decisions.length === 1 && Boolean(b.plan),
      'agy board plan and decision',
    )
    const decision = boardWithAsk.decisions[0]!
    expect(decision.question).toBe('Ship agy?')

    await until(
      async () => existsSync(join(repo, 'agy.txt')),
      (ok) => ok,
      'agy.txt landed onto main',
    )
    expect(readFileSync(join(repo, 'agy.txt'), 'utf8')).toBe('Hello from Antigravity lane!\n')

    await h.dispatch('lead.decide', { id: lead.id, decision: decision.id, text: 'Yes' })
    await until(
      () => h.boardOf(lead.id),
      (b) => b.decisions[0]?.answer?.text === 'Yes' && b.plan?.summary === 'Agy lane landed.',
      'agy decision answered and plan updated',
    )
    await until(() => h.threadOf(lead.id), (t) => t?.status.state !== 'working', 'agy lead idle')

    const sessions = h.readSessions<{
      sessionId: string; cwd: string; meta?: Record<string, unknown>; mcpTools: string[]
    }>(h.agyDir)
    const leadSession = sessions.find((s) => s.mcpTools.includes('lane_start'))
    const childSession = sessions.find((s) => !s.mcpTools.includes('lane_start'))
    expect(leadSession).toBeTruthy()
    expect(childSession).toBeTruthy()
    expect(childSession!.sessionId).not.toBe(leadSession!.sessionId)
    expect(childSession!.cwd).not.toBe(repo)

    // Lead instructions and tools reached Antigravity over real ACP _meta + stdio MCP bridge.
    for (const name of LEAD_TOOLS) expect(leadSession!.mcpTools).toContain(name)
    for (const name of THREAD_TOOLS) expect(leadSession!.mcpTools).not.toContain(name)
    expect(JSON.stringify(leadSession!.meta)).toContain("You run this project's work.")

    // Child has no Lead or thread tools and receives <thread_reports>.
    for (const name of [...LEAD_TOOLS, ...THREAD_TOOLS]) expect(childSession!.mcpTools).not.toContain(name)
    expect(JSON.stringify(childSession!.meta)).toContain('<thread_reports>')

    const archived = await h.call<ThreadInfo[]>('thread.list', { archived: true })
    const childThread = archived.find((t) => t.parent === lead.id)
    expect(childThread).toBeTruthy()
    expect(childThread!.agent?.kind).toBe('antigravity-agent')
    expect(childThread!.chosen?.model).toBe('antigravity-agent/gemini-4-neon')
    expect(childThread!.without).toContain('thread-tools')

    const conc = h.readConcurrency(h.agyDir)
    expect(conc.maxActive).toBe(1)
    expect(conc.active).toBe(0)
  }, 30_000)

  it('releases the execution slot cleanly when a running child lane is cancelled', async () => {
    const repo = makeRepo()
    const h = await startHarness(repo)

    const lead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'claude-agent/sonnet',
      title: 'Cancel Lead',
      prompt: 'Start cancellable lane',
    })

    // Wait for the child lane to start and enter its holding turn.
    await until(async () => existsSync(join(h.claudeDir, 'child-holding')), (ok) => ok, 'child holding')
    const children = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === lead.id)
    expect(children).toHaveLength(1)
    const slowChild = children[0]!

    // Cancel the running child lane.
    await h.call('thread.stop', { thread: slowChild.id })
    await until(() => h.threadOf(slowChild.id), (t) => t?.status.state !== 'working', 'cancelled child idle')
    await until(() => h.threadOf(lead.id), (t) => t?.status.state !== 'working', 'lead idle after cancel report')

    // Start a subsequent lane to prove no slot was leaked or deadlocked.
    await h.call('thread.send', { thread: lead.id, text: 'Start recovery lane' })
    const recovery = await until(
      async () => (await h.call<ThreadInfo[]>('thread.list', {})).find((t) => t.parent === lead.id && t.title === 'Recovery lane'),
      (t) => Boolean(t && t.status.state !== 'working' && t.activeAt > t.createdAt),
      'recovery lane completed',
    )
    expect(recovery!.agent?.kind).toBe('claude-agent')
    await until(() => h.threadOf(lead.id), (t) => t?.status.state !== 'working', 'lead idle after recovery')

    const conc = h.readConcurrency(h.claudeDir)
    expect(conc.maxActive).toBe(1)
    expect(conc.active).toBe(0)
  }, 30_000)

  it('refuses invalid admission immediately and retires deferred unavailable admission without fallback or leaked slots', async () => {
    const repo = makeRepo()
    const h = await startHarness(repo)

    // Part A: Immediate failed admission (profile override, remote machine, nonexistent cwd).
    const claudeLead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'claude-agent/sonnet',
      title: 'Admission Lead',
      prompt: 'Test failed admission',
    })
    await until(() => h.threadOf(claudeLead.id), (t) => t?.status.state !== 'working', 'admission lead idle')

    const claudeSessions = h.readSessions<{ calls: { name: string; result: { isError?: boolean; content: { text?: string }[] } }[] }>(h.claudeDir)
    expect(claudeSessions).toHaveLength(1)
    const laneStarts = claudeSessions[0]!.calls.filter((c) => c.name === 'lane_start')
    expect(laneStarts).toHaveLength(3)
    expect(laneStarts[0]!.result.isError).toBe(true)
    expect(laneStarts[0]!.result.content[0]!.text).toContain("can't override the profile")
    expect(laneStarts[1]!.result.isError).toBe(true)
    expect(laneStarts[1]!.result.content[0]!.text).toContain('run locally on this machine')
    expect(laneStarts[2]!.result.isError).toBe(true)
    expect(laneStarts[2]!.result.content[0]!.text).toContain('No folder')

    const claudeChildren = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === claudeLead.id)
    expect(claudeChildren).toHaveLength(0)
    expect((await h.boardOf(claudeLead.id)).queued).toEqual([])

    // Part B: Deferred failed admission — Antigravity signs out before parent releases, so dispatch is refused
    // with `model_unavailable` (no fallback, queue retired, no child created).
    const agyLead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'antigravity-agent/gemini-4-neon',
      title: 'Agy Admission Lead',
      prompt: 'Queue then sign out',
    })
    await until(async () => existsSync(join(h.agyDir, 'signed-in')) === false, (ok) => ok, 'agy signed out by turn')
    // Refresh Antigravity's status so `kindUnavailable` sees the sign-out before the parent releases its slot.
    await h.dispatch(AGY_CHECK, {})
    writeFileSync(join(h.agyDir, 'release-parent'), '')
    await until(
      () => h.boardOf(agyLead.id),
      (b) => b.queued.length === 0,
      'refused queued start retired from board',
    )
    await until(() => h.threadOf(agyLead.id), (t) => t?.status.state !== 'working', 'agy admission lead idle')

    const agyChildren = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === agyLead.id)
    expect(agyChildren).toHaveLength(0)
  }, 30_000)
})
