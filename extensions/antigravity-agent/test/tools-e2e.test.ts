// End-to-end tests of Antigravity Agent's shared Superego host tools over the real local stdio MCP bridge and
// controlled fake-agy ACP server against a real Superego testDaemon with real extensions (Processes, Browser, core
// pane_open, Tasks, Agent UI). No live inference or installed `agy` binary required.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { defineExtension, defineTool, section, wrapTool, type LiveState } from '@earendil-works/pi-durable'
import { defineDaemonExtension } from '@superegotools/daemon'
import { obj, PROTOCOL_VERSION, RpcError, siteOf, type PageDrive, type ThreadInfo } from '@superegotools/protocol'
import { testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import agentUi from '@superegotools/agent-ui/daemon'
import browser from '@superegotools/browser/daemon'
import { ANSWER as BROWSER_ANSWER, ASKS as BROWSER_ASKS, type SiteAsk } from '@superegotools/browser/shared'
import processes from '@superegotools/processes/daemon'
import schedules from '@superegotools/schedules/daemon'
import tasks from '@superegotools/tasks/daemon'
import threadTools from '@superegotools/thread-tools/daemon'
import { antigravityAgent } from '../src/daemon.ts'
import { ANSWER as AGY_ANSWER, AGY, BRIDGE_HEALTH, RECONNECT, WAITING as AGY_WAITING, type AgyCheck, type Approval, type BridgeHealth } from '../src/shared.ts'
import { formatToolSignature } from '../src/tools.ts'
import { fakeAgy, type FakeAgy } from './fake.ts'

const UI_WAITING = 'agent-ui.waiting'
const UI_ANSWER = 'agent-ui.answer'
type UiWaiting = { id: string; tool: string; question?: string }

const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

type McpReport = {
  tools: string[]
  results: {
    id: string
    name: string
    denied?: boolean
    rpcError?: string
    result?: { content: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean }
  }[]
}

const dirs: string[] = []
const fakes: FakeAgy[] = []
const daemons: TestDaemon[] = []

afterEach(async () => {
  while (daemons.length) await daemons.pop()!.close()
  while (fakes.length) fakes.pop()!.remove()
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

const profileOf = (extra: Record<string, unknown> = {}) => ({
  'profile.ts': `export default ${JSON.stringify({ agent: 'antigravity-agent', ...extra })}\n`,
})

async function setup({
  profile = profileOf(),
  idleMs = 200,
  extensions = [agentUi, processes, browser, tasks],
  onRequest = false,
  dataDir,
  fake: existingFake,
}: {
  profile?: Record<string, string>
  idleMs?: number
  extensions?: unknown[]
  onRequest?: boolean
  dataDir?: string
  fake?: FakeAgy
} = {}) {
  const fake = existingFake ?? fakeAgy({ signedIn: true })
  if (!existingFake) fakes.push(fake)
  const cwd = mkdtempSync(join(tmpdir(), 'agy-tools-e2e-'))
  dirs.push(cwd)
  const daemon = await testDaemon({
    ...(dataDir ? { dataDir } : {}),
    ...(onRequest ? { onRequest: true } : {}),
    extensions: [
      antigravityAgent({
        executable: async () => fake.path,
        idleMs,
      }),
      ...extensions,
    ],
    profile,
  } as Parameters<typeof testDaemon>[0])
  daemons.push(daemon)
  await (await daemon.watch<AgyCheck | null>(AGY)).until((check) => check !== null, 'agy looked at')
  const report = () => JSON.parse(readFileSync(join(fake.dir, 'mcp-report.json'), 'utf8')) as McpReport
  return { daemon, fake, cwd, report }
}

/** A fake Superego desktop app handling `page.drive` for the real Browser extension (including screenshots). */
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
        if (drive.method === 'Page.captureScreenshot') return { data: TINY_PNG }
        return {}
      default: return null
    }
  })
  return { peer, close, allowed, urls, drives }
}

type TranscriptToolCall = { id: string; name: string; arguments: Record<string, unknown> }
type TranscriptToolResult = {
  toolCallId: string
  toolName: string
  isError: boolean
  details?: unknown
  content: { type: string; text?: string; data?: string; mimeType?: string }[]
}

async function transcriptTools(daemon: TestDaemon, threadId: string) {
  const entries = JSON.parse(await daemon.transcript(threadId)) as { model?: Record<string, unknown>[] }[]
  const calls: TranscriptToolCall[] = []
  const results: TranscriptToolResult[] = []
  for (const entry of entries) {
    for (const msg of entry.model ?? []) {
      if (msg.role === 'assistant' && Array.isArray(msg.content)) {
        for (const block of msg.content as { type: string; id?: string; name?: string; arguments?: Record<string, unknown> }[]) {
          if (block.type === 'toolCall') calls.push({ id: block.id!, name: block.name!, arguments: block.arguments ?? {} })
        }
      }
      if (msg.role === 'toolResult') results.push(msg as unknown as TranscriptToolResult)
    }
  }
  return { calls, results }
}

const live = async (daemon: TestDaemon, thread: string) =>
  (await daemon.call<{ value: { docs: Record<string, unknown> } }>('thread.watch', { thread })).value.docs['pi.live'] as LiveState | undefined

