// Regression tests for immediate worktree cleanup on archive with warm Antigravity and Claude Agent subprocesses.
// Proves that archiving releases ONLY the thread's own warm vendor process and awaits actual OS exit before
// `worktrees.archived` checks checkout usage (independent of extension registration order, with zero sleeps),
// while preserving protections for unrelated processes, uncommitted changes, cancellation, and session resume on unarchive.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { connectSocket, listen, openDaemon } from '@superegotools/daemon'
import { defineApp, PROTOCOL_VERSION, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import worktrees from '@superegotools/worktrees/daemon'
import { claudeAgent } from '@superegotools/claude-agent/daemon'
import { antigravityAgent } from '@superegotools/antigravity-agent/daemon'
import { AGY, type AgyCheck } from '@superegotools/antigravity-agent/shared'

const APP = defineApp({ name: 'superego', id: 'superego' })
const FAKE_CLAUDE = fileURLToPath(new URL('../../../extensions/claude-agent/test/fake-claude.mjs', import.meta.url))
const FAKE_AGY = fileURLToPath(new URL('../../../extensions/antigravity-agent/test/fake-agy.mjs', import.meta.url))

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  while (cleanups.length) {
    try { await cleanups.pop()!() } catch {}
  }
})

function tempDir(prefix: string) {
  // git names worktrees by their real path (macOS's /var is /private/var).
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  return dir
}

function makeRepo() {
  const root = join(tempDir('wt-archive-repo-'), 'main')
  execFileSync('git', ['init', '-q', '-b', 'main', root])
  writeFileSync(join(root, 'README.md'), 'hello\n')
  execFileSync('git', ['-C', root, 'add', '.'])
  execFileSync('git', ['-C', root, '-c', 'user.email=test@test', '-c', 'user.name=Test', 'commit', '-qm', 'init'])
  return root
}

