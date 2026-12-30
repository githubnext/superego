import { describe, expect, it, vi } from 'vitest'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import { defineTool, section, type Agent, type ToolRegistration } from '@earendil-works/pi-durable'
import {
  applyLoadedTools,
  createMcpToolHost,
  firstSentence,
  mcpCallResult,
  mcpToolList,
  noteReadOnly,
  OFFERED_TOOLS,
  offeredTools,
  PROMPT_SECTIONS,
  renderHostPrompt,
  renderPromptSections,
  runTool,
  type AgentToolRuntime,
} from '../src/agent-tools.ts'

function fakeTool(name: string, description = `${name} does work. More details here.`): ToolRegistration {
  return defineTool({
    name,
    description,
    parameters: { type: 'object', properties: { value: { type: 'string' } } } as never,
    replay: 'safe',
    async execute(args: { value?: string }) {
      return { output: [{ type: 'text', text: args.value ?? name }] }
    },
  })
}

function fakeRuntime(overrides: Partial<AgentToolRuntime> = {}): AgentToolRuntime {
  return {
    taskId: 1,
    conversationId: 42,
    signal: new AbortController().signal,
    registry: {} as never,
    models: {} as never,
    env: async () => ({}),
    now: () => 1_700_000_000_000,
    report: vi.fn(),
    agent: async () => ({ tools: [], deferred: [], sections: [] } as unknown as Agent),
    readSignal: vi.fn(),
    commit: vi.fn(async (change) => { await change({} as never); return undefined as never }),
    getTask: vi.fn(),
    waitForTask: vi.fn(),
    conversation: vi.fn(),
    snapshot: vi.fn(),
    snapshotAsOf: vi.fn(),
    watchDoc: vi.fn(),
    ...overrides,
  } as unknown as AgentToolRuntime
}

describe('offeredTools', () => {
  it('returns offered eager and deferred tools without duplicates, excluding non-offered and absent tools', () => {
    const paneOpen = fakeTool('pane_open')
    const procStart = fakeTool('process_start')
    const browserSnap = fakeTool('browser_snapshot')
    const duplicatePane = fakeTool('pane_open')
    const bash = fakeTool('bash')
    const custom = fakeTool('custom_extension_tool')

    const agent = {
      tools: [paneOpen, bash, custom],
      deferred: [procStart, browserSnap, duplicatePane],
      sections: [],
    } as unknown as Agent

    const offered = offeredTools(agent)
    expect(offered.map((t) => t.name)).toEqual(['pane_open', 'process_start', 'browser_snapshot'])
    expect(offered[0]).toBe(paneOpen)
    // Tools not present on agent (e.g. disabled extensions) are never advertised.
    expect(offered.find((t) => t.name === 'schedule')).toBeUndefined()
    expect(OFFERED_TOOLS.has('schedule')).toBe(true)
  })

  it('includes Lead lane_* and board_* tools only when the thread profile provides them', () => {
    const leadTools = [
      'lane_start', 'lane_send', 'lane_drop_note', 'lane_read', 'lane_dismiss_stall', 'lane_list', 'lane_archive', 'lane_land',
      'board_plan', 'board_ask', 'board_close', 'board_clear',
    ]
    for (const name of leadTools) expect(OFFERED_TOOLS.has(name)).toBe(true)

    const leadAgent = {
      tools: [...leadTools.map((n) => fakeTool(n)), fakeTool('pane_open')],
      deferred: [],
      sections: [],
    } as unknown as Agent
    expect(offeredTools(leadAgent).map((t) => t.name)).toEqual([...leadTools, 'pane_open'])

    const plainAgent = {
      tools: [fakeTool('pane_open')],
      deferred: [],
      sections: [],
    } as unknown as Agent
    expect(offeredTools(plainAgent).map((t) => t.name)).toEqual(['pane_open'])
  })

  it('supports narrowing or extending the allowed set', () => {
    const agent = {
      tools: [fakeTool('pane_open'), fakeTool('lane_start')],
      deferred: [fakeTool('process_start')],
      sections: [],
    } as unknown as Agent
    expect(offeredTools(agent, new Set(['lane_start', 'process_start'])).map((t) => t.name)).toEqual(['lane_start', 'process_start'])
  })
})

