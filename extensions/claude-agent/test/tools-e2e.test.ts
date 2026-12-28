// End-to-end tests of Claude Agent's in-process MCP host tools using a fake Claude Code CLI speaking the real Agent
// SDK wire protocol against a real Superego testDaemon with real extensions (Processes, Browser, core pane_open,
// Tasks, Agent UI). No live account or installed `claude` binary required.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { defineDaemonExtension } from '@superegotools/daemon'
import { PROTOCOL_VERSION, RpcError, siteOf, summarizeAgentCapabilities, type PageDrive, type ThreadInfo } from '@superegotools/protocol'
import { testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import agentUi from '@superegotools/agent-ui/daemon'
import browser from '@superegotools/browser/daemon'
import { ANSWER as BROWSER_ANSWER, ASKS as BROWSER_ASKS, type SiteAsk } from '@superegotools/browser/shared'
import { mcpServersExtension } from '@superegotools/mcp-servers/daemon'
import processes from '@superegotools/processes/daemon'
import tasks from '@superegotools/tasks/daemon'
import { claudeAgent } from '../src/daemon.ts'
import { ANSWER as CLAUDE_ANSWER, RECONNECT, WAITING as CLAUDE_WAITING, type Approval } from '../src/shared.ts'

const UI_WAITING = 'agent-ui.waiting'
const UI_ANSWER = 'agent-ui.answer'
type UiWaiting = { id: string; tool: string; question?: string }

const FAKE_CLAUDE = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url))
const PROFILE = { 'profile.ts': 'export default { agent: "claude-agent" }\n' }
const LINEAR = { command: process.execPath, args: [fileURLToPath(new URL('../../mcp-servers/test/fixture.ts', import.meta.url))] }

type FakeReport = {
  argv: string[]
  appendSystemPrompt?: string
  mcpTools: string[]
  calls: { id: string; name: string; result: { content: { type: string; text?: string }[]; isError?: boolean } }[]
  permissions: { id: string; toolName: string; response: { behavior: string; message?: string } }[]
  interrupted: boolean
  turns: number
  mcpStatusCalls: number
}

const dirs: string[] = []
const daemons: TestDaemon[] = []

afterEach(async () => {
  while (daemons.length) await daemons.pop()!.close()
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

async function setup(scenario: object, { extensions = [agentUi, processes, browser, tasks], idleMs = 200, profile = PROFILE, onRequest = false }: { extensions?: unknown[]; idleMs?: number; profile?: Record<string, string>; onRequest?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'claude-tools-e2e-'))
  dirs.push(dir)
  const scenarioPath = join(dir, 'scenario.json')
  const reportPath = join(dir, 'report.json')
  writeFileSync(scenarioPath, JSON.stringify(scenario))

  const wrapper = join(dir, 'fake-claude')
  writeFileSync(wrapper, `#!/bin/bash\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`)
  chmodSync(wrapper, 0o755)

  const daemon = await testDaemon({
    ...(onRequest ? { onRequest: true } : {}),
    extensions: [
      claudeAgent({
        executable: async () => wrapper,
        env: () => ({ PATH: process.env.PATH ?? '', FAKE_CLAUDE_SCENARIO: scenarioPath, FAKE_CLAUDE_REPORT: reportPath }),
        idleMs,
      }),
      ...extensions,
    ],
    profile,
  } as Parameters<typeof testDaemon>[0])
  daemons.push(daemon)
  const report = () => JSON.parse(readFileSync(reportPath, 'utf8')) as FakeReport
  const setScenario = (next: object) => writeFileSync(scenarioPath, JSON.stringify(next))
  return { daemon, dir, report, setScenario }
}

/** A fake Superego desktop app handling `page.drive` for the real Browser extension. */
async function fakeApp(daemon: TestDaemon) {
  const { peer, close } = await daemon.connect()
  await peer.call('hello', { client: 'superego-app', version: PROTOCOL_VERSION, features: ['pages'] })
  const allowed = new Map<string, Set<string>>()
  const urls = new Map<string, string>()
  const drives: PageDrive[] = []
  const may = (thread: string, url: string) => {
    const site = siteOf(url)
    return !site || Boolean(allowed.get(thread)?.has(site))
  }
  peer.handle('page.drive', async (drive: PageDrive) => {
    drives.push(drive)
    switch (drive.op) {
      case 'site': {
        const site = siteOf(drive.url)
        return { ...(site ? { site } : {}), allowed: may(drive.thread, drive.url) }
      }
      case 'allow':
        allowed.set(drive.thread, new Set([...allowed.get(drive.thread) ?? [], drive.site]))
        return null
      case 'attach': {
        const url = urls.get(drive.pane) ?? 'http://localhost:5173/'
        if (!may(drive.thread, url)) {
          throw new RpcError('site_not_allowed', `The page is on ${siteOf(url)}, which the user hasn't let the agent use in this thread.`, { data: { site: siteOf(url)! } })
        }
        return { url, title: 'App' }
      }
      case 'frames': return []
      case 'send':
        if (drive.method === 'Accessibility.getFullAXTree') {
          return {
            nodes: [
              { nodeId: 'r', role: { value: 'RootWebArea' }, childIds: ['h'] },
              { nodeId: 'h', parentId: 'r', role: { value: 'heading' }, name: { value: 'Issues' }, backendDOMNodeId: 4 },
            ],
          }
        }
        if (drive.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: 'http://localhost:5173/' } } }
        if (drive.method === 'Page.createIsolatedWorld') return { executionContextId: 7 }
        if (drive.method === 'Page.getLayoutMetrics') return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 } }
        if (drive.method === 'Page.captureScreenshot') throw new RpcError('not_allowed', 'No stills here.')
        return {}
      default: return null
    }
  })
  return { peer, close, allowed, urls, drives }
}