function listWorktrees(repo: string) {
  const out = execFileSync('git', ['-C', repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' })
  return out.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length).trim())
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

function isPidAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function startDaemon(repo: string, { claudeScenario = {}, claudeWrapperScript }: { claudeScenario?: object; claudeWrapperScript?: (claudeDir: string) => string } = {}) {
  const root = tempDir('wt-archive-daemon-')
  const dataDir = join(root, 'data')
  mkdirSync(dataDir, { recursive: true })

  const claudeDir = join(root, 'fake-claude')
  mkdirSync(claudeDir, { recursive: true })
  const scenarioPath = join(claudeDir, 'scenario.json')
  const reportPath = join(claudeDir, 'report.json')
  const sessionsPath = join(claudeDir, 'sessions.json')
  const logPath = join(claudeDir, 'spawns.json')
  writeFileSync(scenarioPath, JSON.stringify(claudeScenario))
  writeFileSync(sessionsPath, JSON.stringify({}))
  const claudeBin = join(claudeDir, 'claude')
  writeFileSync(claudeBin, claudeWrapperScript ? claudeWrapperScript(claudeDir) : `#!/bin/bash\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`)
  chmodSync(claudeBin, 0o755)

  const agyDir = join(root, 'fake-agy')
  mkdirSync(agyDir, { recursive: true })
  writeFileSync(join(agyDir, 'signed-in'), '')
  const agyBin = join(agyDir, 'agy')
  writeFileSync(agyBin, `#!/bin/bash\nexport FAKE_AGY_DIR="${agyDir}"\nexec "${process.execPath}" "${FAKE_AGY}" "$@"\n`)
  chmodSync(agyBin, 0o755)

  // Deliberately register `worktrees` BEFORE `claudeAgent` and `antigravityAgent` with long idleMs (60s)
  // so warm agent processes would stay alive and fail checkout removal unless released in `archiving`.
  const daemon = await openDaemon({
    app: APP,
    dataDir,
    defaultCwd: repo,
    agentsDir: join(dataDir, 'agents'),
    localServers: [],
    extensions: [
      worktrees,
      claudeAgent({
        executable: async () => claudeBin,
        env: () => ({
          PATH: process.env.PATH ?? '',
          FAKE_CLAUDE_SCENARIO: scenarioPath,
          FAKE_CLAUDE_REPORT: reportPath,
          FAKE_CLAUDE_SESSIONS: sessionsPath,
          FAKE_CLAUDE_LOG: logPath,
        }),
        idleMs: 60_000,
      }),
      antigravityAgent({
        executable: async () => agyBin,
        idleMs: 60_000,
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

  await (peer as RpcPeer).call('hello', { client: 'superego-app', version: PROTOCOL_VERSION })
  await until(async () => {
    const { sub, value } = await (peer as RpcPeer).call('value.watch', { key: AGY }) as { sub: string; value: AgyCheck | null }
    await (peer as RpcPeer).call('unwatch', { sub })
    return value
  }, (v) => v !== null, 'agy check')

  const call = <T = any>(method: string, params: Record<string, unknown> = {}) =>
    (peer as RpcPeer).call(method, params) as Promise<T>
  const threadOf = async (id: string) =>
    (await call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === id)
  const agyLog = () =>
    existsSync(join(agyDir, 'log'))
      ? readFileSync(join(agyDir, 'log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : []
  const claudeSpawns = (): { argv: string[]; resumeId: string | null }[] =>
    existsSync(logPath) ? JSON.parse(readFileSync(logPath, 'utf8')) : []

  return { call, threadOf, agyDir, claudeDir, agyLog, claudeSpawns }
}

function spawnExternalHolder(cwd: string): ChildProcess {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { cwd, stdio: 'ignore' })
  cleanups.push(() => {
    try { child.kill('SIGKILL') } catch {}
  })
  return child
}

describe('worktree cleanup on immediate archive with warm subscription agents', () => {
  it.each([
    { label: 'Antigravity', model: 'antigravity-agent/gemini-4-neon', prompt: 'Hello agy', followup: 'Resume agy' },
    { label: 'Claude Agent', model: 'claude-agent/sonnet', prompt: 'Hello claude', followup: 'Resume claude' },
  ])('$label: releases warm process on clean immediate archive, removes worktree, and preserves session on unarchive', async ({ label, model, prompt, followup }) => {
    const repo = makeRepo()
    const h = await startDaemon(repo)

    const thread = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      model,
      title: `${label} clean archive`,
      prompt,
      options: { worktrees: true },
    })
    const treePath = (thread.facts?.worktrees as { path?: string } | undefined)?.path
    expect(treePath).toBeTruthy()
    expect(existsSync(treePath!)).toBe(true)

    await until(() => h.threadOf(thread.id), (t) => t?.status.state === 'done', `${label} first turn done`)

    // Archive immediately while the warm vendor subprocess (60s idleMs) is still running.
    const { notes } = await h.call<{ notes: Record<string, string> }>('thread.archive', { thread: thread.id })
    expect(notes.worktrees).toContain('Removed the worktree')
    expect(existsSync(treePath!)).toBe(false)
    expect(listWorktrees(repo)).toEqual([repo])

    // Unarchive restores the worktree and resumes the preserved vendor session.
    await h.call('thread.unarchive', { thread: thread.id })
    expect(existsSync(treePath!)).toBe(true)

    await h.call('thread.send', { thread: thread.id, text: followup })
    await until(() => h.threadOf(thread.id), (t) => t?.status.state === 'done', `${label} resumed turn done`)

    if (label === 'Antigravity') {
      const prompts = h.agyLog().filter((e) => e.method === 'session/prompt').map((e) => e.params?.sessionId)
      const resumed = h.agyLog().find((e) => e.method === 'session/load' || e.method === 'session/resume')?.params?.sessionId
      expect(prompts.length).toBeGreaterThanOrEqual(2)
      expect(resumed).toBeTruthy()
      expect(resumed).toBe(prompts[0])
      expect(prompts[1]).toBe(prompts[0])
    } else {
      const spawns = h.claudeSpawns()
      expect(spawns.length).toBeGreaterThanOrEqual(2)
      expect(spawns.at(-1)?.resumeId).toBeTruthy()
    }
  }, 30_000)

  it.each([
    { label: 'Antigravity', model: 'antigravity-agent/gemini-4-neon' },
    { label: 'Claude Agent', model: 'claude-agent/sonnet' },
  ])('$label: preserves protections for unrelated processes and uncommitted changes without forced deletion', async ({ label, model }) => {
    const repo = makeRepo()
    const h = await startDaemon(repo)

    // Case 1: Unrelated process holding cwd in the worktree -> worktree kept, external process untouched.
    const t1 = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      model,
      title: `${label} external holder`,
      prompt: 'Quick turn',
      options: { worktrees: true },
    })
    const tree1 = (t1.facts?.worktrees as { path?: string }).path!
    await until(() => h.threadOf(t1.id), (t) => t?.status.state === 'done', `${label} holder turn done`)

    const holder = spawnExternalHolder(tree1)
    expect(holder.pid).toBeTruthy()
    const res1 = await h.call<{ notes: Record<string, string> }>('thread.archive', { thread: t1.id })
    expect(res1.notes.worktrees).toContain('Kept the worktree')
    expect(existsSync(tree1)).toBe(true)
    expect(isPidAlive(holder.pid!)).toBe(true)
    holder.kill('SIGKILL')

    // Case 2: Uncommitted changes in the worktree -> worktree kept (no forced deletion).
    const t2 = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      model,
      title: `${label} dirty worktree`,
      prompt: 'Quick turn',
      options: { worktrees: true },
    })
    const tree2 = (t2.facts?.worktrees as { path?: string }).path!
    await until(() => h.threadOf(t2.id), (t) => t?.status.state === 'done', `${label} dirty turn done`)

    writeFileSync(join(tree2, 'uncommitted.txt'), 'keep me\n')
    const res2 = await h.call<{ notes: Record<string, string> }>('thread.archive', { thread: t2.id })
    expect(res2.notes.worktrees).toContain('uncommitted changes')
    expect(existsSync(tree2)).toBe(true)
    expect(readFileSync(join(tree2, 'uncommitted.txt'), 'utf8')).toBe('keep me\n')
  }, 30_000)

  it('Antigravity: removes worktree cleanly when archiving immediately after cancelling a turn', async () => {
    const repo = makeRepo()
    const h = await startDaemon(repo)
    // Make fake-agy hold its prompt open until cancelled.
    writeFileSync(join(h.agyDir, 'hold'), '')

    const thread = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      model: 'antigravity-agent/gemini-4-neon',
      title: 'Agy cancel then archive',
      prompt: 'Hold until stopped',
      options: { worktrees: true },
    })
    const treePath = (thread.facts?.worktrees as { path?: string }).path!
    await until(() => h.threadOf(thread.id), (t) => t?.status.state === 'working', 'agy working')

    await h.call('thread.stop', { thread: thread.id })
    await until(() => h.threadOf(thread.id), (t) => t?.status.state !== 'working', 'agy stopped')

    const { notes } = await h.call<{ notes: Record<string, string> }>('thread.archive', { thread: thread.id })
    expect(notes.worktrees).toContain('Removed the worktree')
    expect(existsSync(treePath)).toBe(false)
    expect(listWorktrees(repo)).toEqual([repo])
  }, 30_000)

  it('Claude Agent: removes worktree cleanly when archiving immediately after cancelling a turn', async () => {
    const repo = makeRepo()
    const h = await startDaemon(repo, { claudeScenario: { turns: [{ holdMs: 30_000 }] } })

    const thread = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      model: 'claude-agent/sonnet',
      title: 'Claude cancel then archive',
      prompt: 'Hold until stopped',
      options: { worktrees: true },
    })
    const treePath = (thread.facts?.worktrees as { path?: string }).path!
    await until(() => h.threadOf(thread.id), (t) => t?.status.state === 'working', 'claude working')

    await h.call('thread.stop', { thread: thread.id })
    await until(() => h.threadOf(thread.id), (t) => t?.status.state !== 'working', 'claude stopped')

    const { notes } = await h.call<{ notes: Record<string, string> }>('thread.archive', { thread: thread.id })
    expect(notes.worktrees).toContain('Removed the worktree')
    expect(existsSync(treePath)).toBe(false)
    expect(listWorktrees(repo)).toEqual([repo])
  }, 30_000)

  it('Claude Agent: waits for actual OS child exit after AbortError/SIGTERM delay before worktree removal', async () => {
    const repo = makeRepo()
    // Wrap fake-claude so it ignores stdin EOF (forcing SDK close() to escalate to SIGTERM + AbortSignal),
    // traps SIGTERM and stays alive for 250ms before exiting.
    const delayedScript = (claudeDir: string) => {
      const jsPath = join(claudeDir, 'delayed-claude.mjs')
      const pidFile = join(claudeDir, 'child.pid')
      writeFileSync(jsPath, `
import { writeFileSync } from 'node:fs'
if (!process.argv.includes('--version') && !process.argv.includes('-v') && process.argv[2] !== 'auth') {
  writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
  const keepAlive = setInterval(() => {}, 60_000)
  process.on('SIGTERM', () => {
    setTimeout(() => { clearInterval(keepAlive); process.exit(0) }, 250)
  })
}
await import(${JSON.stringify(pathToFileURL(FAKE_CLAUDE).href)})
`)
      return `#!/bin/bash\nexec "${process.execPath}" "${jsPath}" "$@"\n`
    }

    const h = await startDaemon(repo, { claudeWrapperScript: delayedScript })
    const thread = await h.call<ThreadInfo>('thread.start', {
      cwd: repo,
      model: 'claude-agent/sonnet',
      title: 'Claude delayed SIGTERM',
      prompt: 'Quick turn',
      options: { worktrees: true },
    })
    const treePath = (thread.facts?.worktrees as { path?: string }).path!
    await until(() => h.threadOf(thread.id), (t) => t?.status.state === 'done', 'delayed claude turn done')

    const childPid = Number(readFileSync(join(h.claudeDir, 'child.pid'), 'utf8').trim())
    expect(isPidAlive(childPid)).toBe(true)

    const { notes } = await h.call<{ notes: Record<string, string> }>('thread.archive', { thread: thread.id })
    expect(isPidAlive(childPid)).toBe(false)
    expect(notes.worktrees).toContain('Removed the worktree')
    expect(existsSync(treePath)).toBe(false)
    expect(listWorktrees(repo)).toEqual([repo])
  }, 30_000)
})
