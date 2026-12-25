// Lead's board paused banner: renders the structured usage-limit pause state, verified reset time,
// and explicit Resume / Open lane recovery actions, and clears on Resume.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { connectSocket, listen, openDaemon } from '@superegotools/daemon'
import { defineApp, PROTOCOL_VERSION, RELEASED, type Feature, type MachineEntry, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import agentUi from '@superegotools/agent-ui/daemon'
import decisions from '@superegotools/decisions/daemon'
import agentUiWindow from '@superegotools/agent-ui/ui'
import { threadReports } from '@superegotools/thread-reports/daemon'
import threadTools from '@superegotools/thread-tools/daemon'
import worktrees from '@superegotools/worktrees/daemon'
import { claudeAgent } from '@superegotools/claude-agent/daemon'
import { mountUi, type TestMachine } from 'superego/testing'
import { leadBoard } from '../board.tsx'
import { BOARD, PANE, type Board } from '../shared.ts'
import { profile as leadProfile } from './harness.ts'

const APP = defineApp({ name: 'superego', id: 'superego' })
const FAKE_CLAUDE = fileURLToPath(new URL('./fake-lead-claude.mjs', import.meta.url))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (cleanups.length) {
    try { await cleanups.pop()!() } catch {}
  }
})

it('shows the structured usage-limit pause banner on the board and clears it when the user clicks Resume', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lead-board-paused-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  const dataDir = join(root, 'data')
  const repo = join(root, 'repo')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(repo, { recursive: true })

  const appProfiles = join(root, 'app-profiles')
  const leadDir = join(appProfiles, 'lead')
  mkdirSync(leadDir, { recursive: true })
  for (const [name, content] of Object.entries(leadProfile({ tickMs: 50 }))) writeFileSync(join(leadDir, name), content)

  const claudeDir = join(root, 'fake-claude')
  mkdirSync(claudeDir, { recursive: true })
  const claudeBin = join(claudeDir, 'claude')
  writeFileSync(claudeBin, `#!/bin/bash\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`)
  chmodSync(claudeBin, 0o755)

  const daemon = await openDaemon({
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

  const hello = await peer.call('hello', { client: 'superego-app', version: PROTOCOL_VERSION }) as {
    machine?: { id: string; hostname: string }; features: Feature[]; extensions: MachineEntry['extensions']
  }
  await peer.call('action.run', { id: 'settings.set', params: { key: 'claude-agent.parallel', value: 1 } })

  const lead = await peer.call('thread.start', {
    cwd: repo,
    profile: 'lead',
    model: 'claude-agent/sonnet',
    title: 'Quota UI Lead',
    prompt: 'Test quota pause',
  }) as ThreadInfo

  const deadline = Date.now() + 15_000
  let pausedBoard: Board | undefined
  while (Date.now() < deadline) {
    const { sub, value } = await (peer as RpcPeer).call('value.watch', { key: BOARD, scope: lead.id }) as { sub: string; value: Board }
    await (peer as RpcPeer).call('unwatch', { sub })
    if (value?.paused) { pausedBoard = value; break }
    await new Promise((r) => setTimeout(r, 40))
  }
  expect(pausedBoard?.paused?.kind).toBe('quota')

  const entry: MachineEntry = {
    id: 'local',
    label: 'local',
    state: 'connected',
    machine: hello.machine ?? { id: 'local-daemon', hostname: 'local' },
    features: hello.features,
    extensions: hello.extensions,
  }
  const listeners = new Set<(method: string, params: unknown) => void>()
  const offs = RELEASED.notifications.map((event) => peer.on(event, (params: unknown) => {
    for (const l of listeners) l(event, params)
  }))
  cleanups.push(() => { for (const off of offs) off() })

  const machine: TestMachine = {
    id: 'local',
    entry,
    call: (method, params) => peer.call(method, params),
    listen(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }

  const w = await mountUi({
    machines: [machine],
    extensions: [agentUiWindow],
    profile: { ref: lead.profile!, extensions: [leadBoard()] },
    select: { thread: lead.id },
  })
  cleanups.push(() => w.unmount())
  await w.waitForThread(lead.id)

  const pane = await w.render({ pane: { kind: PANE }, thread: lead.id })
  await w.until(() => Boolean(pane.container.querySelector('.lead-board__paused')), 'paused banner rendered', 10_000)

  const banner = pane.container.querySelector<HTMLElement>('.lead-board__paused')!
  expect(banner.textContent).toContain('Paused · Claude Agent usage limit')
  expect(banner.textContent).toContain('5-hour limit reached')
  expect(banner.textContent).toContain('Hit in Quota lane 1.')
  expect(banner.textContent).toContain('1 queued, paused until you resume.')
  expect(banner.textContent).toContain("Failed turns won't retry automatically.")

  // A failed lane that also has an open decision appears once in the needs bar (no duplicate key or count).
  const needsButtons = [...pane.container.querySelectorAll<HTMLButtonElement>('.lead-board__needs button')]
  expect(needsButtons.map((b) => b.textContent)).toEqual(['Quota lane 1 asks'])

  const buttons = [...banner.querySelectorAll<HTMLButtonElement>('button')]
  expect(buttons.map((b) => b.textContent)).toEqual(['Resume', 'Open lane'])

  // Clicking Resume dispatches lead.resume and clears the paused banner.
  buttons[0]!.click()
  await w.until(() => !pane.container.querySelector('.lead-board__paused'), 'paused banner cleared after Resume', 10_000)
}, 30_000)