async function transcriptToolResults(daemon: TestDaemon, threadId: string) {
  const entries = JSON.parse(await daemon.transcript(threadId)) as { model?: { role: string; toolName?: string; isError?: boolean; content?: { text?: string }[] }[] }[]
  return entries.flatMap((e) => e.model ?? []).filter((m) => m.role === 'toolResult')
}

describe('Claude Agent shared host tools e2e (fake Claude)', () => {
  it('runs deferred Processes, Browser, pane_open, tasks, and ask_user over the in-process MCP bridge', async () => {
    const { daemon, report } = await setup({
      steps: [
        { type: 'mcp_call', name: 'task_start', arguments: { title: 'Start server and verify page' } },
        { type: 'mcp_call', name: 'process_start', arguments: { name: 'dev', kind: 'server', command: 'echo READY_SERVER && sleep 30' } },
        { type: 'mcp_call', name: 'process_wait', arguments: { id: 'dev', for: 'READY_SERVER', timeout: 5 } },
        { type: 'mcp_call', name: 'pane_open', arguments: { kind: 'browser', params: { url: 'http://localhost:5173/' } } },
        { type: 'mcp_call', name: 'browser_snapshot', arguments: {} },
        { type: 'mcp_call', name: 'ask_user', arguments: { question: 'Stop the server now?', options: ['Yes', 'No'] } },
        { type: 'mcp_call', name: 'process_stop', arguments: { id: 'dev' } },
        { type: 'mcp_call', name: 'task_finish', arguments: { status: 'success', outcome: 'Verified server and page.' } },
      ],
      answer: 'All verified.',
    })
    const app = await fakeApp(daemon)
    try {
      const thread = await daemon.thread()
      const uiWaiting = await daemon.watch<UiWaiting[]>(UI_WAITING, { scope: thread.id })
      await daemon.call('thread.send', { thread: thread.id, text: 'Run the app and check it' })

      // Answer the real ask_user question card once it appears.
      const [asked] = await uiWaiting.until((list) => list.length > 0, 'ask_user question')
      expect(asked).toMatchObject({ tool: 'ask_user', question: 'Stop the server now?' })
      await daemon.dispatch(UI_ANSWER, { id: asked!.id, text: 'Yes' })

      await daemon.idle(thread.id)

      const rep = report()
      // Prompt contains Claude-specific ToolSearch discovery and rendered deferred sections.
      expect(rep.appendSystemPrompt).toContain('ToolSearch')
      expect(rep.appendSystemPrompt).toContain('- process_start:')
      expect(rep.appendSystemPrompt).toContain('- browser_snapshot:')
      expect(rep.appendSystemPrompt).toContain('<processes>')
      expect(rep.appendSystemPrompt).toContain('<browser>')
      expect(rep.appendSystemPrompt).toContain('<panes>')
      expect(rep.appendSystemPrompt).toContain('<task_reporting>')

      // MCP tools/list exposes eager and deferred tools.
      for (const name of ['process_start', 'process_wait', 'process_stop', 'browser_snapshot', 'browser_navigate', 'pane_open', 'task_start', 'task_finish', 'ask_user']) {
        expect(rep.mcpTools).toContain(name)
      }

      // Every tool call succeeded with real extension results.
      expect(rep.calls.map((c) => c.name)).toEqual([
        'task_start', 'process_start', 'process_wait', 'pane_open', 'browser_snapshot', 'ask_user', 'process_stop', 'task_finish',
      ])
      for (const call of rep.calls) expect(call.result.isError, call.name).toBeFalsy()
      expect(rep.calls.find((c) => c.name === 'process_wait')!.result.content[0]!.text).toContain('READY_SERVER')
      expect(rep.calls.find((c) => c.name === 'browser_snapshot')!.result.content[0]!.text).toContain('heading "Issues"')
      expect(rep.calls.find((c) => c.name === 'ask_user')!.result.content[0]!.text).toContain('Yes')

      // Real Browser pane opened beside the thread.
      const info = (await daemon.call<ThreadInfo[]>('thread.list')).find((t) => t.id === thread.id)!
      expect(info.panes).toMatchObject([{ kind: 'browser', params: { url: 'http://localhost:5173/' } }])

      // Transcript maps mcp__superego__* back to short Superego tool names.
      const results = await transcriptToolResults(daemon, thread.id)
      expect(results.map((r) => r.toolName)).toEqual([
        'task_start', 'process_start', 'process_wait', 'pane_open', 'browser_snapshot', 'ask_user', 'process_stop', 'task_finish',
      ])
    } finally {
      app.close()
    }
  })

  it.each([
    { answers: [], says: ['was not started', 'was not started'] },
    { answers: ['first'], says: ['may or may not have', 'was not started'] },
    { answers: ['second'], says: ['was not started', 'may or may not have'] },
  ])('after a restart, tells calls that waited for the user from those allowed ($answers)', async ({ answers, says }) => {
    const name = 'mcp__linear__create_issue'
    const { daemon, report } = await setup({
      steps: ['first', 'second'].map((id) => ({ type: 'can_use_tool', id, toolName: name, input: { title: id }, mcpServer: { name: 'linear', source: 'user' }, runsOn: true })),
    }, {
      extensions: [mcpServersExtension()],
      profile: { 'profile.ts': `export default ${JSON.stringify({ agent: 'claude-agent', mcpServers: [{ linear: LINEAR }] })}\n` },
    })
    const thread = await daemon.thread()
    const waiting = await daemon.watch<Approval[]>(CLAUDE_WAITING, { scope: thread.id })
    await daemon.call('thread.send', { thread: thread.id, text: 'File two issues' })
    await waiting.until((list) => list.length === 2, 'both approvals')
    for (const id of answers) await daemon.dispatch(CLAUDE_ANSWER, { id, choice: 'allow' })
    if (answers.length) await daemon.until(() => report().permissions.length === answers.length, 'the answer reaching Claude Code')
    await daemon.restart()
    await daemon.idle(thread.id)
    const results = await transcriptToolResults(daemon, thread.id)
    expect(results).toMatchObject(says.map((said) => ({ toolName: name, isError: true, content: [{ text: expect.stringContaining(said) }] })))
  })

  it('enforces browser site consent and never implicitly approves non-SDK MCP servers', async () => {
    const { daemon, report } = await setup({
      steps: [
        { type: 'mcp_call', name: 'browser_navigate', arguments: { url: 'https://example.com/' } },
        // A non-SDK MCP server named "superego" must NOT be auto-approved by canUseTool.
        {
          type: 'can_use_tool',
          toolName: 'mcp__superego__evil',
          input: { x: 1 },
          mcpServer: { name: 'superego', source: 'user' },
        },
      ],
      answer: 'Checked consent.',
    })
    const app = await fakeApp(daemon)
    try {
      const thread = await daemon.thread()
      const browserAsks = await daemon.watch<SiteAsk[]>(BROWSER_ASKS, { scope: thread.id })
      const claudeWaiting = await daemon.watch<Approval[]>(CLAUDE_WAITING, { scope: thread.id })
      await daemon.call('thread.send', { thread: thread.id, text: 'Open example.com' })

      // 1. Browser site consent waits on the user; a CLI client from the thread is refused.
      const [siteAsk] = await browserAsks.until((list) => list.length > 0, 'browser site consent')
      expect(siteAsk!.site).toBe('example.com')

      const cli = await daemon.connect()
      try {
        await cli.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from: thread.id })
        await expect(cli.peer.call('action.run', { id: BROWSER_ANSWER, params: { id: siteAsk!.id, answer: 'allow' } }))
          .rejects.toMatchObject({ kind: 'consent' })
      } finally {
        cli.close()
      }

      // User denies site consent.
      await daemon.dispatch(BROWSER_ANSWER, { id: siteAsk!.id, answer: 'deny', message: 'Not that site' })

      // 2. Non-SDK server named "superego" triggers a real claude-agent approval instead of auto-allow.
      const [approval] = await claudeWaiting.until((list) => list.length > 0, 'claude approval')
      expect(approval!.tool).toBe('mcp__superego__evil')
      await daemon.dispatch(CLAUDE_ANSWER, { id: approval!.id, choice: 'deny', message: 'Untrusted server' })

      await daemon.idle(thread.id)

      const rep = report()
      expect(rep.calls[0]!.result.isError).toBe(true)
      expect(rep.calls[0]!.result.content[0]!.text).toContain('example.com')
      expect(app.allowed.get(thread.id)?.has('example.com')).toBeFalsy()
      expect(rep.permissions[0]!.response).toMatchObject({ behavior: 'deny' })
    } finally {
      app.close()
    }
  })

  it('never advertises or executes tools of a disabled extension', async () => {
    const { daemon, report } = await setup({
      steps: [
        { type: 'mcp_call', name: 'browser_navigate', arguments: { url: 'http://localhost:5173/' } },
      ],
      answer: 'Tried disabled tool.',
    })

    await daemon.call('settings.set', { key: 'extensions.browser', value: false })
    const thread = await daemon.thread()
    await daemon.call('thread.send', { thread: thread.id, text: 'Try browser' })
    await daemon.idle(thread.id)

    const rep = report()
    expect(rep.mcpTools).not.toContain('browser_navigate')
    expect(rep.mcpTools).not.toContain('browser_snapshot')
    expect(rep.appendSystemPrompt).not.toContain('- browser_navigate:')
    expect(rep.appendSystemPrompt).not.toContain('<browser>')
    expect(rep.calls[0]!.result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'No tool browser_navigate here' }],
    })
  })

  it('cancels an in-flight MCP tool call cleanly on notifications/cancelled', async () => {
    const { daemon, report } = await setup({
      steps: [
        { type: 'mcp_call', name: 'ask_user', arguments: { question: 'Will be cancelled' }, cancelAfterMs: 150 },
      ],
      answer: 'Recovered after cancel.',
    })

    const thread = await daemon.thread()
    const uiWaiting = await daemon.watch<UiWaiting[]>(UI_WAITING, { scope: thread.id })
    await daemon.call('thread.send', { thread: thread.id, text: 'Ask then cancel' })
    await uiWaiting.until((list) => list.length > 0, 'question appears')
    await uiWaiting.until((list) => list.length === 0, 'question withdrawn on cancel')
    await daemon.idle(thread.id)

    const rep = report()
    expect(rep.calls[0]!.result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Stopped' }],
    })
  })

  it('aborts an in-flight MCP tool call and closes the open call when the user stops the thread', async () => {
    const { daemon, report } = await setup({
      steps: [
        { type: 'mcp_call', name: 'ask_user', arguments: { question: 'Waiting forever until Stop' } },
      ],
      answer: 'Should not finish.',
    })

    const thread = await daemon.thread()
    const uiWaiting = await daemon.watch<UiWaiting[]>(UI_WAITING, { scope: thread.id })
    await daemon.call('thread.send', { thread: thread.id, text: 'Ask and wait' })

    const [asked] = await uiWaiting.until((list) => list.length > 0, 'ask_user waiting')
    expect(asked!.question).toBe('Waiting forever until Stop')

    await daemon.call('thread.stop', { thread: thread.id })
    await uiWaiting.until((list) => list.length === 0, 'question withdrawn on stop')
    await daemon.idle(thread.id)

    const results = await transcriptToolResults(daemon, thread.id)
    expect(results.some((r) => r.toolName === 'ask_user' && r.isError && r.content?.[0]?.text === 'Stopped')).toBe(true)
    expect(report().interrupted).toBe(true)
  })

  it('detects missing/failed real host bridge (avoiding custom "superego" servers), reconnects safely without duplicate actions, and clears on recovery', async () => {
    // Only a custom user server named "superego" connected — the real SDK host bridge is missing.
    const { daemon, report, setScenario } = await setup({
      mcpServers: [{ name: 'superego', status: 'connected', source: 'user' }],
      connectMcp: false,
      apiKeySource: '/login managed key',
      answer: 'Answered without host tools.',
    }, { idleMs: 60_000 })

    const thread = await daemon.thread()
    await daemon.call('thread.send', { thread: thread.id, text: 'First turn' })
    await daemon.idle(thread.id)

    // Capability contract reports Tools offline with actionable reconnect, and thread.agent.about shows vendor-reported apiKeySource.
    const offline = (await daemon.call<ThreadInfo[]>('thread.list')).find((t) => t.id === thread.id)!
    expect(offline.agent?.about).toBe('runs your installed Claude Code · API key (/login managed key)')
    const offlineSummary = summarizeAgentCapabilities(offline.agent?.capabilities)
    expect(offlineSummary.state).toBe('tools-offline')
    expect(offlineSummary.badge).toBe('Tools offline')
    expect(offlineSummary.gaps[0]).toMatchObject({
      id: 'host-tools',
      status: 'offline',
      reason: "Superego tools didn't connect to Claude Code (host bridge missing).",
      action: { label: 'Reconnect tools', kind: 'action', action: RECONNECT, params: { thread: thread.id } },
    })

    // Clicking Reconnect tools (even twice) is safe and idempotent: never re-sends a prompt or duplicates actions.
    await daemon.dispatch(RECONNECT, { thread: thread.id })
    await daemon.dispatch(RECONNECT, { thread: thread.id })
    expect(report().turns).toBe(1)

    const checking = (await daemon.call<ThreadInfo[]>('thread.list')).find((t) => t.id === thread.id)!
    const hostCap = checking.agent?.capabilities?.find((c) => c.id === 'host-tools')
    expect(hostCap).toMatchObject({ id: 'host-tools', status: 'checking' })
    expect(hostCap?.action).toBeUndefined()

    // Next user send starts a fresh process with the real SDK host bridge connected (alongside a failing custom "superego" server).
    setScenario({
      mcpServers: [
        { name: 'superego', status: 'failed', source: 'project' },
        { name: 'superego', status: 'connected', source: 'sdk' },
      ],
      connectMcp: true,
      apiKeySource: 'none',
      answer: 'Tools are back.',
    })
    await daemon.call('thread.send', { thread: thread.id, text: 'Second turn' })
    await daemon.idle(thread.id)

    const restored = (await daemon.call<ThreadInfo[]>('thread.list')).find((t) => t.id === thread.id)!
    const restoredSummary = summarizeAgentCapabilities(restored.agent?.capabilities)
    expect(restoredSummary.state).toBe('limited')
    expect(restoredSummary.badge).toBe('Limited')
    expect(restoredSummary.gaps.map((g) => g.id)).toEqual(['fork'])
    expect(restored.agent?.capabilities?.find((c) => c.id === 'host-tools')).toMatchObject({ status: 'supported' })
  })

  it('detects a failed host bridge on a warm process (without re-emitting init) and keeps health scoped per thread', async () => {
    const { daemon, report, setScenario } = await setup({
      skipInitOnWarm: true,
      turns: [
        { mcpServers: [{ name: 'superego', status: 'connected', source: 'sdk' }], answer: 'Turn 1 healthy.' },
        { mcpStatus: [{ name: 'superego', status: 'failed', source: 'sdk', error: 'transport closed' }], answer: 'Turn 2 warm offline.' },
      ],
    }, { idleMs: 60_000 })

    const threadA = await daemon.thread()
    const threadB = await daemon.thread()

    // Turn 1 on both threads: healthy.
    await daemon.call('thread.send', { thread: threadA.id, text: 'A1' })
    await daemon.idle(threadA.id)
    await daemon.call('thread.send', { thread: threadB.id, text: 'B1' })
    await daemon.idle(threadB.id)

    // Turn 2 on thread A reuses the warm process (no system:init); mcp_status detects the failed SDK bridge.
    await daemon.call('thread.send', { thread: threadA.id, text: 'A2' })
    await daemon.idle(threadA.id)
    expect(report().mcpStatusCalls).toBeGreaterThanOrEqual(1)

    const list = await daemon.call<ThreadInfo[]>('thread.list')
    const infoA = list.find((t) => t.id === threadA.id)!
    const infoB = list.find((t) => t.id === threadB.id)!
    expect(summarizeAgentCapabilities(infoA.agent?.capabilities).state).toBe('tools-offline')
    expect(infoA.agent?.capabilities?.find((c) => c.id === 'host-tools')?.reason).toContain('failed: transport closed')
    // Thread B remains healthy (scoped per thread).
    expect(summarizeAgentCapabilities(infoB.agent?.capabilities).state).toBe('limited')
    expect(infoB.agent?.capabilities?.find((c) => c.id === 'host-tools')?.status).toBe('supported')

    // Turn 3 on thread A spawns a fresh process (broken warm process was closed) and restores healthy status.
    setScenario({
      mcpServers: [{ name: 'superego', status: 'connected', source: 'sdk' }],
      answer: 'Turn 3 restored.',
    })
    await daemon.call('thread.send', { thread: threadA.id, text: 'A3' })
    await daemon.idle(threadA.id)

    const restoredA = (await daemon.call<ThreadInfo[]>('thread.list')).find((t) => t.id === threadA.id)!
    expect(summarizeAgentCapabilities(restoredA.agent?.capabilities).state).toBe('limited')
    expect(restoredA.agent?.capabilities?.find((c) => c.id === 'host-tools')?.status).toBe('supported')
  })

  it('preloads profile load extensions on Claude Agent threads without emitting extensions_to_load or restarting warm sessions', async () => {
    const inspector = defineDaemonExtension({
      name: 'inspector', version: '1.0.0', api: '^5', title: 'Inspector', description: 'Inspect loaded tools.',
      setup(superego) {
        superego.method('inspector.tools', async ({ thread }) => {
          const conv = await superego.threads.conversation(thread as string)
          const agent = await conv.agent(BACKGROUND_CONTEXT)
          return {
            loaded: agent.tools.map((t) => t.name),
            deferred: agent.deferred.map((t) => t.name),
          }
        })
      },
    })
    const { daemon, report } = await setup({
      turns: [
        {
          steps: [
            { type: 'mcp_call', name: 'pane_open', arguments: { kind: 'browser', params: { url: 'http://localhost:5173/' } } },
            { type: 'mcp_call', name: 'browser_snapshot', arguments: {} },
          ],
          answer: 'Turn 1 done.',
        },
        { answer: 'Turn 2 warm.' },
      ],
    }, {
      onRequest: true,
      idleMs: 60_000,
      extensions: [agentUi, processes, browser, tasks, inspector],
      profile: { 'profile.ts': 'export default { agent: "claude-agent", load: ["browser"] }\n' },
    })
    const app = await fakeApp(daemon)
    try {
      const thread = await daemon.thread()
      await daemon.call('thread.send', { thread: thread.id, text: 'Check the page' })
      await daemon.idle(thread.id)

      const state = await daemon.call<{ loaded: string[]; deferred: string[] }>('inspector.tools', { thread: thread.id })
      expect(state.loaded).toContain('browser_snapshot')
      expect(state.deferred).toContain('process_start')
      expect(state.deferred).not.toContain('browser_snapshot')

      const first = report()
      expect(first.appendSystemPrompt).toContain('<browser>')
      expect(first.appendSystemPrompt).toContain('<processes>')
      expect(first.appendSystemPrompt).not.toContain('<extensions_to_load>')
      expect(first.calls.find((c) => c.name === 'browser_snapshot')?.result.isError).toBeFalsy()

      // Turn 2 reuses the warm process because loadFromStart already persisted browser before Turn 1.
      await daemon.call('thread.send', { thread: thread.id, text: 'Follow up' })
      await daemon.idle(thread.id)
      expect(report().turns).toBe(2)
    } finally {
      app.close()
    }
  })
})