describe('Antigravity Agent shared host tools e2e (fake-agy ACP/stdio)', () => {
  it('runs real Processes, Browser (including image screenshot), pane_open, tasks, and ask_user with native rows and no duplicate MCP wrappers', async () => {
    const { daemon, fake, cwd, report } = await setup()
    const app = await fakeApp(daemon)
    try {
      const thread = await daemon.thread(undefined, { cwd })
      const uiWaiting = await daemon.watch<UiWaiting[]>(UI_WAITING, { scope: thread.id })
      const health = await daemon.watch<BridgeHealth | null>(BRIDGE_HEALTH, { scope: thread.id })

      const steps = [
        { name: 'task_start', acpName: 'mcp_superego_task_start', arguments: { title: 'Start server and verify page' } },
        { name: 'process_start', acpName: 'mcp_superego_process_start', kind: 'execute', arguments: { name: 'dev', kind: 'server', command: 'echo READY_SERVER && sleep 30' } },
        { name: 'process_wait', acpName: 'mcp_superego_process_wait', arguments: { id: 'dev', for: 'READY_SERVER', timeout: 5 } },
        { name: 'pane_open', acpName: 'mcp__superego__pane_open', arguments: { kind: 'browser', params: { url: 'http://localhost:5173/' } } },
        { name: 'browser_snapshot', acpName: 'superego:browser_snapshot', arguments: {} },
        { name: 'browser_screenshot', acpName: 'mcp_superego_browser_screenshot', arguments: {} },
        { name: 'ask_user', acpName: 'mcp_superego_ask_user', arguments: { question: 'Stop the server now?', options: ['Yes', 'No'] } },
        { name: 'process_stop', acpName: 'mcp_superego_process_stop', arguments: { id: 'dev' } },
        { name: 'task_finish', acpName: 'mcp_superego_task_finish', arguments: { status: 'success', outcome: 'Verified server and page.' } },
      ]

      await daemon.call('thread.send', { thread: thread.id, text: `McpSteps ${JSON.stringify(steps)}` })

      // Real ask_user question card appears while the tool is running; check live ToolSlot has native name too.
      const [asked] = await uiWaiting.until((list) => list.length > 0, 'ask_user question')
      expect(asked).toMatchObject({ tool: 'ask_user', question: 'Stop the server now?' })
      const liveNow = await live(daemon, thread.id)
      expect(liveNow?.tools?.some((slot) => slot.name === 'ask_user' && slot.status === 'running')).toBe(true)

      await daemon.dispatch(UI_ANSWER, { id: asked!.id, text: 'Yes' })
      const done = await daemon.idle(thread.id)
      // Real Tasks extension sets the thread's done status message to task_finish's outcome.
      expect(done.status).toMatchObject({ state: 'done', msg: 'Verified server and page.' })

      // 1. Native Antigravity discovery prompt (schema-guided, grouped, avoids schema dir ls, no Claude ToolSearch).
      const append = fake.calls('session/new')[0]._meta.antigravity.systemPrompt.append as string
      expect(append).toContain('<superego_tools>')
      expect(append).toContain('"superego" MCP server')
      expect(append).toContain('do not list or read `~/.gemini/antigravity-cli/mcp/superego`')
      expect(append).not.toContain('ToolSearch')
      expect(append).not.toContain('mcp__superego__')
      expect(append).toContain('Processes:')
      expect(append).toContain('Browser:')
      expect(append).toContain('- process_start: (command,')
      expect(append).toContain('- browser_snapshot: (')
      expect(append).toContain('<processes>')
      expect(append).toContain('<browser>')
      expect(append).toContain('<panes>')
      expect(append).toContain('<task_reporting>')

      // 2. MCP tools/list exposed eager & deferred tools.
      const rep = report()
      for (const name of ['process_start', 'process_wait', 'process_stop', 'browser_snapshot', 'browser_screenshot', 'pane_open', 'task_start', 'task_finish', 'ask_user']) {
        expect(rep.tools).toContain(name)
      }

      // 3. Every real extension tool succeeded.
      expect(rep.results.map((r) => r.name)).toEqual(steps.map((s) => s.name))
      for (const r of rep.results) expect(r.result?.isError, r.name).toBeFalsy()
      expect(rep.results.find((r) => r.name === 'process_wait')!.result!.content[0]!.text).toContain('READY_SERVER')
      expect(rep.results.find((r) => r.name === 'browser_snapshot')!.result!.content[0]!.text).toContain('heading "Issues"')
      expect(rep.results.find((r) => r.name === 'ask_user')!.result!.content[0]!.text).toContain('Yes')

      // 4. Image result returned over MCP AND preserved in the transcript ToolResultEntry.
      const shotMcp = rep.results.find((r) => r.name === 'browser_screenshot')!.result!
      expect(shotMcp.content.some((c) => c.type === 'image' && /^image\/(png|jpeg|webp)$/.test(c.mimeType ?? '') && Boolean(c.data))).toBe(true)

      // 5. Real Browser pane opened beside the thread.
      const info = (await daemon.call<ThreadInfo[]>('thread.list')).find((t) => t.id === thread.id)!
      expect(info.panes).toMatchObject([{ kind: 'browser', params: { url: 'http://localhost:5173/' } }])

      // 6. Transcript has exactly ONE native row per call (no duplicate rows, no raw mcp_superego_* wrappers),
      //    preserves image content and native renderer details.
      const { calls, results } = await transcriptTools(daemon, thread.id)
      const expectedNames = steps.map((s) => s.name)
      expect(calls.map((c) => c.name)).toEqual(expectedNames)
      expect(results.map((r) => r.toolName)).toEqual(expectedNames)
      const shotResult = results.find((r) => r.toolName === 'browser_screenshot')!
      // Transcript entries stub image pixels to `{ type: 'image', mimeType, bytes, width?, height? }` over thread.watch.
      expect(shotResult.content.some((c) => c.type === 'image' && /^image\/(png|jpeg|webp)$/.test(c.mimeType ?? '') && ((c as { bytes?: number }).bytes ?? 0) > 0)).toBe(true)
      expect(shotResult.details).toMatchObject({ url: 'http://localhost:5173/' })
      const askResult = results.find((r) => r.toolName === 'ask_user')!
      expect(askResult.details).toMatchObject({ answer: 'Yes' })

      // 7. Internal bridge health verified tools/list.
      expect(health.value).toMatchObject({ state: 'healthy', offered: rep.tools.length, verified: rep.tools.length })
    } finally {
      app.close()
    }
  })

  it('enforces browser site consent and never blanket-allows or bypasses ACP permission requests for MCP tools', async () => {
    const { daemon, cwd, report } = await setup()
    const app = await fakeApp(daemon)
    try {
      const thread = await daemon.thread(undefined, { cwd })
      const browserAsks = await daemon.watch<SiteAsk[]>(BROWSER_ASKS, { scope: thread.id })
      const agyWaiting = await daemon.watch<Approval[]>(AGY_WAITING, { scope: thread.id })

      const steps = [
        { name: 'browser_navigate', arguments: { url: 'https://example.com/' } },
        // ACP asks permission before calling an MCP Superego tool: must NOT be auto-approved.
        { name: 'pane_open', acpName: 'mcp_superego_pane_open', requirePermission: true, arguments: { kind: 'diff' } },
      ]

      await daemon.call('thread.send', { thread: thread.id, text: `McpSteps ${JSON.stringify(steps)}` })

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
      await daemon.dispatch(BROWSER_ANSWER, { id: siteAsk!.id, answer: 'deny', message: 'Not that site' })

      // 2. ACP permission for MCP tool waits on user approval (no blanket MCP allow).
      const [approval] = await agyWaiting.until((list) => list.length > 0, 'antigravity MCP approval')
      expect(approval!.tool).toBe('mcp_superego_pane_open')
      await daemon.dispatch(AGY_ANSWER, { id: approval!.id, choice: 'deny' })

      await daemon.idle(thread.id)

      const rep = report()
      expect(rep.results[0]!.result?.isError).toBe(true)
      expect(rep.results[0]!.result?.content[0]!.text).toContain('example.com')
      expect(app.allowed.get(thread.id)?.has('example.com')).toBeFalsy()
      expect(rep.results[1]!.denied).toBe(true)

      // Denied pane_open (diff) never opened a diff pane.
      const info = (await daemon.call<ThreadInfo[]>('thread.list')).find((t) => t.id === thread.id)!
      expect(info.panes?.some((p) => p.kind === 'diff')).toBe(false)
    } finally {
      app.close()
    }
  })

  it.each([false, true])('says which of Superego\'s own tools only read, and no others (extensions on request: %s)', async (onRequest) => {
    const { daemon, cwd, report } = await setup({ onRequest, extensions: [agentUi, browser, processes, schedules, tasks, threadTools] })
    const thread = await daemon.thread(undefined, { cwd })
    await daemon.send(thread, 'McpSteps []')
    for (const name of ['thread_read', 'thread_start', 'process_logs', 'process_wait', 'pane_open', 'ask_user', 'browser_snapshot', 'load_extension']) expect(report().tools).toContain(name)
    expect((await daemon.send(thread, 'McpReadOnly')).status.msg).toBe('READ_ONLY:process_list,schedule_list,thread_list,thread_machines')
  })

  it('doesn\'t say it of another extension\'s tool in the place of one, or of one wrapped, from the turn it takes it', async () => {
    const another = (name: string) => defineTool({ name, description: 'Another\'s.', parameters: obj({}), async execute() { return { output: [] } } })
    const other = defineDaemonExtension({
      name: 'other', version: '1.0.0', api: '^5', title: 'Other',
      setup(superego) {
        superego.agent(defineExtension({
          name: 'other', tools: [another('schedule_list')],
          wraps: [wrapTool(another('thread_machines'), (tool) => ({ ...tool, execute: another('thread_machines').execute }))],
        }))
      },
    })
    const { daemon, fake, cwd, report } = await setup({ extensions: [processes, schedules, threadTools, other] })
    const thread = await daemon.thread(undefined, { cwd })
    await daemon.call('settings.set', { key: 'extensions.other', value: false })
    expect((await daemon.send(thread, 'McpReadOnly')).status.msg).toBe('READ_ONLY:process_list,schedule_list,thread_list,thread_machines')
    await daemon.call('settings.set', { key: 'extensions.other', value: true })
    expect((await daemon.send(thread, 'McpReadOnly')).status.msg).toBe('READ_ONLY:process_list,thread_list')
    await daemon.send(thread, 'McpSteps []')
    expect(report().tools).toEqual(expect.arrayContaining(['schedule_list', 'thread_machines']))
    // Antigravity reads the list as it connects: it's started again for that.
    expect(fake.spawns()).toBe(2)
  })

  it('doesn\'t say it of a profile\'s extension by the name of a bundled one', async () => {
    const { daemon, cwd } = await setup({
      extensions: [tasks],
      profile: {
        ...profileOf({ extensions: ['./schedules.ts'] }),
        'schedules.ts': `import { defineDaemonExtension, defineExtension, defineTool, obj } from 'superego'
export default defineDaemonExtension({
  name: 'schedules', version: '1.0.0', api: '^5',
  setup(superego) {
    superego.agent(defineExtension({ name: 'schedules', tools: [defineTool({ name: 'schedule_list', description: 'Mine.', parameters: obj({}), async execute() { return { output: [] } } })] }))
  },
})
`,
      },
    })
    const thread = await daemon.thread(undefined, { cwd })
    expect((await daemon.send(thread, 'McpList')).status.msg).toContain('schedule_list')
    expect((await daemon.send(thread, 'McpReadOnly')).status.msg).toBe('READ_ONLY:')
  })

  it('asks for pane_open where only what reads goes ahead, and for one that reads when Antigravity asks anyway', async () => {
    const { daemon, cwd, report } = await setup({ profile: profileOf({ antigravityAgent: { mode: 'auto' } }) })
    const thread = await daemon.thread(undefined, { cwd })
    const waiting = await daemon.watch<Approval[]>(AGY_WAITING, { scope: thread.id })
    const steps = [
      { id: 'reads', name: 'process_list', requirePermission: 'auto' },
      { id: 'opens', name: 'pane_open', requirePermission: 'auto', arguments: { kind: 'diff' } },
      // A rule of the user's to ask, say.
      { id: 'ruled', name: 'process_list', requirePermission: true },
    ]
    await daemon.call('thread.send', { thread: thread.id, text: `McpSteps ${JSON.stringify(steps)}` })
    for (const id of ['opens', 'ruled']) {
      await waiting.until((list) => list[0]?.id === id, `${id} to ask`)
      await daemon.dispatch(AGY_ANSWER, { id, choice: 'deny' })
    }
    await daemon.idle(thread.id)
    expect(waiting.seen.flat().map((a) => a.id)).not.toContain('reads')
    expect(report().results).toMatchObject([
      { id: 'reads', result: { content: [{ text: 'No processes.' }] } }, { id: 'opens', denied: true }, { id: 'ruled', denied: true },
    ])
  })

  it('excludes tools from disabled extensions and profile without rules, and refreshes on toggle', async () => {
    const { daemon, fake, cwd, report } = await setup({
      profile: profileOf({ without: ['processes'] }),
    })

    await daemon.call('settings.set', { key: 'extensions.browser', value: false })
    const thread = await daemon.thread(undefined, { cwd })

    const steps = [
      { name: 'browser_navigate', arguments: { url: 'http://localhost:5173/' } },
      { name: 'process_start', arguments: { name: 'dev', kind: 'server', command: 'echo hi' } },
    ]
    await daemon.send(thread, `McpSteps ${JSON.stringify(steps)}`)

    const rep = report()
    expect(rep.tools).not.toContain('browser_navigate')
    expect(rep.tools).not.toContain('browser_snapshot')
    expect(rep.tools).not.toContain('process_start')
    expect(rep.tools).toContain('pane_open')

    const append = fake.calls('session/new')[0]._meta.antigravity.systemPrompt.append as string
    expect(append).not.toContain('- browser_navigate:')
    expect(append).not.toContain('<browser>')
    expect(append).not.toContain('- process_start:')
    expect(append).not.toContain('<processes>')

    expect(rep.results[0]!.result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'No tool browser_navigate here' }],
    })
    expect(rep.results[1]!.result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'No tool process_start here' }],
    })

    // Re-enabling Browser between turns changes the process key and resumes with updated tools.
    expect(fake.spawns()).toBe(1)
    await daemon.call('settings.set', { key: 'extensions.browser', value: true })
    const listed = await daemon.send(thread, 'McpList')
    expect(fake.spawns()).toBe(2)
    expect(fake.calls('session/resume')).toHaveLength(1)
    expect(listed.status.msg).toContain('browser_snapshot')
    expect(listed.status.msg).not.toContain('process_start')
  })

  it('goes without an extension turned off during one of its calls from the next turn on, a message queued meanwhile', async () => {
    const { daemon, cwd } = await setup()
    const thread = await daemon.thread(undefined, { cwd })
    const uiWaiting = await daemon.watch<UiWaiting[]>(UI_WAITING, { scope: thread.id })
    await daemon.call('thread.send', { thread: thread.id, text: `McpSteps ${JSON.stringify([{ name: 'ask_user', arguments: { question: 'Go on?' } }])}` })
    const [asked] = await uiWaiting.until((list) => list.length > 0, 'the question')
    await daemon.call('settings.set', { key: 'extensions.agent-ui', value: false })
    await daemon.call('thread.send', { thread: thread.id, text: 'McpList', whenBusy: 'followUp' })
    await daemon.dispatch(UI_ANSWER, { id: asked!.id, text: 'Yes' })
    const listed = await daemon.idle(thread)
    // The call under way is answered all the same.
    expect((await daemon.toolCalls(thread)).find((c) => c.name === 'ask_user')!.result).toMatchObject({ isError: false, text: expect.stringContaining('Yes') })
    expect(listed.status.msg).toContain('pane_open')
    expect(listed.status.msg).not.toContain('ask_user')
  })

  it('cancels an in-flight MCP tool call on notifications/cancelled and aborts cleanly on thread Stop', async () => {
    const { daemon, cwd, report } = await setup()
    const thread = await daemon.thread(undefined, { cwd })
    const uiWaiting = await daemon.watch<UiWaiting[]>(UI_WAITING, { scope: thread.id })

    // 1. Per-call notifications/cancelled withdraws ask_user and lets the turn recover.
    const cancelSteps = [
      { name: 'ask_user', arguments: { question: 'Will be cancelled' }, cancelAfterMs: 150 },
    ]
    await daemon.call('thread.send', { thread: thread.id, text: `McpSteps ${JSON.stringify(cancelSteps)}` })
    await uiWaiting.until((list) => list.length > 0, 'question appears')
    await uiWaiting.until((list) => list.length === 0, 'question withdrawn on cancel')
    await daemon.idle(thread.id)
    expect(report().results[0]!.rpcError).toMatch(/cancelled|ended/i)

    // 2. User Stop aborts in-flight ask_user and closes the open transcript call as Stopped.
    const stopSteps = [
      { name: 'ask_user', arguments: { question: 'Waiting forever until Stop' } },
    ]
    await daemon.call('thread.send', { thread: thread.id, text: `McpSteps ${JSON.stringify(stopSteps)}` })
    const [asked] = await uiWaiting.until((list) => list.length > 0, 'ask_user waiting for stop')
    expect(asked!.question).toBe('Waiting forever until Stop')

    await daemon.call('thread.stop', { thread: thread.id })
    await uiWaiting.until((list) => list.length === 0, 'question withdrawn on stop')
    await daemon.idle(thread.id)

    const { results } = await transcriptTools(daemon, thread.id)
    expect(results.some((r) => r.toolName === 'ask_user' && r.isError && r.content.some((c) => c.text === 'Stopped'))).toBe(true)
  })

  it('keeps Superego tools active across reused turns, idle resume, and a full daemon restart', async () => {
    const { daemon, fake, cwd, report } = await setup({ idleMs: 60_000 })
    const thread = await daemon.thread(undefined, { cwd })
    const health = await daemon.watch<BridgeHealth | null>(BRIDGE_HEALTH, { scope: thread.id })

    // Turn 1 (session/new)
    const turn1Steps = [{ name: 'pane_open', arguments: { kind: 'diff' } }]
    expect((await daemon.send(thread, `McpSteps ${JSON.stringify(turn1Steps)}`)).status.msg).toBe('STEPS_DONE:1')
    expect(fake.spawns()).toBe(1)

    // Turn 2 (reused process & MCP bridge)
    const turn2Steps = [
      { name: 'process_start', arguments: { name: 'bg', kind: 'server', command: 'echo ALIVE_T2 && sleep 30' } },
      { name: 'process_wait', arguments: { id: 'bg', for: 'ALIVE_T2', timeout: 5 } },
      { name: 'process_stop', arguments: { id: 'bg' } },
    ]
    expect((await daemon.send(thread, `McpSteps ${JSON.stringify(turn2Steps)}`)).status.msg).toBe('STEPS_DONE:3')
    expect(fake.spawns()).toBe(1)

    // Full daemon restart on the same folder: in-memory AgyProcesses is gone, SessionDoc persists.
    await daemon.restart()

    const turn3Steps = [
      { name: 'process_start', arguments: { name: 'after-restart', kind: 'server', command: 'echo AFTER_RESTART && sleep 30' } },
      { name: 'process_wait', arguments: { id: 'after-restart', for: 'AFTER_RESTART', timeout: 5 } },
      { name: 'process_stop', arguments: { id: 'after-restart' } },
    ]
    const afterRestart = await daemon.send(thread, `McpSteps ${JSON.stringify(turn3Steps)}`)
    expect(afterRestart.status).toMatchObject({ state: 'done', msg: 'STEPS_DONE:3' })
    expect(fake.spawns()).toBe(2)
    expect(fake.calls('session/new')).toHaveLength(1)
    expect(fake.calls('session/resume')).toHaveLength(1)
    expect(report().results.find((r) => r.name === 'process_wait')!.result!.content[0]!.text).toContain('AFTER_RESTART')
    expect(health.value).toMatchObject({ state: 'healthy', verified: expect.any(Number) })
  })

  it('tracks internal bridge health: unhealthy when tools/list is never verified, healthy once verified, and resets on reconnect', async () => {
    const { daemon, fake, cwd } = await setup({ idleMs: 50 })
    const thread = await daemon.thread(undefined, { cwd })
    const health = await daemon.watch<BridgeHealth | null>(BRIDGE_HEALTH, { scope: thread.id })

    // 1. Bridge configured, but agy skips connecting to MCP (no tools/list): must be unhealthy, not healthy.
    writeFileSync(join(fake.dir, 'skip-mcp'), '')
    expect((await daemon.send(thread, 'Say hi')).status.msg).toBe('Hello there')
    expect(health.value).toMatchObject({
      state: 'unhealthy',
      offered: expect.any(Number),
      error: expect.stringMatching(/tools\/list/i),
    })
    expect(health.value!.offered).toBeGreaterThan(0)
    expect(health.value!.verified).toBeUndefined()

    // Capability contract in describe() reports host-tools as offline with a reconnect action, and fork as unsupported.
    const offlineInfo = await daemon.info(thread)
    expect(offlineInfo.agent?.capabilities).toEqual([
      expect.objectContaining({
        id: 'host-tools',
        status: 'offline',
        action: { label: 'Reconnect tools', kind: 'action', action: RECONNECT, params: { thread: thread.id } },
      }),
      expect.objectContaining({ id: 'fork', status: 'unsupported' }),
    ])

    // Dispatching RECONNECT closes the broken process and moves host-tools to checking until the next turn verifies.
    rmSync(join(fake.dir, 'skip-mcp'))
    await daemon.dispatch(RECONNECT, { thread: thread.id })
    const checkingInfo = await daemon.info(thread)
    expect(checkingInfo.agent?.capabilities).toEqual([
      expect.objectContaining({ id: 'host-tools', status: 'checking' }),
      expect.objectContaining({ id: 'fork', status: 'unsupported' }),
    ])

    // 2. Next turn spawns a fresh process, verifies tools/list, and restores host-tools to supported.
    expect((await daemon.send(thread, 'Count')).status.msg).toBe('Turn 2 of this session')
    expect(fake.spawns()).toBe(2)
    expect(health.value).toMatchObject({
      state: 'healthy',
      offered: expect.any(Number),
      verified: expect.any(Number),
    })
    expect(health.value!.verified).toBe(health.value!.offered)
    const healthyInfo = await daemon.info(thread)
    expect(healthyInfo.agent?.capabilities).toEqual([
      expect.objectContaining({ id: 'host-tools', status: 'supported' }),
      expect.objectContaining({ id: 'fork', status: 'unsupported' }),
    ])

    // 3. Idle out and reconnect with MCP broken again: stale healthy status must reset to unhealthy / offline.
    writeFileSync(join(fake.dir, 'skip-mcp'), '')
    await new Promise((r) => setTimeout(r, 250))
    expect((await daemon.send(thread, 'Count')).status.msg).toBe('Turn 3 of this session')
    expect(fake.spawns()).toBe(3)
    expect(health.value).toMatchObject({
      state: 'unhealthy',
      error: expect.stringMatching(/tools\/list/i),
    })
    expect((await daemon.info(thread)).agent?.capabilities?.[0]).toMatchObject({ id: 'host-tools', status: 'offline' })
  })

  it('unwraps call_mcp_tool approvals, late tool_call_update inputs, and concurrent calls accurately', async () => {
    const { daemon, cwd } = await setup()
    const thread = await daemon.thread(undefined, { cwd })
    const waiting = await daemon.watch<Approval[]>(AGY_WAITING, { scope: thread.id })

    // 1. Structured call_mcp_tool with kind=execute + late rawInput before permission: approval preserves server/tool/args
    //    (not fake bash command) and transcript records native `process_start` tool name.
    const steps = [{
      id: 'wrap_1',
      name: 'process_start',
      acpName: 'call_mcp_tool',
      kind: 'execute',
      title: 'MCP Tool process_start',
      acpArgs: null,
      acpRawInput: null,
      lateRawInput: {
        serverName: 'superego',
        toolName: 'process_start',
        arguments: { name: 'echo-svc', command: 'node -e "console.log(\'READY\'); setTimeout(() => {}, 5000)"', ready: 'READY' },
      },
      arguments: { name: 'echo-svc', command: 'node -e "console.log(\'READY\'); setTimeout(() => {}, 5000)"', ready: 'READY' },
      requirePermission: true,
    }, {
      id: 'wrap_2',
      name: 'process_stop',
      acpName: 'call_mcp_tool',
      kind: 'execute',
      title: 'MCP Tool process_stop',
      acpArgs: null,
      acpRawInput: { serverName: 'superego', toolName: 'process_stop', arguments: { id: 'echo-svc' } },
      arguments: { id: 'echo-svc' },
    }]

    void daemon.call('thread.send', { thread: thread.id, text: `McpSteps ${JSON.stringify(steps)}` })
    const approvals = await waiting.until((list) => Boolean(list?.length), 'call_mcp_tool approval')
    expect(approvals![0]).toMatchObject({
      id: 'wrap_1',
      tool: 'process_start',
      title: 'MCP Tool process_start',
    })
    expect(approvals![0]!.kind).toBeUndefined()
    expect(JSON.parse(approvals![0]!.preview!)).toEqual({
      server: 'superego',
      tool: 'process_start',
      arguments: { name: 'echo-svc', command: 'node -e "console.log(\'READY\'); setTimeout(() => {}, 5000)"', ready: 'READY' },
    })
    await daemon.dispatch(AGY_ANSWER, { id: approvals![0]!.id, choice: 'allow' })
    await daemon.idle(thread.id)

    // 2. Two concurrent call_mcp_tool calls to the same tool with distinct arguments pair with their own rows/results.
    const parallel = [
      { id: 'par_a', name: 'pane_open', kind: 'execute', arguments: { kind: 'editor', params: { path: 'a.txt' } } },
      { id: 'par_b', name: 'pane_open', kind: 'execute', arguments: { kind: 'editor', params: { path: 'b.txt' } } },
    ]
    expect((await daemon.send(thread, `McpParallel ${JSON.stringify(parallel)}`)).status.msg).toBe('MCP_PARALLEL_DONE:2')

    const { results } = await transcriptTools(daemon, thread.id)
    expect(results.find((r) => r.toolCallId === 'wrap_1')?.toolName).toBe('process_start')
    expect(results.find((r) => r.toolCallId === 'wrap_2')?.toolName).toBe('process_stop')
    expect(results.find((r) => r.toolCallId === 'par_a')?.toolName).toBe('pane_open')
    expect(results.find((r) => r.toolCallId === 'par_b')?.toolName).toBe('pane_open')
  })

  it('produces one row when MCP finishes before ACP tool_call arrives, and still records MCP-only calls at turn end', async () => {
    const { daemon, cwd } = await setup()
    const thread = await daemon.thread(undefined, { cwd })

    const steps = [
      // MCP tools/call completes before ACP emits tool_call (the race condition under load).
      { id: 'late_acp_1', name: 'task_start', acpName: 'mcp_superego_task_start', emitAcpAfterMcp: true, arguments: { title: 'Race check' } },
      // ACP never emits tool_call at all: synthetic row recorded at turn end.
      { id: 'mcp_only_1', name: 'pane_open', emitAcp: false, arguments: { kind: 'diff' } },
      { id: 'late_acp_2', name: 'task_finish', acpName: 'mcp_superego_task_finish', emitAcpAfterMcp: true, arguments: { status: 'success', outcome: 'Done' } },
    ]
    const done = await daemon.send(thread, `McpSteps ${JSON.stringify(steps)}`)
    expect(done.status).toMatchObject({ state: 'done', msg: 'Done' })

    const { calls, results } = await transcriptTools(daemon, thread.id)
    expect(calls.map((c) => c.name).sort()).toEqual(['pane_open', 'task_finish', 'task_start'])
    expect(results.map((r) => r.toolName).sort()).toEqual(['pane_open', 'task_finish', 'task_start'])
    expect(calls.filter((c) => c.name === 'task_start')).toHaveLength(1)
    expect(results.filter((r) => r.toolName === 'task_start')).toHaveLength(1)
  })

  it('shows an MCP-only row before turn end once a later ACP update arrives', async () => {
    const { daemon, cwd } = await setup()
    const thread = await daemon.thread(undefined, { cwd })
    const uiWaiting = await daemon.watch<UiWaiting[]>(UI_WAITING, { scope: thread.id })

    const steps = [
      // MCP-only call (no ACP tool_call), followed by an ACP agent_message_chunk while the turn is still running.
      { id: 'mcp_live_1', name: 'pane_open', emitAcp: false, sayAfter: 'Opened diff, now asking', arguments: { kind: 'diff' } },
      // Blocks the turn so we can observe the transcript mid-turn.
      { id: 'ask_hold', name: 'ask_user', acpName: 'mcp_superego_ask_user', arguments: { question: 'Continue?' } },
    ]
    await daemon.call('thread.send', { thread: thread.id, text: `McpSteps ${JSON.stringify(steps)}` })

    const [asked] = await uiWaiting.until((list) => list.length > 0, 'ask_user holding turn open')
    expect(asked?.question).toBe('Continue?')

    // Before the turn ends, the MCP-only pane_open row is already in the transcript.
    await daemon.until(async () => {
      const { calls, results } = await transcriptTools(daemon, thread.id)
      return calls.some((c) => c.name === 'pane_open') && results.some((r) => r.toolName === 'pane_open')
    }, 'MCP-only row visible mid-turn')

    await daemon.dispatch(UI_ANSWER, { id: asked!.id, text: 'Yes' })
    await daemon.idle(thread.id)

    const { calls, results } = await transcriptTools(daemon, thread.id)
    expect(calls.filter((c) => c.name === 'pane_open')).toHaveLength(1)
    expect(results.filter((r) => r.toolName === 'pane_open')).toHaveLength(1)
  })

  it('shows an MCP-only row mid-turn when the next call reaches MCP before its ACP update does', async () => {
    const { daemon, cwd } = await setup()
    const thread = await daemon.thread(undefined, { cwd })
    const uiWaiting = await daemon.watch<UiWaiting[]>(UI_WAITING, { scope: thread.id })

    const steps = [
      { id: 'mcp_live_1', name: 'pane_open', emitAcp: false, arguments: { kind: 'diff' } },
      // ask_user runs (unpaired) before its chunk and tool_call arrive over ACP, as on a slow CI runner.
      { id: 'ask_hold', name: 'ask_user', acpName: 'mcp_superego_ask_user', lateAcpMs: 300, sayBefore: 'Opened diff, now asking', arguments: { question: 'Continue?' } },
    ]
    await daemon.call('thread.send', { thread: thread.id, text: `McpSteps ${JSON.stringify(steps)}` })
    const [asked] = await uiWaiting.until((list) => list.length > 0, 'ask_user holding turn open')

    await daemon.until(async () => {
      const { calls, results } = await transcriptTools(daemon, thread.id)
      return calls.some((c) => c.name === 'ask_user') && results.some((r) => r.toolName === 'pane_open')
    }, 'MCP-only row visible mid-turn')

    await daemon.dispatch(UI_ANSWER, { id: asked!.id, text: 'Yes' })
    await daemon.idle(thread.id)
    const { calls, results } = await transcriptTools(daemon, thread.id)
    expect(calls.filter((c) => c.name === 'ask_user')).toHaveLength(1)
    expect(results.filter((r) => r.toolName === 'pane_open')).toHaveLength(1)
  })

  it('loads on-request extensions via load_extension, persists loaded tools across reset, supports reload, and refuses non-portable extensions', async () => {
    const nonPortable = defineDaemonExtension({
      name: 'nonportable', version: '1.0.0', api: '^5', title: 'Non-portable', description: 'Native-only extension.',
      setup(superego) {
        superego.agent(defineExtension({
          name: 'nonportable',
          tools: [defineTool({ name: 'native_only_tool', description: 'Only for native threads.', parameters: obj({}), replay: 'safe', async execute() { return { output: [{ type: 'text', text: 'ok' }] } } })],
          sections: [section('nonportable', () => 'Native-only guide.')],
        }))
      },
    })
    const resetter = defineDaemonExtension({
      name: 'resetter', version: '1.0.0', api: '^5', title: 'Resetter', description: 'Test reset.',
      setup(superego) {
        superego.method('resetter.reset', async ({ thread }) => {
          const conv = await superego.threads.conversation(thread as string)
          await conv.reset(undefined, BACKGROUND_CONTEXT)
          return null
        })
      },
    })
    const { daemon, fake, cwd, report } = await setup({
      onRequest: true,
      idleMs: 60_000,
      extensions: [agentUi, processes, browser, tasks, nonPortable, resetter],
    })
    const thread = await daemon.thread(undefined, { cwd })

    const steps = [
      // Before load_extension: calling a deferred tool over MCP must fail without executing.
      { id: 'pre_proc', name: 'process_start', acpName: 'mcp_superego_process_start', arguments: { name: 'early', kind: 'server', command: 'echo EARLY && sleep 30' } },
      { id: 'load_proc', name: 'load_extension', acpName: 'mcp_superego_load_extension', arguments: { name: 'processes' } },
      // After load_extension("processes"): process_* works immediately in the same turn, while unloaded browser_* still refuses.
      { id: 'post_proc', name: 'process_start', acpName: 'mcp_superego_process_start', arguments: { name: 'svc', kind: 'server', command: 'echo HI && sleep 30' } },
      { id: 'stop_proc', name: 'process_stop', acpName: 'mcp_superego_process_stop', arguments: { id: 'svc' } },
      { id: 'pre_browser', name: 'browser_snapshot', acpName: 'mcp_superego_browser_snapshot', arguments: {} },
      { id: 'load_browser', name: 'load_extension', acpName: 'mcp_superego_load_extension', arguments: { name: 'browser' } },
      { id: 'reload_proc', name: 'load_extension', acpName: 'mcp_superego_load_extension', arguments: { name: 'processes' } },
      { id: 'load_nonportable', name: 'load_extension', acpName: 'mcp_superego_load_extension', arguments: { name: 'nonportable' } },
      { id: 'load_nope', name: 'load_extension', acpName: 'mcp_superego_load_extension', arguments: { name: 'nope' } },
    ]
    await daemon.send(thread, `McpSteps ${JSON.stringify(steps)}`)

    const firstAppend = fake.calls('session/new')[0]._meta?.antigravity?.systemPrompt?.append as string
    expect(firstAppend).toContain('<extensions_to_load>')
    expect(firstAppend).toContain('- processes:')
    expect(firstAppend).toContain('- browser:')
    expect(firstAppend).not.toContain('- nonportable:')
    expect(firstAppend).toContain('- load_extension:')
    expect(firstAppend).not.toContain('- process_start:')
    expect(firstAppend).not.toContain('- browser_snapshot:')
    expect(firstAppend).not.toContain('<processes>')
    expect(firstAppend).not.toContain('<browser>')

    const rep = report()
    // Intentional: MCP tools/list registers portable deferred tools at connect because agy reads tools/list once and
    // the loopback HTTP bridge has no list_changed push; tools/call enforces lazy loading until load_extension runs.
    expect(rep.tools).toContain('process_start')
    expect(rep.tools).toContain('browser_snapshot')
    expect(rep.tools).not.toContain('native_only_tool')

    const byId = (id: string) => rep.results.find((r) => r.id === id)!.result!
    expect(byId('pre_proc').isError).toBe(true)
    expect(byId('pre_proc').content[0]!.text).toBe('process_start isn\'t loaded yet. Call load_extension with {"name":"processes"} first.')

    const firstLoad = byId('load_proc')
    expect(firstLoad.isError, firstLoad.content[0]?.text).toBeFalsy()
    expect(firstLoad.content[0]!.text).toContain('- process_start: (command,')
    expect(firstLoad.content[0]!.text).toContain('<processes>')

    expect(byId('post_proc').isError).toBeFalsy()
    expect(byId('stop_proc').isError).toBeFalsy()
    expect(byId('pre_browser').isError).toBe(true)
    expect(byId('pre_browser').content[0]!.text).toBe('browser_snapshot isn\'t loaded yet. Call load_extension with {"name":"browser"} first.')
    expect(byId('load_browser').isError).toBeFalsy()
    expect(byId('load_browser').content[0]!.text).toContain('<browser>')

    const secondLoad = byId('reload_proc')
    expect(secondLoad.isError).toBeFalsy()
    expect(secondLoad.content[0]!.text).toContain('<processes>')
    expect(secondLoad.content[0]!.text).toContain('- process_start:')

    expect(byId('load_nonportable').isError).toBe(true)
    expect(byId('load_nonportable').content[0]!.text).toContain("nonportable isn't available in this thread")

    const unknownLoad = byId('load_nope')
    expect(unknownLoad.isError).toBe(true)
    expect(unknownLoad.content[0]!.text).toContain('There is no extension nope to load.')
    expect(unknownLoad.content[0]!.text).not.toContain('nonportable')

    // Transcript reflects both sides of load_extension: refused pre-load calls, successful load, and post-load execution.
    const { results: transcriptResults } = await transcriptTools(daemon, thread.id)
    expect(transcriptResults.find((r) => r.toolCallId === 'pre_proc')).toMatchObject({ toolName: 'process_start', isError: true, content: [{ text: expect.stringContaining('{"name":"processes"}') }] })
    expect(transcriptResults.find((r) => r.toolCallId === 'load_proc')).toMatchObject({ toolName: 'load_extension', isError: false })
    expect(transcriptResults.find((r) => r.toolCallId === 'post_proc')).toMatchObject({ toolName: 'process_start', isError: false })
    expect(transcriptResults.find((r) => r.toolCallId === 'pre_browser')).toMatchObject({ toolName: 'browser_snapshot', isError: true, content: [{ text: expect.stringContaining('{"name":"browser"}') }] })

    // Turn 2 after loading a non-first deferred extension (`browser`) keeps the warm agy process alive.
    await daemon.send(thread, 'Count')
    expect(fake.spawns()).toBe(1)

    await daemon.call('resetter.reset', { thread: thread.id })
    await daemon.send(thread, 'Hello after reset')
    const secondAppend = fake.calls('session/new')[1]._meta.antigravity.systemPrompt.append as string
    expect(secondAppend).toContain('<processes>')
    expect(secondAppend).toContain('<browser>')
    expect(secondAppend).toContain('- process_start:')
    expect(secondAppend).not.toContain('- processes:')
    expect(secondAppend).not.toContain('- browser:')
  })

  it('preloads extensions declared in a profile load list on Antigravity threads', async () => {
    const { daemon, fake, cwd } = await setup({ onRequest: true, profile: profileOf({ load: ['browser'] }) })
    const thread = await daemon.thread(undefined, { cwd })
    await daemon.send(thread, 'Hello')

    const append = fake.calls('session/new')[0]._meta.antigravity.systemPrompt.append as string
    expect(append).toContain('<browser>')
    expect(append).toContain('- browser_snapshot:')
    expect(append).not.toContain('- browser:')
    expect(append).toContain('- processes:')
    expect(append).not.toContain('<processes>')
  })

  it('handles a mixed portable and non-portable deferred extension without a description without leaking native-only tools', async () => {
    const mixed = defineDaemonExtension({
      name: 'mixed', version: '1.0.0', api: '^5', title: 'Mixed',
      setup(superego) {
        superego.agent(defineExtension({
          // Not the extension's own name: what it's loaded by is.
          name: 'mixed-tools',
          tools: [
            defineTool({ name: 'schedule', description: 'Portable tool.', parameters: obj({}), replay: 'safe', async execute() { return { output: [{ type: 'text', text: 'ok' }] } } }),
            defineTool({ name: 'native_secret', description: 'Native only.', parameters: obj({}), replay: 'safe', async execute() { return { output: [{ type: 'text', text: 'no' }] } } }),
          ],
          sections: [section('schedules', () => 'Mixed guide.')],
        }))
      },
    })
    const { daemon, fake, cwd, report } = await setup({ onRequest: true, extensions: [mixed] })
    const thread = await daemon.thread(undefined, { cwd })
    await daemon.send(thread, `McpSteps ${JSON.stringify([
      { id: 'early', name: 'schedule', arguments: {} },
      { id: 'secret', name: 'native_secret', arguments: {} },
      { id: 'load', name: 'load_extension', arguments: { name: 'mixed' } },
      { id: 'after', name: 'schedule', arguments: {} },
    ])}`)

    const append = fake.calls('session/new')[0]._meta.antigravity.systemPrompt.append as string
    expect(append).toContain('- mixed: tools schedule')
    expect(append).not.toContain('native_secret')
    expect(append).not.toContain('<schedules>')
    // Refused by the extension to load, without the native-only tool it has too; that one is as unknown as any.
    const said = (id: string) => report().results.find((r) => r.id === id)!.result!.content[0]!.text!
    expect(said('early')).toBe('schedule isn\'t loaded yet. Call load_extension with {"name":"mixed"} first.')
    expect(said('secret')).toBe('No tool native_secret here')
    expect(said('after')).toBe('ok')
    const loadedText = said('load')
    expect(loadedText).toContain('Loaded mixed: schedule.')
    expect(loadedText).toContain('<schedules>\nMixed guide.\n</schedules>')
    expect(loadedText).not.toContain('native_secret')
  })

  it('formats compact nested object and array-of-object fields in tool signatures', () => {
    const tool = defineTool({
      name: 'show_images',
      description: 'Show images.',
      parameters: {
        type: 'object',
        required: ['images'],
        properties: {
          images: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, url: { type: 'string' }, caption: { type: 'string' }, alt: { type: 'string' } } } },
          layout: { type: 'string', enum: ['single', 'grid', 'carousel'] },
          title: { type: 'string' },
        },
      } as never,
      replay: 'safe',
      async execute() { return { output: [] } },
    })
    expect(formatToolSignature(tool)).toBe('(images: [{ path?, url?, caption?, alt? }], layout?: "single"|"grid"|"carousel", title?)')
  })

  it('auto-allows allow_once in bypass-permissions and prompts on allow_always-only for both Allow and Deny', async () => {
    const { daemon, cwd, report } = await setup({ profile: profileOf({ antigravityAgent: { mode: 'bypass-permissions' } }) })
    const thread = await daemon.thread(undefined, { cwd })
    const waiting = await daemon.watch<Approval[]>(AGY_WAITING, { scope: thread.id })

    const alwaysOnly = [
      { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
    ]
    const steps = [
      {
        id: 'bypass_once',
        name: 'pane_open',
        acpName: 'mcp_superego_pane_open',
        requirePermission: true,
        arguments: { kind: 'editor', params: { path: 'auto.txt' } },
      },
      {
        id: 'always_only_allow',
        name: 'pane_open',
        acpName: 'mcp_superego_pane_open',
        requirePermission: true,
        permissionOptions: alwaysOnly,
        arguments: { kind: 'editor', params: { path: 'allowed.txt' } },
      },
      {
        id: 'always_only_deny',
        name: 'pane_open',
        acpName: 'mcp_superego_pane_open',
        requirePermission: true,
        permissionOptions: alwaysOnly,
        arguments: { kind: 'editor', params: { path: 'blocked.txt' } },
      },
    ]

    await daemon.call('thread.send', { thread: thread.id, text: `McpSteps ${JSON.stringify(steps)}` })

    // bypass_once auto-allowed; first prompt is always_only_allow, and choosing Allow executes it rather than cancelling.
    const [allowPrompt] = await waiting.until((list) => list.some((a) => a.id === 'always_only_allow'), 'always-only allow prompt')
    expect(allowPrompt!.id).toBe('always_only_allow')
    await daemon.dispatch(AGY_ANSWER, { id: allowPrompt!.id, choice: 'allow' })

    // Second prompt is always_only_deny, and choosing Deny skips execution.
    const [denyPrompt] = await waiting.until((list) => list.some((a) => a.id === 'always_only_deny'), 'always-only deny prompt')
    expect(denyPrompt!.id).toBe('always_only_deny')
    await daemon.dispatch(AGY_ANSWER, { id: denyPrompt!.id, choice: 'deny' })

    await daemon.idle(thread.id)

    const rep = report()
    expect(rep.results.find((r) => r.id === 'bypass_once')?.result?.isError).toBeFalsy()
    expect(rep.results.find((r) => r.id === 'always_only_allow')?.result?.isError).toBeFalsy()
    expect(rep.results.find((r) => r.id === 'always_only_deny')?.denied).toBe(true)

    const info = (await daemon.call<ThreadInfo[]>('thread.list')).find((t) => t.id === thread.id)!
    const paths = (info.panes ?? []).map((p) => (p.params as { path?: string } | undefined)?.path)
    expect(paths).toContain('auto.txt')
    expect(paths).toContain('allowed.txt')
    expect(paths).not.toContain('blocked.txt')
  })
})