describe('lazy prompt rendering and addTools control', () => {
  it('restricts tools and deferred to allowed when includeDeferred is false, including mixed extensions and renderHostPrompt forwarding', async () => {
    const allowed = new Set(['pane_open', 'process_start', 'mixed_portable'])
    const agent = {
      tools: [fakeTool('pane_open')],
      deferred: [fakeTool('process_start'), fakeTool('mixed_portable'), fakeTool('mixed_native'), fakeTool('canvas_draw')],
      sections: [
        section('extensions_to_load', ({ agent: a }) => {
          const loaded = new Set(a.tools.map((t) => t.name))
          const deferred = new Set(a.deferred.map((t) => t.name))
          const exts = [
            { name: 'processes', tools: ['process_start'] },
            { name: 'mixed', tools: ['mixed_portable', 'mixed_native'] },
            { name: 'canvas', tools: ['canvas_draw'] },
          ]
          return exts.filter((e) => !e.tools.some((t) => loaded.has(t)) && e.tools.some((t) => deferred.has(t))).map((e) => e.name).join(',')
        }),
        section('processes', ({ agent: a }) => (a.tools.some((t) => t.name === 'process_start') ? 'Processes guide.' : undefined)),
        section('mixed', ({ agent: a }) => (a.tools.some((t) => t.name === 'mixed_portable' || t.name === 'mixed_native') ? 'Mixed guide.' : undefined)),
        section('canvas', ({ agent: a }) => (a.tools.some((t) => t.name === 'canvas_draw') ? 'Canvas guide.' : undefined)),
      ],
    } as unknown as Agent

    const sections = await renderPromptSections(fakeRuntime(), agent, ctx, {
      sections: ['extensions_to_load', 'processes', 'mixed', 'canvas'],
      includeDeferred: false,
      allowed,
    })
    expect(sections).toEqual(['<extensions_to_load>\nprocesses,mixed\n</extensions_to_load>'])

    const hostPrompt = await renderHostPrompt(fakeRuntime(), agent, [fakeTool('pane_open')], ctx, {
      discovery: 'Use MCP.',
      sections: ['extensions_to_load', 'processes', 'mixed', 'canvas'],
      includeDeferred: false,
      allowed,
    })
    expect(hostPrompt).toContain('<extensions_to_load>\nprocesses,mixed\n</extensions_to_load>')
    expect(hostPrompt).not.toContain('Processes guide.')
  })

  it('surfaces control.addTools on ToolRun', async () => {
    const loader = defineTool({
      name: 'load_extension',
      description: 'Load an extension.',
      parameters: { type: 'object', properties: { name: { type: 'string' } } } as never,
      replay: 'safe',
      async execute() {
        return { output: [{ type: 'text', text: 'Loaded processes.' }], control: { addTools: ['process_start', 'process_stop'] } }
      },
    })
    const res = await runTool(loader, { name: 'processes' }, {
      runtime: fakeRuntime(), callId: 'c-load', signal: new AbortController().signal, context: ctx,
    })
    expect(res).toEqual({
      content: [{ type: 'text', text: 'Loaded processes.' }],
      isError: false,
      addTools: ['process_start', 'process_stop'],
    })
  })

  it('filters api.agent() when runTool is given allowed and persists/renders loaded tools via applyLoadedTools', async () => {
    const paneOpen = fakeTool('pane_open')
    const procStart = fakeTool('process_start')
    const nativeTool = fakeTool('native_only')
    const agent = {
      tools: [paneOpen],
      deferred: [procStart, nativeTool],
      sections: [
        section('processes', ({ agent: a }) => a.tools.some((t) => t.name === 'process_start') ? 'Processes guide.' : undefined),
        section('extensions_to_load', () => 'Should stay excluded.'),
      ],
    } as unknown as Agent
    const state: { modelTools?: { add?: string[]; remove?: string[] } } = { modelTools: { remove: ['process_start', 'other'] } }
    const runtime = fakeRuntime({
      agent: async () => agent,
      commit: vi.fn(async (change) => {
        await change({ doc: async () => state } as never)
        return undefined as never
      }),
    })

    const inspector = defineTool({
      name: 'inspect_agent',
      description: 'Inspect filtered agent.',
      parameters: { type: 'object', properties: {} } as never,
      replay: 'safe',
      async execute(_args, api, callCtx) {
        const seen = await api.agent(callCtx)
        return { output: [{ type: 'text', text: JSON.stringify({ tools: seen.tools.map((t) => t.name), deferred: seen.deferred.map((t) => t.name) }) }] }
      },
    })
    const allowed = new Set(['pane_open', 'process_start'])
    const inspected = await runTool(inspector, {}, {
      runtime, callId: 'c-filter', signal: new AbortController().signal, context: ctx, allowed,
    })
    expect(JSON.parse((inspected.content[0] as { text: string }).text)).toEqual({
      tools: ['pane_open'],
      deferred: ['process_start'],
    })

    const loaded = await applyLoadedTools(runtime, agent, ['process_start', 'native_only'], {
      allowed,
      sections: ['processes', 'extensions_to_load'],
      context: ctx,
    })
    expect(loaded.added.map((t) => t.name)).toEqual(['process_start'])
    expect(loaded.sections).toEqual(['<processes>\nProcesses guide.\n</processes>'])
    expect(state.modelTools).toEqual({ remove: ['other'], add: ['process_start'] })
  })
})

