// Isolated end-to-end tests of Claude Agent's missing resume session recovery using fake-claude.mjs.
// Covers explicit Retry / Start fresh, Stop preserving SessionDoc, no automatic context loss or resending work,
// no billing fallback, auth failures not triggering recovery, and surfacing non-abort ask errors.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { defineDaemonExtension } from '@superegotools/daemon'
import { testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import { claudeEnv } from '../src/claude.ts'
import { claudeAgent } from '../src/daemon.ts'
import { ClaudeProcesses } from '../src/session.ts'
import { ANSWER, SESSION_RECOVERY_KIND, SIGN_IN, SIGNED_OUT, WAITING, type Approval } from '../src/shared.ts'
import { turnTask } from '../src/turn.ts'

const FAKE_CLAUDE = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url))
const PROFILE = { 'profile.ts': 'export default { agent: "claude-agent" }\n' }

type SpawnLog = { argv: string[]; resumeId: string | null; hasAnthropicKey: boolean }

const dirs: string[] = []
const daemons: TestDaemon[] = []

afterEach(async () => {
  while (daemons.length) await daemons.pop()!.close()
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

async function setup(scenario: object = {}, { idleMs = 50 }: { idleMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'claude-recovery-'))
  dirs.push(dir)
  const scenarioPath = join(dir, 'scenario.json')
  const reportPath = join(dir, 'report.json')
  const sessionsPath = join(dir, 'sessions.json')
  const logPath = join(dir, 'spawns.json')
  writeFileSync(scenarioPath, JSON.stringify(scenario))
  writeFileSync(sessionsPath, JSON.stringify({}))

  const wrapper = join(dir, 'fake-claude')
  writeFileSync(wrapper, `#!/bin/bash\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`)
  chmodSync(wrapper, 0o755)

  const daemon = await testDaemon({
    extensions: [
      claudeAgent({
        executable: async () => wrapper,
        env: () => ({
          ...claudeEnv({
            PATH: process.env.PATH ?? '',
            ANTHROPIC_API_KEY: 'sk-ant-must-not-leak',
            CLAUDE_CODE_OAUTH_TOKEN: 'oauth-must-not-leak',
          }),
          FAKE_CLAUDE_SCENARIO: scenarioPath,
          FAKE_CLAUDE_REPORT: reportPath,
          FAKE_CLAUDE_SESSIONS: sessionsPath,
          FAKE_CLAUDE_LOG: logPath,
        }),
        idleMs,
      }),
    ],
    profile: PROFILE,
  } as Parameters<typeof testDaemon>[0])
  daemons.push(daemon)

  const setScenario = (next: object) => writeFileSync(scenarioPath, JSON.stringify(next))
  const spawns = () => JSON.parse(readFileSync(logPath, 'utf8')) as SpawnLog[]
  const readSessions = () => JSON.parse(readFileSync(sessionsPath, 'utf8')) as Record<string, { turns: number }>
  const writeSessions = (data: Record<string, { turns: number }>) => writeFileSync(sessionsPath, JSON.stringify(data))

  return { daemon, dir, wrapper, scenarioPath, reportPath, sessionsPath, logPath, setScenario, spawns, readSessions, writeSessions }
}

describe('Claude Agent missing resume session recovery (fake Claude)', () => {
  it('asks Retry or Start fresh when a resumed session is missing (stderr exit and error result), without silent context loss or billing fallback', async () => {
    const { daemon, spawns, readSessions, writeSessions, setScenario } = await setup({ connectMcp: false })
    const thread = await daemon.thread()

    // Turn 1 creates a session.
    const t1 = await daemon.send(thread, 'First message')
    const [session1] = Object.keys(readSessions())
    expect(session1).toBeTruthy()
    expect(t1.status).toMatchObject({ state: 'done', msg: `Turn 1 of ${session1}` })
    expect(spawns()).toHaveLength(1)
    expect(spawns()[0]!.resumeId).toBeNull()

    // Wait for process to idle out, then delete the session so `--resume` fails via stderr exit 1.
    const saved = readSessions()
    writeSessions({})
    await new Promise((r) => setTimeout(r, 200))

    const waiting = await daemon.watch<Approval[]>(WAITING, { scope: thread.id })
    await daemon.call('thread.send', { thread: thread.id, text: 'Second message' })
    const [retryPrompt] = await waiting.until((list) => list.length > 0, 'recovery prompt on missing session')
    expect(retryPrompt).toMatchObject({
      kind: SESSION_RECOVERY_KIND,
      tool: 'session/resume',
      title: "Couldn't resume Claude session",
    })
    expect(retryPrompt!.preview).toContain(`No conversation found with session ID: ${session1}`)
    // Did NOT automatically start a fresh session.
    expect(readSessions()).toEqual({})

    // Restoring the session and picking Retry resumes the exact same session cleanly.
    writeSessions(saved)
    await daemon.dispatch(ANSWER, { id: retryPrompt!.id, choice: 'allow' })
    await waiting.until((list) => list.length === 0, 'recovery prompt cleared')
    const t2 = await daemon.idle(thread)
    expect(t2.status).toMatchObject({ state: 'done', msg: `Turn 2 of ${session1}` })

    // Now test missing session reported via error `result` message, and user picks Start fresh.
    setScenario({ connectMcp: false, failResumeMode: 'result' })
    writeSessions({})
    await new Promise((r) => setTimeout(r, 200))

    await daemon.call('thread.send', { thread: thread.id, text: 'Third message' })
    const [freshPrompt] = await waiting.until((list) => list.length > 0, 'recovery prompt on error result')
    expect(freshPrompt).toMatchObject({ kind: SESSION_RECOVERY_KIND, title: "Couldn't resume Claude session" })

    await daemon.dispatch(ANSWER, { id: freshPrompt!.id, choice: 'deny' })
    await waiting.until((list) => list.length === 0, 'start fresh cleared')
    const t3 = await daemon.idle(thread)
    const [session2] = Object.keys(readSessions())
    expect(session2).toBeTruthy()
    expect(session2).not.toBe(session1)
    expect(t3.status).toMatchObject({ state: 'done', msg: `Turn 1 of ${session2}` })

    // Transcript preserves earlier history from session 1 alongside the new session's answer.
    const transcript = await daemon.transcript(thread)
    expect(transcript).toContain(`Turn 2 of ${session1}`)
    expect(transcript).toContain(`Turn 1 of ${session2}`)

    // Next turn resumes the new session (SessionDoc was updated to session2).
    await new Promise((r) => setTimeout(r, 200))
    const t4 = await daemon.send(thread, 'Fourth message')
    expect(t4.status).toMatchObject({ state: 'done', msg: `Turn 2 of ${session2}` })

    // No billing fallback credentials ever leaked into any spawn.
    expect(spawns().every((s) => !s.hasAnthropicKey)).toBe(true)
  })

  it('stopping during session recovery withdraws the card and keeps SessionDoc intact', async () => {
    const { daemon, readSessions, writeSessions } = await setup({ connectMcp: false })
    const thread = await daemon.thread()

    await daemon.send(thread, 'First')
    const saved = readSessions()
    const [session1] = Object.keys(saved)
    writeSessions({})
    await new Promise((r) => setTimeout(r, 200))

    const waiting = await daemon.watch<Approval[]>(WAITING, { scope: thread.id })
    await daemon.call('thread.send', { thread: thread.id, text: 'Second' })
    await waiting.until((list) => list.length > 0, 'recovery prompt')

    await daemon.call('thread.stop', { thread: thread.id })
    await waiting.until((list) => list.length === 0, 'recovery withdrawn on stop')
    await daemon.idle(thread)
    // No new session created.
    expect(readSessions()).toEqual({})

    // Restoring session1 lets the next send resume Turn 2 of session1.
    writeSessions(saved)
    const resumed = await daemon.send(thread, 'Third')
    expect(resumed.status).toMatchObject({ state: 'done', msg: `Turn 2 of ${session1}` })
  })

  it('does not trigger recovery on auth failure or after work has already started', async () => {
    const { daemon, setScenario, readSessions } = await setup({ connectMcp: false })
    const thread = await daemon.thread()

    await daemon.send(thread, 'First')
    const [session1] = Object.keys(readSessions())
    await new Promise((r) => setTimeout(r, 200))

    // 1. Auth failure during resume enters signed-out auth wait, not session recovery.
    setScenario({ connectMcp: false, signedOut: true })
    const waiting = await daemon.watch<Approval[]>(WAITING, { scope: thread.id })
    await daemon.call('thread.send', { thread: thread.id, text: 'Auth check' })
    await daemon.until(async () => (await daemon.info(thread)).status.state === 'blocked', 'auth wait status', 10_000)
    expect((await daemon.info(thread)).status).toEqual({ state: 'blocked', kind: 'auth', msg: SIGN_IN })
    expect((await daemon.watch<boolean>(SIGNED_OUT, { scope: thread.id })).value).toBe(true)
    expect(waiting.value).toEqual([])

    // 2. Missing-session-like error AFTER partial assistant work already happened fails without recovery or resending.
    setScenario({ connectMcp: false, failAfterWork: `No conversation found with session ID: ${session1}` })
    const failed = await daemon.send(thread, 'Partial work')
    expect(failed.status).toMatchObject({ state: 'error', msg: expect.stringContaining('No conversation found with session ID') })
    expect(waiting.value).toEqual([])
    expect(await daemon.transcript(thread)).toContain('Partial work already done.')
  })

  it('surfaces non-abort errors from host.ask during session recovery instead of swallowing them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-rec-ask-err-'))
    dirs.push(dir)
    const scenarioPath = join(dir, 'scenario.json')
    const sessionsPath = join(dir, 'sessions.json')
    writeFileSync(scenarioPath, JSON.stringify({ connectMcp: false }))
    writeFileSync(sessionsPath, JSON.stringify({}))
    const wrapper = join(dir, 'fake-claude')
    writeFileSync(wrapper, `#!/bin/bash\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`)
    chmodSync(wrapper, 0o755)

    const pool = new ClaudeProcesses()
    const harness = defineDaemonExtension({
      name: 'claude-ask-err-harness',
      version: '0.1.0',
      api: '^5.82',
      setup(superego) {
        superego.agentKind({
          name: 'claude-ask-err-harness',
          runner: turnTask('claude-ask-err-harness.turn', {
            executable: async () => wrapper,
            env: () => ({ PATH: process.env.PATH ?? '', FAKE_CLAUDE_SCENARIO: scenarioPath, FAKE_CLAUDE_SESSIONS: sessionsPath }),
            sources: async () => ['user'],
            threadOf: (id) => superego.threads.of(id),
            options: () => ({ permissionMode: 'auto' }),
            rules: () => [],
            revocations: () => 0,
            remember: async () => {},
            ask: async () => { throw new Error('recovery dialog broken') },
            subagent() {},
            place: async () => () => {},
            processes: pool,
            idleMs: 50,
            ran() {},
            limit() {},
            signedOut() {},
            ended() {},
          }),
        })
        return () => pool.closeAll()
      },
    })
    const daemon = await testDaemon({
      extensions: [harness],
      profile: { 'profile.ts': "export default { agent: 'claude-ask-err-harness' }\n" },
    } as Parameters<typeof testDaemon>[0])
    daemons.push(daemon)

    const thread = await daemon.thread()
    expect((await daemon.send(thread, 'First')).status.state).toBe('done')
    writeFileSync(sessionsPath, JSON.stringify({}))
    await new Promise((r) => setTimeout(r, 200))

    const failed = await daemon.send(thread, 'Second')
    expect(failed.status).toMatchObject({ state: 'error', msg: expect.stringContaining('recovery dialog broken') })
    expect(failed.status.msg).not.toContain('No conversation found')
  })
})
