// End-to-end tests of subscription-backed Lead coordination over real MCP transports (Claude Agent's in-process SDK
// MCP server and Antigravity's local stdio MCP bridge) against a real Superego daemon with bundled `app:lead`,
// `worktrees`, `agent-ui`, `thread-tools`, and `thread-reports`. No live inference or installed vendor CLIs required.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { connectSocket, listen, openDaemon } from '@superegotools/daemon'
import { defineApp, PROTOCOL_VERSION, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import agentUi from '@superegotools/agent-ui/daemon'
import decisions from '@superegotools/decisions/daemon'
import { threadReports } from '@superegotools/thread-reports/daemon'
import threadTools from '@superegotools/thread-tools/daemon'
import worktrees from '@superegotools/worktrees/daemon'
import { claudeAgent } from '@superegotools/claude-agent/daemon'
import { antigravityAgent } from '@superegotools/antigravity-agent/daemon'
import { AGY, ANSWER as AGY_ANSWER, CHECK as AGY_CHECK, WAITING as AGY_WAITING, type AgyCheck, type Approval as AgyApproval } from '@superegotools/antigravity-agent/shared'
import { BOARD, LANES_PROFILE, SETTINGS, type Board } from '../shared.ts'
import { profile as leadProfile } from './harness.ts'

const APP = defineApp({ name: 'superego', id: 'superego' })
const FAKE_CLAUDE = fileURLToPath(new URL('./fake-lead-claude.mjs', import.meta.url))
const FAKE_AGY = fileURLToPath(new URL('./fake-lead-agy.mjs', import.meta.url))

const LEAD_TOOLS = [
  'lane_start', 'lane_send', 'lane_read', 'lane_dismiss_stall', 'lane_list', 'lane_archive', 'lane_land',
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

async function startHarness(repo: string, { parallel = 1 }: { parallel?: number } = {}) {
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

  let daemon!: Awaited<ReturnType<typeof openDaemon>>
  let server!: Awaited<ReturnType<typeof listen>>
  let peer!: RpcPeer
  let socket!: Awaited<ReturnType<typeof connectSocket>>['socket']
  let closed = true

  const stopInstance = async () => {
    if (closed) return
    closed = true
    socket.destroy()
    await new Promise<void>((r) => server.close(() => r()))
    await daemon.close()
  }

  const startInstance = async () => {
    daemon = await openDaemon({
      app: APP,
      dataDir,
      defaultCwd: repo,
      agentsDir: join(dataDir, 'agents'),
      appProfiles,
      localServers: [],
      extensions: [
        worktrees,
        agentUi, decisions,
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
    // Profiles load in the background after it opens: Lead's settings (lead.cap) are there only from here on.
    await daemon.profilesLoaded
    const sock = join(dataDir, 'superego.sock')
    server = await listen(daemon, sock)
    const conn = await connectSocket(sock)
    peer = conn.peer as RpcPeer
    socket = conn.socket
    closed = false
    await peer.call('hello', { client: 'superego-app', version: PROTOCOL_VERSION })
    // Wait for Antigravity initial check to settle.
    await until(async () => {
      const { sub, value } = await peer.call('value.watch', { key: AGY }) as { sub: string; value: AgyCheck | null }
      await peer.call('unwatch', { sub })
      return value
    }, (v) => v !== null, 'agy check')
  }

  cleanups.push(stopInstance)
  await startInstance()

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

  // Enforce vendor parallel cap when requested (default 1 for existing tests; pass undefined to test vendor default 3).
  if (parallel !== undefined) {
    await dispatch('settings.set', { key: 'claude-agent.parallel', value: parallel })
    await dispatch('settings.set', { key: 'antigravity-agent.parallel', value: parallel })
  }

  const restart = async () => {
    await stopInstance()
    await startInstance()
  }

  return { call, dispatch, threadOf, boardOf, claudeDir, agyDir, readSessions, readConcurrency, restart }
}

describe('subscription-backed Lead coordination e2e', () => {
  it('runs a supervised local Claude Agent child lane with cap 1, board decision, proof landing, and no profile override', async () => {
    const repo = makeRepo()
    // Decoy pinned profile and project setting to prove subscription-backed Lead never overrides child runtime.
    mkdirSync(join(repo, '.superego', 'profiles', 'pinned'), { recursive: true })
    writeFileSync(join(repo, '.superego', 'profiles', 'pinned', 'profile.ts'), 'export default { model: "openai/gpt-5" }\n')

    const h = await startHarness(repo)
    await h.dispatch('profile.allow', { cwd: repo, name: 'pinned' })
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
      (b) => b.asks.length === 1 && Boolean(b.plan),
      'initial plan and decision on board',
    )
    const decision = boardWithDecision.asks[0]!
    expect(decision.question).toBe('Include exclamation mark?')

    // Wait for the child to finish and the parent to land + archive it (greeting.txt reaches main).
    await until(
      async () => existsSync(join(repo, 'greeting.txt')),
      (ok) => ok,
      'greeting.txt landed onto main',
    )
    expect(readFileSync(join(repo, 'greeting.txt'), 'utf8')).toBe('Hello from supervised lane!\n')

    // Answer the board decision and verify it is recorded on the board and relayed to the resumed parent.
    await h.dispatch('lead.answer', { id: lead.id, ask: decision.id, text: 'Yes' })
    const finalBoard = await until(
      () => h.boardOf(lead.id),
      (b) => b.asks[0]?.answer?.text === 'Yes' && b.plan?.summary === 'Landed and archived.',
      'answered decision and updated board plan',
    )
    expect(finalBoard.asks[0]!.answer?.by).toBe('user')

    // The answer waits for the landing turn to end, then has a turn of its own: idle between the two isn't settled.
    await until(
      async () => {
        const turns = h.readSessions<{ turns: { prompt: string }[] }>(h.claudeDir).flatMap((s) => s.turns)
        const relayed = turns.some((t) => t.prompt.includes('Include exclamation mark?') && t.prompt.includes('Yes'))
        return relayed && (await h.threadOf(lead.id))?.status.state !== 'working'
      },
      (ok) => ok,
      'answer relayed to the lead, and the lead idle',
    )

    // Verify independent sessions, MCP tool inventory and instructions.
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

    // Lead has all 12 lane_* / board_* tools and the thread_* tools.
    for (const name of [...LEAD_TOOLS, ...THREAD_TOOLS]) expect(leadSession!.mcpTools).toContain(name)
    expect(leadSession!.appendSystemPrompt).toContain("You run this project's work.")

    // Child has NO lane_* or board_*, has the thread_* tools, and receives <thread_reports>.
    for (const name of LEAD_TOOLS) expect(childSession!.mcpTools).not.toContain(name)
    for (const name of THREAD_TOOLS) expect(childSession!.mcpTools).toContain(name)
    expect(childSession!.appendSystemPrompt).toContain('<thread_reports>')

    // Verify child thread metadata (archived after landing): same agent/model as parent, with thread-tools.
    const archived = await h.call<ThreadInfo[]>('thread.list', { archived: true })
    const childThread = archived.find((t) => t.parent === lead.id)
    expect(childThread).toBeTruthy()
    expect(childThread!.agent?.kind).toBe('claude-agent')
    expect(childThread!.chosen?.model).toBe('claude-agent/sonnet')
    expect(childThread!.without ?? []).not.toContain('thread-tools')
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
      (b) => b.asks.length === 1 && Boolean(b.plan),
      'agy board plan and decision',
    )
    const decision = boardWithAsk.asks[0]!
    expect(decision.question).toBe('Ship agy?')

    await until(
      async () => existsSync(join(repo, 'agy.txt')),
      (ok) => ok,
      'agy.txt landed onto main',
    )
    expect(readFileSync(join(repo, 'agy.txt'), 'utf8')).toBe('Hello from Antigravity lane!\n')

    await h.dispatch('lead.answer', { id: lead.id, ask: decision.id, text: 'Yes' })
    await until(
      () => h.boardOf(lead.id),
      (b) => b.asks[0]?.answer?.text === 'Yes' && b.plan?.summary === 'Agy lane landed.',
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
    for (const name of [...LEAD_TOOLS, ...THREAD_TOOLS]) expect(leadSession!.mcpTools).toContain(name)
    expect(JSON.stringify(leadSession!.meta)).toContain("You run this project's work.")

    // Child has no Lead tools, has the thread tools, and receives <thread_reports>.
    for (const name of LEAD_TOOLS) expect(childSession!.mcpTools).not.toContain(name)
    for (const name of THREAD_TOOLS) expect(childSession!.mcpTools).toContain(name)
    expect(JSON.stringify(childSession!.meta)).toContain('<thread_reports>')

    const archived = await h.call<ThreadInfo[]>('thread.list', { archived: true })
    const childThread = archived.find((t) => t.parent === lead.id)
    expect(childThread).toBeTruthy()
    expect(childThread!.agent?.kind).toBe('antigravity-agent')
    expect(childThread!.chosen?.model).toBe('antigravity-agent/gemini-4-neon')
    expect(childThread!.without ?? []).not.toContain('thread-tools')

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
    mkdirSync(join(repo, '.superego', 'profiles', 'pinned'), { recursive: true })
    writeFileSync(join(repo, '.superego', 'profiles', 'pinned', 'profile.ts'), 'export default { model: "openai/gpt-5" }\n')
    const h = await startHarness(repo)
    await h.dispatch('profile.allow', { cwd: repo, name: 'pinned' })

    // Part A: Immediate failed admission (incompatible profile, remote machine, nonexistent cwd).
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
    expect(laneStarts[0]!.result.content[0]!.text).toContain("can't run on Claude Agent")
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

  it('pauses Claude Agent Lead on actual rate_limit_event rejection across restart, keeps reports and board decisions safe, and recovers on explicit resume without resubmitting partial work', async () => {
    const repo = makeRepo()
    const h = await startHarness(repo)

    const lead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'claude-agent/sonnet',
      title: 'Claude Quota Lead',
      prompt: 'Test quota pause',
    })

    // Wait for Quota lane 1 to fail on rate_limit_event(rejected) and Lead to record structured paused state.
    const pausedBoard = await until(
      () => h.boardOf(lead.id),
      (b) => Boolean(b.paused) && b.reports.some((r) => r.title === 'Quota lane 1' && r.outcome === 'error'),
      'claude lead paused with failed lane report',
    )
    expect(pausedBoard.paused).toMatchObject({
      kind: 'quota',
      agent: 'claude-agent',
      agentTitle: 'Claude Agent',
      type: 'five_hour',
      resetsAt: 1900000000 * 1000,
      source: { title: 'Quota lane 1', role: 'lane' },
    })
    expect(pausedBoard.queued).toHaveLength(1)
    expect(pausedBoard.queued[0]!.title).toBe('Queued lane 2')

    const failedChildId = pausedBoard.paused!.source.thread

    // Queue a held note via lead.sendBack while paused — must stay held and NOT wake or dispatch.
    await h.dispatch('lead.sendBack', {
      id: lead.id,
      lane: failedChildId,
      text: 'Continue after quota reset',
      flag: 'failed',
    })
    const withHeld = await h.boardOf(lead.id)
    expect(withHeld.held[failedChildId]?.text).toBe('Continue after quota reset')

    // Answer the board decision while paused — recorded on board, must NOT wake exhausted parent.
    const decision = withHeld.asks[0]!
    expect(decision.question).toBe('Proceed after quota resets?')
    await h.dispatch('lead.answer', { id: lead.id, ask: decision.id, text: 'Yes' })
    const afterDecide = await h.boardOf(lead.id)
    expect(afterDecide.asks[0]!.answer?.text).toBe('Yes')

    // Give thread-reports / tick plenty of time to prove no pointless parent wake or queued dispatch occurs.
    await new Promise((r) => setTimeout(r, 250))
    const sessionsBeforeRestart = h.readSessions<{ mcpTools: string[]; turns: { role: string; prompt: string }[] }>(h.claudeDir)
    const leadSessionsBefore = sessionsBeforeRestart.filter((s) => s.mcpTools.includes('lane_start'))
    expect(leadSessionsBefore.reduce((n, s) => n + s.turns.length, 0)).toBe(1)
    const child1SessionsBefore = sessionsBeforeRestart.filter((s) => !s.mcpTools.includes('lane_start'))
    expect(child1SessionsBefore).toHaveLength(1)
    expect(child1SessionsBefore[0]!.turns).toHaveLength(1)

    // Restart the daemon on the same dataDir: paused state, verified reset time, queue, held note, and reports survive.
    await h.restart()
    const restartedBoard = await until(
      () => h.boardOf(lead.id),
      (b) => Boolean(b.paused),
      'paused board after daemon restart',
    )
    expect(restartedBoard.paused).toEqual(pausedBoard.paused)
    expect(restartedBoard.queued.map((q) => q.title)).toEqual(['Queued lane 2'])
    expect(restartedBoard.held[failedChildId]?.text).toBe('Continue after quota reset')
    expect(restartedBoard.reports.some((r) => r.id === failedChildId && r.outcome === 'error')).toBe(true)
    expect(restartedBoard.asks[0]!.answer?.text).toBe('Yes')

    // Even after restart ticks settle, still paused — no queued child started, no parent wake, no auto-retry.
    await new Promise((r) => setTimeout(r, 250))
    const childrenAfterRestart = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === lead.id)
    expect(childrenAfterRestart).toHaveLength(1)
    const sessionsAfterRestart = h.readSessions<{ mcpTools: string[]; turns: { role: string; prompt: string }[] }>(h.claudeDir)
    expect(sessionsAfterRestart.filter((s) => s.mcpTools.includes('lane_start')).reduce((n, s) => n + s.turns.length, 0)).toBe(1)

    // Drop the held note on failedChildId before resuming so we can also verify failedChildId is NEVER auto-resubmitted!
    await h.dispatch('lead.dropNote', { id: lead.id, lane: failedChildId, revision: restartedBoard.held[failedChildId]!.revision })

    // Explicit safe resume: clears paused state, starts Queued lane 2, delivers pending decision to Lead, never resubmits failedChildId.
    await h.dispatch('lead.resume', { id: lead.id })
    await until(
      async () => (await h.call<ThreadInfo[]>('thread.list', {})).find((t) => t.parent === lead.id && t.title === 'Queued lane 2'),
      (t) => Boolean(t && t.status.state !== 'working' && t.activeAt > t.createdAt),
      'queued lane 2 completed after resume',
    )
    const resumedBoard = await until(
      () => h.boardOf(lead.id),
      (b) => !b.paused && b.queued.length === 0 && b.reports.some((r) => r.title === 'Queued lane 2' && r.outcome === 'done'),
      'board unpaused and queued lane 2 reported',
    )
    expect(resumedBoard.paused).toBeUndefined()
    await until(() => h.threadOf(lead.id), (t) => t?.status.state !== 'working', 'lead idle after resume')

    // Failed partial lane was NEVER automatically resubmitted (still 1 turn total for Quota lane 1),
    // and the board decision answered while paused was delivered to Lead once resumed.
    const allSessions = h.readSessions<{ mcpTools: string[]; turns: { role: string; prompt: string }[] }>(h.claudeDir)
    const quotaLaneTurns = allSessions.flatMap((s) => s.turns).filter((t) => t.prompt.includes('Hit Claude quota limit'))
    expect(quotaLaneTurns).toHaveLength(1)
    const leadTurns = allSessions.filter((s) => s.mcpTools.includes('lane_start')).flatMap((s) => s.turns)
    expect(leadTurns.some((t) => t.prompt.includes('Proceed after quota resets?') && t.prompt.includes('Yes'))).toBe(true)

    // Strict concurrency cap 1 throughout pause, restart, and recovery.
    const conc = h.readConcurrency(h.claudeDir)
    expect(conc.maxActive).toBe(1)
    expect(conc.active).toBe(0)
  }, 30_000)

  it('pauses Antigravity Lead on structured RESOURCE_EXHAUSTED across restart, keeps reports and board decisions safe, and recovers on explicit resume without resubmitting partial work', async () => {
    const repo = makeRepo()
    const h = await startHarness(repo)

    const lead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'antigravity-agent/gemini-4-neon',
      title: 'Agy Quota Lead',
      prompt: 'Test agy quota pause',
    })

    const pausedBoard = await until(
      () => h.boardOf(lead.id),
      (b) => Boolean(b.paused) && b.reports.some((r) => r.title === 'Agy quota lane 1' && r.outcome === 'error'),
      'antigravity lead paused with failed lane report',
    )
    expect(pausedBoard.paused).toMatchObject({
      kind: 'quota',
      agent: 'antigravity-agent',
      agentTitle: 'Antigravity',
      type: 'RESOURCE_EXHAUSTED',
      resetsAt: Date.parse('2030-03-18T14:20:00.000Z'),
      source: { title: 'Agy quota lane 1', role: 'lane' },
    })
    expect(pausedBoard.queued.map((q) => q.title)).toEqual(['Agy queued lane 2'])

    const failedChildId = pausedBoard.paused!.source.thread

    // Queue a held note while paused and answer board decision while paused.
    await h.dispatch('lead.sendBack', {
      id: lead.id,
      lane: failedChildId,
      text: 'Resume after reset',
      flag: 'failed',
    })
    const decision = pausedBoard.asks[0]!
    expect(decision.question).toBe('Continue Antigravity rollout?')
    await h.dispatch('lead.answer', { id: lead.id, ask: decision.id, text: 'Yes' })

    // Verify no pointless parent wake into exhausted plan.
    await new Promise((r) => setTimeout(r, 250))
    const sessionsBefore = h.readSessions<{ mcpTools: string[]; turns: { role: string; prompt: string }[] }>(h.agyDir)
    expect(sessionsBefore.filter((s) => s.mcpTools.includes('lane_start')).reduce((n, s) => n + s.turns.length, 0)).toBe(1)

    // Real daemon restart preserves paused state, reset time, queue, held note, decision, and reports.
    await h.restart()
    const restartedBoard = await until(
      () => h.boardOf(lead.id),
      (b) => Boolean(b.paused),
      'agy paused board after daemon restart',
    )
    expect(restartedBoard.paused).toEqual(pausedBoard.paused)
    expect(restartedBoard.queued.map((q) => q.title)).toEqual(['Agy queued lane 2'])
    expect(restartedBoard.held[failedChildId]?.text).toBe('Resume after reset')
    expect(restartedBoard.reports.some((r) => r.id === failedChildId && r.outcome === 'error')).toBe(true)
    expect(restartedBoard.asks[0]!.answer?.text).toBe('Yes')

    // Drop held note on failedChildId so we verify failedChildId is not auto-resubmitted on resume.
    await h.dispatch('lead.dropNote', { id: lead.id, lane: failedChildId, revision: restartedBoard.held[failedChildId]!.revision })

    // Explicit safe resume starts Agy queued lane 2 and unblocks coordination at cap 1.
    await h.dispatch('lead.resume', { id: lead.id })
    await until(
      async () => (await h.call<ThreadInfo[]>('thread.list', {})).find((t) => t.parent === lead.id && t.title === 'Agy queued lane 2'),
      (t) => Boolean(t && t.status.state !== 'working' && t.activeAt > t.createdAt),
      'agy queued lane 2 completed after resume',
    )
    const resumedBoard = await until(
      () => h.boardOf(lead.id),
      (b) => !b.paused && b.queued.length === 0 && b.reports.some((r) => r.title === 'Agy queued lane 2' && r.outcome === 'done'),
      'agy board unpaused and queued lane 2 reported',
    )
    expect(resumedBoard.paused).toBeUndefined()
    await until(() => h.threadOf(lead.id), (t) => t?.status.state !== 'working', 'agy lead idle after resume')

    const allSessions = h.readSessions<{ mcpTools: string[]; turns: { role: string; prompt: string }[] }>(h.agyDir)
    const quotaLaneTurns = allSessions.flatMap((s) => s.turns).filter((t) => t.prompt.includes('Hit Antigravity quota limit'))
    expect(quotaLaneTurns).toHaveLength(1)
    const leadTurns = allSessions.filter((s) => s.mcpTools.includes('lane_start')).flatMap((s) => s.turns)
    expect(leadTurns.some((t) => t.prompt.includes('Continue Antigravity rollout?') && t.prompt.includes('Yes'))).toBe(true)

    const conc = h.readConcurrency(h.agyDir)
    expect(conc.maxActive).toBe(1)
    expect(conc.active).toBe(0)
  }, 30_000)

  it('never treats tier names, allowed_warning events, or ordinary lane errors as quota pauses', async () => {
    const repo = makeRepo()
    const h = await startHarness(repo)

    // Antigravity: session returns tier "Antigravity Starter Quota", child 1 fails with ordinary error -> no pause, child 2 runs.
    const agyLead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'antigravity-agent/gemini-4-neon',
      title: 'Agy Ordinary Lead',
      prompt: 'Test agy ordinary error',
    })
    await until(
      async () => (await h.call<ThreadInfo[]>('thread.list', {})).find((t) => t.parent === agyLead.id && t.title === 'Agy followup lane'),
      (t) => Boolean(t && t.status.state !== 'working' && t.activeAt > t.createdAt),
      'agy followup lane completed despite ordinary error and Starter Quota tier name',
    )
    await until(() => h.threadOf(agyLead.id), (t) => t?.status.state !== 'working', 'agy ordinary lead idle')
    expect((await h.boardOf(agyLead.id)).paused).toBeUndefined()

    // Claude Agent: child 1 receives allowed_warning (not rejected) and fails with ordinary error -> no pause, child 2 runs.
    const claudeLead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'claude-agent/sonnet',
      title: 'Claude Ordinary Lead',
      prompt: 'Test non-quota warning and error',
    })
    await until(
      async () => (await h.call<ThreadInfo[]>('thread.list', {})).find((t) => t.parent === claudeLead.id && t.title === 'Followup lane'),
      (t) => Boolean(t && t.status.state !== 'working' && t.activeAt > t.createdAt),
      'claude followup lane completed despite allowed_warning and ordinary error',
    )
    await until(() => h.threadOf(claudeLead.id), (t) => t?.status.state !== 'working', 'claude ordinary lead idle')
    expect((await h.boardOf(claudeLead.id)).paused).toBeUndefined()
  }, 30_000)

  it('says the one slot it shares whatever Lanes at once is, and cancels a queued start while the rest go on in turn', async () => {
    const repo = makeRepo()
    const h = await startHarness(repo, { parallel: undefined })
    await h.dispatch('settings.set', { key: SETTINGS.cap, value: 4 })
    const lead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo, profile: 'lead', model: 'claude-agent/sonnet', title: 'Cancelling Lead', prompt: 'Test cancelling queued lanes',
    })
    const lanes = async () => (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === lead.id)
    await until(lanes, (all) => all.length === 2 && all.every((t) => t.status.state !== 'working' && t.activeAt > t.createdAt), 'the other two done')
    await until(() => h.threadOf(lead.id), (t) => t?.status.state !== 'working', 'lead idle')
    expect((await lanes()).map((t) => t.title).sort()).toEqual(['First lane', 'Last lane'])

    const { calls } = h.readSessions<{ mcpTools: string[]; calls: { name: string; result: { content: { text?: string }[] } }[] }>(h.claudeDir)
      .find((s) => s.mcpTools.includes('lane_start'))!
    const replies = (name: string) => calls.filter((c) => c.name === name).map((c) => c.result.content.map((b) => b.text ?? '').join('\n'))
    const [first, second, third] = replies('lane_start')
    const limit = `On Claude Agent, you and your lanes work one at a time, whatever Settings' "Lanes at once" says: end your turn so`
    expect(first).toMatch(/^Queued as queued-\w+\. On /)
    expect(first).toContain(`${limit} it can start`)
    expect(second).toMatch(/^Queued as queued-\w+, 1 queued before it\. On /)
    expect(third).toContain(`${limit} they can start`)
    const cancelled = /queued-\w+/.exec(second!)![0]
    expect(replies('lane_archive')).toEqual([`Cancelled "Cancelled lane" (${cancelled}) before it started.`])

    const board = await h.boardOf(lead.id)
    expect(board.queued).toEqual([])
    expect(board.plan!.waves[0]!.lanes.map((l) => l.ref).sort()).toEqual((await lanes()).map((t) => t.id).sort())
    expect(h.readConcurrency(h.claudeDir).maxActive).toBe(1)
  }, 30_000)

  it('enforces single-slot serialization at vendor default parallel=3 across queued starts, lane_send to idle lanes, multiple held notes, lead.sendBack, decision relays, and thread-reports', async () => {
    const repo = makeRepo()
    const h = await startHarness(repo, { parallel: undefined })

    const lead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'claude-agent/sonnet',
      title: 'Serial Lead',
      prompt: 'Test serialization',
    })

    // Wait for Serial lane 1 to be actively running, then answer the board decision while it runs.
    // The decision relay MUST NOT wake the parent while Serial lane 1 is running.
    await until(async () => existsSync(join(h.claudeDir, 'serial-1-running')), (ok) => ok, 'serial lane 1 running')
    const boardWhileRunning = await h.boardOf(lead.id)
    const decision = boardWhileRunning.asks[0]!
    await h.dispatch('lead.answer', { id: lead.id, ask: decision.id, text: 'Yes' })

    // Wait for both Serial lane 1 and Serial lane 2 to finish and Lead to go idle.
    await until(
      async () => {
        const children = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === lead.id)
        return children.length === 2 && children.every((c) => c.status.state !== 'working' && c.activeAt > c.createdAt)
      },
      (ok) => ok,
      'both serial lanes finished',
    )
    await until(
      () => h.threadOf(lead.id),
      (t) => t?.status.state !== 'working',
      'lead idle after both serial lanes',
    )

    // Now both lanes are idle. Ask Lead to call lane_send on BOTH idle lanes in one turn:
    // - neither lane may start while parent is working
    // - lane_send must NOT claim an idle lane "is working"
    // - on tick, the two held notes must be delivered strictly one at a time, not concurrently
    await h.call('thread.send', { thread: lead.id, text: 'Send followups to both lanes' })
    await until(
      async () => {
        const b = await h.boardOf(lead.id)
        const children = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === lead.id)
        const parent = await h.threadOf(lead.id)
        const followups = h.readSessions<{ turns: { role: string; prompt: string }[] }>(h.claudeDir)
          .flatMap((s) => s.turns)
          .filter((t) => t.role === 'child' && t.prompt.includes('Followup for lane')).length
        return {
          held: Object.keys(b.held),
          sending: Object.keys(b.unconfirmed ?? {}),
          children: children.map((c) => ({ id: c.id, state: c.status.state })),
          parent: parent?.status.state,
          followups,
        }
      },
      (s) => s.held.length === 0 && s.children.every((c) => c.state !== 'working') && s.parent !== 'working' && s.followups === 2,
      'both held followups delivered and completed',
      5_000,
    )

    // Verify lane_send never claimed an idle lane "is working".
    const sessionsAfterFollowup = h.readSessions<{ calls: { name: string; result: { content: { text?: string }[] } }[] }>(h.claudeDir)
    const laneSendCalls = sessionsAfterFollowup.flatMap((s) => s.calls).filter((c) => c.name === 'lane_send')
    expect(laneSendCalls).toHaveLength(2)
    for (const call of laneSendCalls) {
      const reply = call.result.content.map((b) => b.text ?? '').join('\n')
      expect(reply).not.toContain('is working')
      expect(reply).toContain('slot')
    }

    // Now test lead.sendBack on an idle lane: child starts AND relay notifies parent without overlapping child!
    const children = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === lead.id)
    const targetLane = children[0]!
    await h.dispatch('lead.sendBack', {
      id: lead.id,
      lane: targetLane.id,
      text: 'Sendback serial check',
      flag: 'proof',
    })
    await until(
      async () => {
        const turns = h.readSessions<{ mcpTools: string[]; turns: { prompt: string }[] }>(h.claudeDir)
        const childGot = turns.flatMap((s) => s.turns).some((t) => t.prompt.includes('Sendback serial check'))
        const leadGot = turns.filter((s) => s.mcpTools.includes('lane_start')).flatMap((s) => s.turns).some((t) => t.prompt.includes('Sendback serial check'))
        const parent = await h.threadOf(lead.id)
        const lane = await h.threadOf(targetLane.id)
        return childGot && leadGot && parent?.status.state !== 'working' && lane?.status.state !== 'working'
      },
      (ok) => ok,
      'sendBack delivered to child and relayed to parent',
    )

    // Verify decision was delivered to parent once (not lost or duplicated).
    const allSessions = h.readSessions<{ mcpTools: string[]; turns: { prompt: string }[] }>(h.claudeDir)
    const leadTurns = allSessions.filter((s) => s.mcpTools.includes('lane_start')).flatMap((s) => s.turns)
    expect(leadTurns.filter((t) => t.prompt.includes('Approve serial rollout?'))).toHaveLength(1)

    // Strict single concurrent slot throughout at vendor default parallel=3!
    const conc = h.readConcurrency(h.claudeDir)
    expect(conc.maxActive).toBe(1)
    expect(conc.active).toBe(0)
  }, 30_000)

  it('drains child report and wakes parent after parent-only quota + queued child (no outbox decision) across restart at default parallel=3', async () => {
    const repo = makeRepo()
    const h = await startHarness(repo, { parallel: undefined })

    const lead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'claude-agent/sonnet',
      title: 'Parent Quota Queued Only',
      prompt: 'Test parent quota queued only',
    })

    const pausedBoard = await until(
      () => h.boardOf(lead.id),
      (b) => Boolean(b.paused) && b.queued.length === 1,
      'paused on parent quota with queued child only',
    )
    expect(pausedBoard.paused?.source.role).toBe('lead')

    await h.restart()
    await until(() => h.boardOf(lead.id), (b) => Boolean(b.paused), 'paused after restart')

    // Resume: NO paused decision in outbox, so parent's facts['claude-agent'].quota is STILL set when the queued
    // child finishes. thread-reports must NOT block the child's report on stale quota!
    await h.dispatch('lead.resume', { id: lead.id })
    await until(
      async () => {
        const b = await h.boardOf(lead.id)
        const parent = await h.threadOf(lead.id)
        const leadTurns = h.readSessions<{ mcpTools: string[]; turns: { prompt: string }[] }>(h.claudeDir)
          .filter((s) => s.mcpTools.includes('lane_start'))
          .flatMap((s) => s.turns)
        return !b.paused && b.queued.length === 0 && parent?.status.state !== 'working' &&
          leadTurns.some((t) => t.prompt.includes('Only queued child'))
      },
      (ok) => ok,
      'parent woken by thread-reports after parent-only quota resume',
    )

    const leadTurns = h.readSessions<{ mcpTools: string[]; turns: { prompt: string }[] }>(h.claudeDir)
      .filter((s) => s.mcpTools.includes('lane_start'))
      .flatMap((s) => s.turns)
    expect(leadTurns.filter((t) => t.prompt.includes('Test parent quota queued only'))).toHaveLength(1)
    expect((await h.boardOf(lead.id)).paused).toBeUndefined()

    const conc = h.readConcurrency(h.claudeDir)
    expect(conc.maxActive).toBe(1)
    expect(conc.active).toBe(0)
  }, 30_000)

  it('recovers from quota rejection on the parent Lead itself with paused decision, held note, and queued child across restart at default parallel=3 without blocking reports or replaying failed turn', async () => {
    const repo = makeRepo()
    const h = await startHarness(repo, { parallel: undefined })

    // 1. Start a Claude Agent Lead with one completed idle child lane, then hit quota on the parent itself
    //    while queuing a second child and asking a decision.
    const lead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'claude-agent/sonnet',
      title: 'Parent Quota Lead',
      prompt: 'Start idle lane first',
    })
    const existingLane = await until(
      async () => (await h.call<ThreadInfo[]>('thread.list', {})).find((t) => t.parent === lead.id && t.title === 'Existing idle lane'),
      (t) => Boolean(t && t.status.state !== 'working' && t.activeAt > t.createdAt),
      'existing idle lane completed',
    )
    await until(() => h.threadOf(lead.id), (t) => t?.status.state !== 'working', 'lead idle before parent quota turn')

    await h.call('thread.send', { thread: lead.id, text: 'Test parent quota pause' })

    const pausedBoard = await until(
      () => h.boardOf(lead.id),
      (b) => Boolean(b.paused) && b.queued.length === 1 && b.asks.length === 1,
      'claude lead paused on parent quota',
    )
    expect(pausedBoard.paused).toMatchObject({
      kind: 'quota',
      agent: 'claude-agent',
      source: { thread: lead.id, role: 'lead' },
    })

    // Queue a held note on the existing idle lane AND answer the board decision while paused.
    await h.dispatch('lead.sendBack', {
      id: lead.id,
      lane: existingLane!.id,
      text: 'Sendback serial after parent quota',
      flag: 'proof',
    })
    const decision = pausedBoard.asks[0]!
    await h.dispatch('lead.answer', { id: lead.id, ask: decision.id, text: 'Yes' })
    const turnsBeforeRestart = h.readSessions<{ mcpTools: string[]; turns: unknown[] }>(h.claudeDir)
      .filter((s) => s.mcpTools.includes('lane_start'))
      .reduce((n, s) => n + s.turns.length, 0)
    await new Promise((r) => setTimeout(r, 200))
    expect(h.readSessions<{ mcpTools: string[]; turns: unknown[] }>(h.claudeDir)
      .filter((s) => s.mcpTools.includes('lane_start'))
      .reduce((n, s) => n + s.turns.length, 0)).toBe(turnsBeforeRestart)

    // Restart daemon while paused on parent quota.
    await h.restart()
    const restartedBoard = await until(
      () => h.boardOf(lead.id),
      (b) => Boolean(b.paused),
      'parent quota paused board after restart',
    )
    expect(restartedBoard.paused?.source.role).toBe('lead')
    expect(restartedBoard.queued).toHaveLength(1)
    expect(restartedBoard.held[existingLane!.id]?.text).toBe('Sendback serial after parent quota')

    // Explicit resume: clears paused, delivers held note to existing lane, starts queued child, delivers reports
    // and paused decision, never replays failed parent turn, never re-pauses, strictly cap 1.
    await h.dispatch('lead.resume', { id: lead.id })
    await until(
      async () => {
        const b = await h.boardOf(lead.id)
        const parent = await h.threadOf(lead.id)
        const sessions = h.readSessions<{ mcpTools: string[]; turns: { role: string; prompt: string }[] }>(h.claudeDir)
        const leadTurns = sessions.filter((s) => s.mcpTools.includes('lane_start')).flatMap((s) => s.turns)
        const childTurns = sessions.filter((s) => !s.mcpTools.includes('lane_start')).flatMap((s) => s.turns)
        const gotReport = leadTurns.some((t) => t.prompt.includes('After parent quota'))
        const gotDecision = leadTurns.some((t) => t.prompt.includes('Resume after parent quota?') && t.prompt.includes('Yes'))
        const gotHeld = childTurns.some((t) => t.prompt.includes('Sendback serial after parent quota'))
        return !b.paused && b.queued.length === 0 && Object.keys(b.held).length === 0 &&
          parent?.status.state !== 'working' && gotReport && gotDecision && gotHeld
      },
      (ok) => ok,
      'parent woke with child report, held note ran, and paused decision delivered after resume',
    )

    // Failed parent turn was NEVER replayed.
    const leadTurns = h.readSessions<{ mcpTools: string[]; turns: { prompt: string }[] }>(h.claudeDir)
      .filter((s) => s.mcpTools.includes('lane_start'))
      .flatMap((s) => s.turns)
    expect(leadTurns.filter((t) => t.prompt.includes('Test parent quota pause'))).toHaveLength(1)
    expect((await h.boardOf(lead.id)).paused).toBeUndefined()

    const conc = h.readConcurrency(h.claudeDir)
    expect(conc.maxActive).toBe(1)
    expect(conc.active).toBe(0)

    // 2. Antigravity parent hits RESOURCE_EXHAUSTED after queuing a child and asking a decision.
    const agyLead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'antigravity-agent/gemini-4-neon',
      title: 'Agy Parent Quota Lead',
      prompt: 'Test agy parent quota pause',
    })
    const agyPaused = await until(
      () => h.boardOf(agyLead.id),
      (b) => Boolean(b.paused) && b.queued.length === 1 && b.asks.length === 1,
      'agy lead paused on parent quota',
    )
    expect(agyPaused.paused?.source.role).toBe('lead')
    await h.dispatch('lead.answer', { id: agyLead.id, ask: agyPaused.asks[0]!.id, text: 'Yes' })
    await h.restart()
    await until(() => h.boardOf(agyLead.id), (b) => Boolean(b.paused), 'agy paused after restart')
    await h.dispatch('lead.resume', { id: agyLead.id })
    await until(
      async () => {
        const b = await h.boardOf(agyLead.id)
        const parent = await h.threadOf(agyLead.id)
        const turns = h.readSessions<{ mcpTools: string[]; turns: { prompt: string }[] }>(h.agyDir)
          .filter((s) => s.mcpTools.includes('lane_start'))
          .flatMap((s) => s.turns)
        return !b.paused && b.queued.length === 0 && parent?.status.state !== 'working' &&
          turns.some((t) => t.prompt.includes('Agy after parent quota')) &&
          turns.some((t) => t.prompt.includes('Resume agy after parent quota?') && t.prompt.includes('Yes'))
      },
      (ok) => ok,
      'agy parent woke with child report and paused decision after resume',
    )
    const agyConc = h.readConcurrency(h.agyDir)
    expect(agyConc.maxActive).toBe(1)
    expect(agyConc.active).toBe(0)
  }, 30_000)

  it('holds the shared slot through an open Antigravity parent permission approval at default parallel=3, drains cleanly on approval, and does not deadlock auth-blocked threads with no open turn', async () => {
    const repo = makeRepo()
    const h = await startHarness(repo, { parallel: undefined })

    const lead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'antigravity-agent/gemini-4-neon',
      title: 'Approval Lead',
      prompt: 'Start agy idle lane first',
    })
    const idleLane = await until(
      async () => (await h.call<ThreadInfo[]>('thread.list', {})).find((t) => t.parent === lead.id && t.title === 'Agy idle lane'),
      (t) => Boolean(t && t.status.state !== 'working' && t.activeAt > t.createdAt),
      'agy idle lane completed',
    )
    await until(() => h.threadOf(lead.id), (t) => t?.status.state !== 'working', 'approval lead idle')

    // Parent queues a child lane, holds a note for the idle lane, and requests ACP permission for board_plan in the SAME prompt.
    await h.call('thread.send', { thread: lead.id, text: 'Queue child then request board_plan approval' })
    const blockedParent = await until(
      () => h.threadOf(lead.id),
      (t) => t?.status.state === 'blocked' && t.status.kind === 'permission',
      'parent blocked on vendor permission approval',
    )
    expect(blockedParent!.status.kind).toBe('permission')

    const waitingApprovals = await until(async () => {
      const { sub, value } = await h.call<{ sub: string; value: AgyApproval[] }>('value.watch', { key: AGY_WAITING, scope: lead.id })
      await h.call('unwatch', { sub })
      return value
    }, (list) => list.length === 1, 'waiting board_plan approval')
    const approval = waitingApprovals[0]!

    // Shared admission must recognize the open parent turn even though status is `blocked`.
    expect(await h.call('lead.claimSlot', { id: lead.id })).toEqual({ admitted: false, external: true })

    // Answer the board decision while the parent is held on permission: relay must queue it in outbox, not wake/overlap.
    const boardBeforeDecide = await h.boardOf(lead.id)
    const approvalDecision = boardBeforeDecide.asks[0]!
    expect(approvalDecision.question).toBe('Ship approved plan?')
    await h.dispatch('lead.answer', { id: lead.id, ask: approvalDecision.id, text: 'Yes' })

    // Hold the approval across multiple scheduler ticks (tickMs=50ms): queued child and held note must NOT launch.
    await new Promise((r) => setTimeout(r, 300))
    const boardWhileHeld = await h.boardOf(lead.id)
    expect(boardWhileHeld.queued.map((q) => q.title)).toEqual(['Approval queued lane'])
    expect(boardWhileHeld.held[idleLane!.id]?.text).toBe('Followup after approval')
    const childrenWhileHeld = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === lead.id)
    expect(childrenWhileHeld).toHaveLength(1)
    expect(childrenWhileHeld[0]!.status.state).not.toBe('working')
    const concWhileHeld = h.readConcurrency(h.agyDir)
    expect(concWhileHeld.active).toBe(1)
    expect(concWhileHeld.maxActive).toBe(1)

    // Approve the permission: parent finishes board_plan and releases its turn, then queued child, held note, and relayed decision drain serially.
    await h.dispatch(AGY_ANSWER, { id: approval.id, choice: 'allow' })
    await until(
      async () => {
        const b = await h.boardOf(lead.id)
        const parent = await h.threadOf(lead.id)
        const children = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === lead.id)
        const sessions = h.readSessions<{ mcpTools: string[]; turns: { prompt: string }[] }>(h.agyDir)
        const leadTurns = sessions.filter((s) => s.mcpTools.includes('lane_start')).flatMap((s) => s.turns)
        const childTurns = sessions.filter((s) => !s.mcpTools.includes('lane_start')).flatMap((s) => s.turns)
        return b.plan?.title === 'Approved plan' &&
          b.queued.length === 0 &&
          Object.keys(b.held).length === 0 &&
          children.length === 2 &&
          children.every((c) => c.status.state !== 'working' && c.activeAt > c.createdAt) &&
          parent?.status.state !== 'working' &&
          leadTurns.some((t) => t.prompt.includes('Ship approved plan?')) &&
          childTurns.some((t) => t.prompt.includes('Followup after approval'))
      },
      (ok) => ok,
      'plan saved, queued lane, held note, and relayed decision drained after approval',
    )

    const concAfterDrain = h.readConcurrency(h.agyDir)
    expect(concAfterDrain.maxActive).toBe(1)
    expect(concAfterDrain.active).toBe(0)

    // Contrast: a thread blocked on auth (`kind: 'auth'`) has NO open turn and must NOT deadlock slot admission.
    await h.call('thread.send', { thread: lead.id, text: 'Test agy auth blocked' })
    const authBlocked = await until(
      () => h.threadOf(lead.id),
      (t) => t?.status.state === 'blocked' && t.status.kind === 'auth',
      'parent blocked on auth with no open turn',
    )
    expect(authBlocked!.status.kind).toBe('auth')
    expect(await h.call('lead.claimSlot', { id: lead.id })).toEqual({ admitted: true, external: true })
    await h.call('lead.releaseClaim', { id: lead.id })

    const finalConc = h.readConcurrency(h.agyDir)
    expect(finalConc.maxActive).toBe(1)
    expect(finalConc.active).toBe(0)
  }, 30_000)

  it('acquires fresh activeAt inside withSlots so concurrent lead.decide with finishing parent turn, held notes, and queued child never overlaps, duplicates, or loses work at default parallel=3', async () => {
    const repo = makeRepo()
    const h = await startHarness(repo, { parallel: undefined })

    const lead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'antigravity-agent/gemini-4-neon',
      title: 'Race Lead',
      prompt: 'Start agy idle lane first',
    })
    const idleLane = await until(
      async () => (await h.call<ThreadInfo[]>('thread.list', {})).find((t) => t.parent === lead.id && t.title === 'Agy idle lane'),
      (t) => Boolean(t && t.status.state !== 'working' && t.activeAt > t.createdAt),
      'agy idle lane completed before race',
    )
    await until(() => h.threadOf(lead.id), (t) => t?.status.state !== 'working', 'race lead idle')

    // Start a parent turn that queues a child, holds a note, asks a board decision, and pauses right before finishing.
    await h.call('thread.send', { thread: lead.id, text: 'Test agy concurrent relay race' })
    await until(async () => existsSync(join(h.agyDir, 'race-parent-ready')), (ok) => ok, 'race parent ready')
    const readyBoard = await until(
      () => h.boardOf(lead.id),
      (b) => b.asks.length === 1 && b.queued.length === 1 && Boolean(b.held[idleLane!.id]),
      'board populated with decision, queued child, and held note',
    )
    const decision = readyBoard.asks[0]!

    // Release the parent turn and concurrently fire lead.decide + lead.sendBack as activeAt advances.
    writeFileSync(join(h.agyDir, 'release-race-parent'), '')
    await Promise.all([
      h.dispatch('lead.answer', { id: lead.id, ask: decision.id, text: 'Yes' }),
      h.dispatch('lead.sendBack', { id: lead.id, lane: idleLane!.id, text: 'Concurrent sendBack', flag: 'proof' }),
    ])

    await until(
      async () => {
        const b = await h.boardOf(lead.id)
        const parent = await h.threadOf(lead.id)
        const children = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === lead.id)
        const sessions = h.readSessions<{ mcpTools: string[]; turns: { prompt: string }[] }>(h.agyDir)
        const leadTurns = sessions.filter((s) => s.mcpTools.includes('lane_start')).flatMap((s) => s.turns)
        const childTurns = sessions.filter((s) => !s.mcpTools.includes('lane_start')).flatMap((s) => s.turns)
        return b.queued.length === 0 &&
          Object.keys(b.held).length === 0 &&
          children.length === 2 &&
          children.every((c) => c.status.state !== 'working' && c.activeAt > c.createdAt) &&
          parent?.status.state !== 'working' &&
          leadTurns.some((t) => t.prompt.includes('Approve concurrent relay?')) &&
          leadTurns.some((t) => t.prompt.includes('Concurrent sendBack')) &&
          childTurns.some((t) => t.prompt.includes('Held note during race')) &&
          childTurns.some((t) => t.prompt.includes('Concurrent sendBack'))
      },
      (ok) => ok,
      'all concurrent race work drained cleanly',
    )

    const sessions = h.readSessions<{ mcpTools: string[]; turns: { prompt: string }[] }>(h.agyDir)
    const leadTurns = sessions.filter((s) => s.mcpTools.includes('lane_start')).flatMap((s) => s.turns)
    const childTurns = sessions.filter((s) => !s.mcpTools.includes('lane_start')).flatMap((s) => s.turns)
    // Delivered exactly once — no duplication and no loss.
    expect(leadTurns.filter((t) => t.prompt.includes('Approve concurrent relay?'))).toHaveLength(1)
    expect(childTurns.filter((t) => t.prompt.includes('Agy slow serial work'))).toHaveLength(1)

    const conc = h.readConcurrency(h.agyDir)
    expect(conc.maxActive).toBe(1)
    expect(conc.active).toBe(0)
  }, 30_000)

  it('runs compatible lane profiles (explicit and Lanes run as) on Claude Agent and Antigravity Leads while surfacing unallowed, broken, Lead, thread-reports-excluded, and incompatible profiles', async () => {
    const repo = makeRepo()
    const unallowedMarker = join(repo, '.unallowed-ran')
    const writeProjProfile = (name: string, body: string) => {
      const dir = join(repo, '.superego', 'profiles', name)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'profile.ts'), `${body}\n`)
    }
    writeProjProfile('implementer', `export default { agent: ['superego', 'claude-agent', 'antigravity-agent'], prompt: 'OUTWYL_IMPLEMENTER_RULE' }`)
    writeProjProfile('unallowed-impl', `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(unallowedMarker)}, 'ran')\nexport default { agent: ['superego', 'claude-agent', 'antigravity-agent'], prompt: 'NEVER_RUN' }`)
    writeProjProfile('no-reports', `export default { agent: ['claude-agent', 'antigravity-agent'], without: ['thread-reports'], prompt: 'NO_REPORTS' }`)
    writeProjProfile('broken-impl', `export default {`)
    writeProjProfile('native-only', `export default { prompt: 'NATIVE_ONLY' }`)
    writeProjProfile('claude-only', `export default { agent: 'claude-agent', prompt: 'CLAUDE_ONLY' }`)

    const h = await startHarness(repo)
    await h.dispatch('profile.allow', { cwd: repo, name: 'implementer' })
    await h.dispatch('profile.allow', { cwd: repo, name: 'no-reports' })
    await h.dispatch('profile.allow', { cwd: repo, name: 'broken-impl' })
    await h.dispatch('profile.allow', { cwd: repo, name: 'native-only' })
    await h.dispatch('profile.allow', { cwd: repo, name: 'claude-only' })
    const project = await h.dispatch<{ id: string }>('project.create', { path: repo })
    await h.dispatch('project.update', { id: project.id, here: { [LANES_PROFILE]: 'implementer' } })

    // 1. Claude Agent Lead: rejects unallowed, Lead, no-reports, broken, and native-only; runs both explicit and setting `implementer`.
    const claudeLead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'claude-agent/sonnet',
      title: 'Claude Lane Profiles',
      prompt: 'Test compatible lane profiles',
    })
    await until(
      async () => {
        const children = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === claudeLead.id)
        const parent = await h.threadOf(claudeLead.id)
        return children.length === 2 && children.every((c) => c.status.state !== 'working' && c.activeAt > c.createdAt) && parent?.status.state !== 'working'
      },
      (ok) => ok,
      'both claude compatible lane profile children finished',
    )
    const claudeChildren = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === claudeLead.id)
    expect(claudeChildren.map((c) => c.title).sort()).toEqual(['Implementer lane', 'Setting lane'])
    for (const child of claudeChildren) {
      expect(child.profile).toMatchObject({ name: 'implementer', scope: 'project' })
      expect(child.agent?.kind).toBe('claude-agent')
      expect(child.chosen?.model).toBe('claude-agent/sonnet')
    }
    const claudeSessions = h.readSessions<{
      appendSystemPrompt?: string; mcpTools: string[]; calls: { name: string; result: { isError?: boolean; content: { text?: string }[] } }[]
    }>(h.claudeDir)
    const claudeLeadSession = claudeSessions.find((s) => s.mcpTools.includes('lane_start'))!
    const claudeLaneStarts = claudeLeadSession.calls.filter((c) => c.name === 'lane_start')
    expect(claudeLaneStarts[0]!.result.isError).toBe(true)
    expect(claudeLaneStarts[0]!.result.content[0]!.text).toContain('allow it first')
    expect(claudeLaneStarts[1]!.result.isError).toBe(true)
    expect(claudeLaneStarts[1]!.result.content[0]!.text).toContain("can't run as a Lead")
    expect(claudeLaneStarts[2]!.result.isError).toBe(true)
    expect(claudeLaneStarts[2]!.result.content[0]!.text).toContain('excludes thread-reports')
    expect(claudeLaneStarts[3]!.result.isError).toBe(true)
    expect(claudeLaneStarts[4]!.result.isError).toBe(true)
    expect(claudeLaneStarts[4]!.result.content[0]!.text).toContain("can't run on Claude Agent")
    expect(claudeLaneStarts[5]!.result.isError).not.toBe(true)
    expect(claudeLaneStarts[6]!.result.isError).not.toBe(true)
    expect(existsSync(unallowedMarker)).toBe(false)

    const claudeChildSessions = claudeSessions.filter((s) => !s.mcpTools.includes('lane_start'))
    expect(claudeChildSessions).toHaveLength(2)
    for (const s of claudeChildSessions) {
      expect(s.appendSystemPrompt).toContain('OUTWYL_IMPLEMENTER_RULE')
      for (const name of LEAD_TOOLS) expect(s.mcpTools).not.toContain(name)
    }
    expect(h.readConcurrency(h.claudeDir).maxActive).toBe(1)

    // 2. Project settings -> Lanes run as surfaces unapproved, broken, and no-reports profiles rather than dropping them;
    //    turning off thread-reports on the machine also refuses lane_start.
    for (const [setting, expected] of [
      ['unallowed-impl', 'allow it first'],
      ['broken-impl', ''],
      ['no-reports', 'excludes thread-reports'],
    ] as const) {
      await h.dispatch('project.update', { id: project.id, here: { [LANES_PROFILE]: setting } })
      await h.call('thread.send', { thread: claudeLead.id, text: 'Try setting lane once' })
      await until(() => h.threadOf(claudeLead.id), (t) => t?.status.state !== 'working', `claude lead idle after ${setting}`)
      const latest = h.readSessions<{ mcpTools: string[]; calls: { name: string; result: { isError?: boolean; content: { text?: string }[] } }[] }>(h.claudeDir)
        .filter((s) => s.mcpTools.includes('lane_start'))
        .flatMap((s) => s.calls.filter((c) => c.name === 'lane_start'))
        .at(-1)!
      expect(latest.result.isError, setting).toBe(true)
      if (expected) expect(latest.result.content[0]!.text, setting).toContain(expected)
    }
    expect((await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === claudeLead.id)).toHaveLength(2)
    expect(existsSync(unallowedMarker)).toBe(false)

    // An allowed profile for another agent, as Lanes run as or as the folder's default: the lane runs with no profile, on Lead's agent.
    await h.dispatch('profile.setDefault', { id: project.id, profile: 'native-only' })
    for (const [i, setting] of ['native-only', null].entries()) {
      await h.dispatch('project.update', { id: project.id, here: { [LANES_PROFILE]: setting } })
      const before = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === claudeLead.id).map((t) => t.id)
      expect(before).toHaveLength(2 + i)
      await h.call('thread.send', { thread: claudeLead.id, text: 'Try setting lane once' })
      const lane = await until(
        async () => (await h.call<ThreadInfo[]>('thread.list', {})).find((t) => t.parent === claudeLead.id && !before.includes(t.id)),
        (t) => Boolean(t && t.status.state !== 'working' && t.activeAt > t.createdAt),
        `profile-free lane with Lanes run as ${setting}`,
      )
      expect(lane!.profile).toBeUndefined()
      expect(lane!.agent?.kind).toBe('claude-agent')
      expect(lane!.chosen?.model).toBe('claude-agent/sonnet')
      await until(() => h.threadOf(claudeLead.id), (t) => t?.status.state !== 'working', 'claude lead idle after its lane')
    }

    await h.dispatch('project.update', { id: project.id, here: { [LANES_PROFILE]: 'implementer' } })
    await h.call('settings.set', { key: 'extensions.thread-reports', value: false })
    await h.call('thread.send', { thread: claudeLead.id, text: 'Try setting lane once' })
    await until(() => h.threadOf(claudeLead.id), (t) => t?.status.state !== 'working', 'claude lead idle with thread-reports off')
    const offCall = h.readSessions<{ mcpTools: string[]; calls: { name: string; result: { isError?: boolean; content: { text?: string }[] } }[] }>(h.claudeDir)
      .filter((s) => s.mcpTools.includes('lane_start'))
      .flatMap((s) => s.calls.filter((c) => c.name === 'lane_start'))
      .at(-1)!
    expect(offCall.result.isError).toBe(true)
    expect(offCall.result.content[0]!.text).toContain("Thread reports isn't turned on")
    await h.call('settings.set', { key: 'extensions.thread-reports', value: true })

    // 3. Antigravity Lead: rejects unallowed, no-reports, broken, and claude-only; runs both explicit and setting `implementer`.
    const agyLead = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      profile: 'lead',
      model: 'antigravity-agent/gemini-4-neon',
      title: 'Agy Lane Profiles',
      prompt: 'Test compatible agy lane profiles',
    })
    await until(
      async () => {
        const children = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === agyLead.id)
        const parent = await h.threadOf(agyLead.id)
        return children.length === 2 && children.every((c) => c.status.state !== 'working' && c.activeAt > c.createdAt) && parent?.status.state !== 'working'
      },
      (ok) => ok,
      'both agy compatible lane profile children finished',
    )
    const agyChildren = (await h.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === agyLead.id)
    expect(agyChildren.map((c) => c.title).sort()).toEqual(['Agy implementer lane', 'Agy setting lane'])
    for (const child of agyChildren) {
      expect(child.profile).toMatchObject({ name: 'implementer', scope: 'project' })
      expect(child.agent?.kind).toBe('antigravity-agent')
      expect(child.chosen?.model).toBe('antigravity-agent/gemini-4-neon')
    }
    const agySessions = h.readSessions<{
      meta?: Record<string, unknown>; mcpTools: string[]; calls: { name: string; result: { isError?: boolean; content: { text?: string }[] } }[]
    }>(h.agyDir)
    const agyLeadSession = agySessions.find((s) => s.mcpTools.includes('lane_start'))!
    const agyLaneStarts = agyLeadSession.calls.filter((c) => c.name === 'lane_start')
    expect(agyLaneStarts[0]!.result.isError).toBe(true)
    expect(agyLaneStarts[0]!.result.content[0]!.text).toContain('allow it first')
    expect(agyLaneStarts[1]!.result.isError).toBe(true)
    expect(agyLaneStarts[1]!.result.content[0]!.text).toContain('excludes thread-reports')
    expect(agyLaneStarts[2]!.result.isError).toBe(true)
    expect(agyLaneStarts[3]!.result.isError).toBe(true)
    expect(agyLaneStarts[3]!.result.content[0]!.text).toContain("can't run on Antigravity")
    expect(agyLaneStarts[4]!.result.isError).not.toBe(true)
    expect(agyLaneStarts[5]!.result.isError).not.toBe(true)
    expect(existsSync(unallowedMarker)).toBe(false)

    const agyChildSessions = agySessions.filter((s) => !s.mcpTools.includes('lane_start'))
    expect(agyChildSessions).toHaveLength(2)
    for (const s of agyChildSessions) {
      expect(JSON.stringify(s.meta)).toContain('OUTWYL_IMPLEMENTER_RULE')
      for (const name of LEAD_TOOLS) expect(s.mcpTools).not.toContain(name)
    }
    expect(h.readConcurrency(h.agyDir).maxActive).toBe(1)
  }, 45_000)
})