describe('prompt rendering', () => {
  it('renders vendor-specific discovery instructions, tool summaries, extra blocks, and sections including deferred tools', async () => {
    const seenToolNames: string[] = []
    const agent = {
      tools: [fakeTool('pane_open', 'Open a pane beside this thread. Extra sentence ignored.')],
      deferred: [fakeTool('process_start', 'Start a managed process!\nSecond line.')],
      sections: [
        section('processes', ({ agent: a }) => {
          seenToolNames.push(...a.tools.map((t) => t.name))
          return a.tools.some((t) => t.name === 'process_start') ? 'Use process_start for servers.' : undefined
        }),
        section('instructions', () => 'Be concise.', { tag: false }),
        section('markdown', () => 'Use GFM.'),
        section('ignored_section', () => 'Should not appear.'),
      ],
    } as unknown as Agent

    const tools = offeredTools(agent)
    const prompt = await renderHostPrompt(fakeRuntime(), agent, tools, ctx, {
      discovery: 'Call Superego tools directly over the local MCP server.',
      extra: ['<vendor_note>\nExtra block.\n</vendor_note>'],
    })

    expect(prompt).toContain('Call Superego tools directly over the local MCP server.')
    expect(prompt).not.toContain('ToolSearch')
    expect(prompt).not.toContain('mcp__superego__')
    expect(prompt).toContain('- pane_open: Open a pane beside this thread.')
    expect(prompt).toContain('- process_start: Start a managed process!')
    expect(prompt).toContain('<vendor_note>\nExtra block.\n</vendor_note>')
    expect(prompt).toContain('<markdown>\nUse GFM.\n</markdown>')
    expect(prompt).toContain('<processes>\nUse process_start for servers.\n</processes>')
    expect(prompt).toContain('\n\nBe concise.')
    expect(prompt).not.toContain('<instructions>')
    expect(prompt).not.toContain('Should not appear.')
    expect(seenToolNames).toEqual(['pane_open', 'process_start'])
    // Section order follows PROMPT_SECTIONS: markdown before processes before instructions.
    expect(prompt.indexOf('<markdown>')).toBeLessThan(prompt.indexOf('<processes>'))
    expect(prompt.indexOf('<processes>')).toBeLessThan(prompt.indexOf('Be concise.'))
    expect(PROMPT_SECTIONS).toContain('thread_reports')
    expect(PROMPT_SECTIONS.at(-1)).toBe('instructions')
  })

  it('isolates failing sections and runtime.env errors without dropping other sections', async () => {
    const report = vi.fn()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const runtime = fakeRuntime({
        env: async () => { throw new Error('env boom') },
        report,
      })
      const agent = {
        tools: [],
        deferred: [],
        sections: [
          section('markdown', () => { throw new Error('bad section') }),
          section('where', () => 'Running on workbox.'),
        ],
      } as unknown as Agent
      const rendered = await renderPromptSections(runtime, agent, ctx, { label: 'TestAgent' })
      expect(report).toHaveBeenCalledTimes(1)
      expect(errorSpy).toHaveBeenCalledWith('TestAgent: the prompt section markdown failed:', expect.any(Error))
      expect(rendered).toEqual(['<where>\nRunning on workbox.\n</where>'])
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('extracts firstSentence cleanly', () => {
    expect(firstSentence('Hello world. Second sentence.')).toBe('Hello world.')
    expect(firstSentence('Line one\nwith wrap? Next.')).toBe('Line one with wrap?')
    expect(firstSentence('No punctuation here')).toBe('No punctuation here')
  })
})

describe('runTool', () => {
  it('validates arguments (including prepareArguments) and reports validation errors', async () => {
    const tool = defineTool({
      name: 'count_items',
      description: 'Count items.',
      parameters: { type: 'object', properties: { count: { type: 'integer', minimum: 1 } }, required: ['count'] } as any,
      prepareArguments: (raw: unknown) => {
        const args = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
        return {
          ...args,
          ...(typeof args.count === 'string' ? { count: Number(args.count) } : {}),
        }
      },
      replay: 'safe',
      async execute({ count }: { count: number }) {
        return { output: [{ type: 'text', text: `counted ${count}` }] }
      },
    })

    const ok = await runTool(tool, { count: '3' }, {
      runtime: fakeRuntime(), callId: 'c1', signal: new AbortController().signal, context: ctx,
    })
    expect(ok).toEqual({ content: [{ type: 'text', text: 'counted 3' }], isError: false })

    const bad = await runTool(tool, { count: 0 }, {
      runtime: fakeRuntime(), callId: 'c2', signal: new AbortController().signal, context: ctx,
    })
    expect(bad.isError).toBe(true)
    expect(bad.content[0]).toMatchObject({ type: 'text' })
  })

  it('streams output, reports progress details, and preserves details on completion', async () => {
    const seen: unknown[] = []
    const tool = defineTool({
      name: 'progress_tool',
      description: 'Reports progress.',
      parameters: { type: 'object', properties: {} } as never,
      replay: 'safe',
      async execute(_args, api, callCtx) {
        api.output('step 1 ')
        api.output(new TextEncoder().encode('step 2'))
        await api.details({ pct: 50 }, callCtx)
        await api.details({ pct: 100 }, callCtx)
        return {}
      },
    })

    const result = await runTool(tool, {}, {
      runtime: fakeRuntime(),
      callId: 'c3',
      signal: new AbortController().signal,
      context: ctx,
      details: (v) => seen.push(v),
    })
    expect(seen).toEqual([{ pct: 50 }, { pct: 100 }])
    expect(result).toEqual({
      content: [{ type: 'text', text: 'step 1 step 2' }],
      isError: false,
      details: { pct: 100 },
    })
  })

  it('refuses immediately when signal is already aborted without executing the tool', async () => {
    const execute = vi.fn()
    const tool = defineTool({
      name: 'never_run',
      description: 'Should not run.',
      parameters: { type: 'object', properties: {} } as never,
      replay: 'safe',
      execute,
    })
    const ac = new AbortController()
    ac.abort()

    const result = await runTool(tool, {}, {
      runtime: fakeRuntime(), callId: 'c4', signal: ac.signal, context: ctx,
    })
    expect(execute).not.toHaveBeenCalled()
    expect(result).toEqual({ content: [{ type: 'text', text: 'Stopped' }], isError: true })
  })

  it('propagates mid-flight cancellation to execute and preserves reported details', async () => {
    const ac = new AbortController()
    const tool = defineTool({
      name: 'wait_tool',
      description: 'Waits until aborted.',
      parameters: { type: 'object', properties: {} } as never,
      replay: 'safe',
      async execute(_args, api, callCtx) {
        await api.details({ state: 'waiting' }, callCtx)
        await new Promise<never>((_resolve, reject) => {
          callCtx.abortSignal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
        return {}
      },
    })

    const running = runTool(tool, {}, {
      runtime: fakeRuntime(), callId: 'c5', signal: ac.signal, context: ctx,
    })
    await Promise.resolve()
    await Promise.resolve()
    ac.abort()
    const result = await running
    expect(result).toEqual({
      content: [{ type: 'text', text: 'Stopped' }],
      isError: true,
      details: { state: 'waiting' },
    })
  })

  it('refuses unsupported pi-durable APIs (memo, createTask, executeTool, parking)', async () => {
    const mk = (fn: (api: Parameters<ToolRegistration['execute']>[1]) => unknown) => defineTool({
      name: 'bad_api',
      description: 'Calls unsupported API.',
      parameters: { type: 'object', properties: {} } as never,
      replay: 'safe',
      async execute(_args, api) { return (await fn(api)) as never },
    })

    for (const [tool, expected] of [
      [mk((api) => api.memo('k', ctx)), "A memo isn't available to tools in a test thread"],
      [mk((api) => (api.createTask as (...a: unknown[]) => unknown)('t', {}, ctx)), "Starting a task isn't available to tools in a test thread"],
      [mk((api) => api.executeTool('x', {}, ctx)), "Calling another tool isn't available to tools in a test thread"],
      [mk(() => ({ kind: 'park', token: 'x' })), "Parking isn't available to tools in a test thread"],
    ] as const) {
      const res = await runTool(tool, {}, {
        runtime: fakeRuntime(), callId: 'c6', signal: new AbortController().signal, context: ctx, threadLabel: 'a test thread',
      })
      expect(res.isError).toBe(true)
      expect(res.content).toEqual([{ type: 'text', text: expected }])
    }
  })
})

describe('MCP tool listing, result conversion, and host dispatch', () => {
  it('converts tools and results to MCP shapes including images and errors', () => {
    const tools = [fakeTool('pane_open', 'Open a pane.')]
    expect(mcpToolList(tools)).toEqual([{
      name: 'pane_open',
      description: 'Open a pane.',
      inputSchema: expect.objectContaining({ type: 'object' }),
    }])

    expect(mcpCallResult({
      content: [{ type: 'text', text: 'ok' }, { type: 'image', data: 'abc', mimeType: 'image/png' }],
      isError: false,
    })).toEqual({
      content: [{ type: 'text', text: 'ok' }, { type: 'image', data: 'abc', mimeType: 'image/png' }],
    })

    expect(mcpCallResult({
      content: [{ type: 'text', text: 'nope' }],
      isError: true,
    })).toEqual({
      content: [{ type: 'text', text: 'nope' }],
      isError: true,
    })
  })

  it('says which of all the offered tools only read, each from its own extension alone', () => {
    const readOnlyOf = (extension: string) => {
      const tools = [...OFFERED_TOOLS].map((name) => fakeTool(name))
      noteReadOnly(extension, tools)
      return mcpToolList(tools).flatMap((tool) => tool.annotations?.readOnlyHint ? [tool.name] : [])
    }
    expect(readOnlyOf('thread-tools')).toEqual(['thread_list', 'thread_machines'])
    expect(readOnlyOf('processes')).toEqual(['process_list'])
    expect(readOnlyOf('schedules')).toEqual(['schedule_list'])
    for (const other of ['agent-ui', 'browser', 'github', 'images', 'panes', 'tasks', 'lead', 'other']) expect(readOnlyOf(other), other).toEqual([])
  })

  it('dispatches known tools, refuses unknown/disabled tools, and short-circuits aborted calls', async () => {
    const paneOpen = fakeTool('pane_open')
    const run = vi.fn(async (tool: ToolRegistration, args: Record<string, unknown>, callId: string) => ({
      content: [{ type: 'text' as const, text: `${tool.name}:${callId}:${String(args.value ?? '')}` }],
      isError: false,
    }))
    const host = createMcpToolHost([paneOpen], run)

    expect(host.listTools().tools.map((t) => t.name)).toEqual(['pane_open'])

    const ok = await host.callTool('pane_open', { value: 'hi' }, { callId: 'toolu_1', signal: new AbortController().signal })
    expect(ok).toEqual({ content: [{ type: 'text', text: 'pane_open:toolu_1:hi' }] })

    const missing = await host.callTool('process_start', {}, { signal: new AbortController().signal })
    expect(missing).toEqual({ isError: true, content: [{ type: 'text', text: 'No tool process_start here' }] })
    expect(run).toHaveBeenCalledTimes(1)

    const aborted = new AbortController()
    aborted.abort()
    const stopped = await host.callTool('pane_open', {}, { signal: aborted.signal })
    expect(stopped).toEqual({ isError: true, content: [{ type: 'text', text: 'Stopped' }] })
    expect(run).toHaveBeenCalledTimes(1)
  })
})
