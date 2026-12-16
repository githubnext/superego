// @vitest-environment happy-dom
// The model in the title bar: its provider's mark, its card, and quiet clickable capability labels.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { summarizeAgentCapabilities, type AgentCapability } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import threads, { modelButtonLabel, modelCard } from '../src/ui.tsx'

let ui: TestWindow
beforeEach(async () => {
  const machine = fakeMachine({
    actions: [{ id: 'antigravity-agent.retryTools', title: 'Retry tools', runs: 'machine', expose: ['ui'] }],
    methods: {
      'thread.watch': () => ({ sub: 's1', value: { entries: [] } }),
      'antigravity-agent.retryTools': () => null,
    },
  })
  ui = await mountUi({ extensions: [threads], machines: [machine] })
})
afterEach(async () => { await ui.unmount() })

const opus = testThread({ id: '1', title: 't', model: 'claude-opus-4-5', provider: 'anthropic', thinking: 'high', cost: 0.4218, modelFrom: 'machine' })

it("says the model, its provider, thinking, whose choice it is and what it's cost", () => {
  expect(modelCard(opus)).toEqual({
    title: 'claude-opus-4-5',
    rows: [['Provider', 'Anthropic'], ['Thinking', 'high'], ['Chosen by', "This machine's settings"], ['Cost', '$0.42']],
  })
  const own = modelCard(testThread({ id: '1', title: 't', model: 'deepseek-v4', provider: 'deepseek', modelFrom: 'thread' }))
  expect(own.rows).toEqual([['Provider', 'deepseek'], ['Thinking', 'off'], ['Chosen by', 'This thread'], ['Cost', '$0.00']])
  const profiled = modelCard(testThread({ ...opus, profile: { name: 'reviewer', scope: 'user', dir: '/p' }, modelFrom: 'profile' }))
  expect(profiled.rows).toContainEqual(['Chosen by', 'Profile reviewer'])
  // How full its context is, when its agent says.
  expect(modelCard(testThread({ ...opus, context: { tokens: 120_000, max: 1_000_000 } })).rows).toContainEqual(['Context', '12% · 120k of 1M'])
  // Before its first turn, nothing to say but that.
  expect(modelCard(testThread({ id: '2', title: 't' }))).toEqual({ title: 'No model yet', rows: [] })
})

it('says what a Claude Agent thread runs on: its model and effort, and that it runs your Claude Code, with no cost', async () => {
  const claude = testThread({
    id: '4', title: 't', model: 'Claude Opus', provider: 'anthropic', thinking: 'high', modelFrom: 'thread',
    agent: { kind: 'claude-agent', title: 'Claude Agent', about: 'runs your Claude Code' }, context: { tokens: 48_000, max: 200_000 },
  })
  expect(modelCard(claude)).toEqual({ title: 'Claude Opus', line: 'high · runs your Claude Code', rows: [['Chosen by', 'This thread'], ['Context', '24% · 48k of 200k']] })
  const drawn = await ui.render({ view: 'threads.model', place: 'header', thread: claude })
  expect(drawn.find('.threads-model svg')?.getAttribute('aria-label')).toBe('Anthropic')
  expect(drawn.find('.threads-model')?.getAttribute('aria-label')).toBe('Claude Opus: show thread details')
  await drawn.unmount()
})

it("shows the provider's mark, not the model's name; a sparkle for a provider without one", async () => {
  const drawn = await ui.render({ view: 'threads.model', place: 'header', thread: opus })
  const button = drawn.find('.threads-model')!
  expect(button.textContent).toBe('')
  expect(button.querySelector('svg')?.getAttribute('aria-label')).toBe('Anthropic')
  expect(button.getAttribute('aria-label')).toBe('claude-opus-4-5: show thread details')
  await drawn.unmount()
  const other = await ui.render({ view: 'threads.model', place: 'header', thread: testThread({ id: '3', title: 't', model: 'deepseek-v4', provider: 'deepseek' }) })
  expect(other.find('.threads-model svg')?.getAttribute('aria-label')).toBe('deepseek')
  expect(other.find('.threads-model svg path')?.getAttribute('d')).not.toBe(drawn.container.querySelector('path')?.getAttribute('d'))
  await other.unmount()
})

it('never marks a healthy agent thread Limited (no false positive on thread.agent truthiness)', async () => {
  const healthyCaps: AgentCapability[] = [
    { id: 'host-tools', label: 'Superego tools', status: 'supported' },
    { id: 'fork', label: 'Thread fork', status: 'supported' },
  ]
  const healthy = testThread({
    id: '5', title: 't', model: 'Gemini 2.5 Pro', provider: 'google', modelFrom: 'thread',
    agent: { kind: 'antigravity-agent', title: 'Antigravity', about: 'runs your Antigravity CLI', capabilities: healthyCaps },
  })
  expect(modelButtonLabel(healthy)).toBeUndefined()
  expect(summarizeAgentCapabilities(healthy.agent?.capabilities)).toEqual({ state: 'healthy', gaps: [] })
  const drawn = await ui.render({ view: 'threads.model', place: 'header', thread: healthy })
  expect(drawn.find('.threads-model--labeled')).toBeNull()
  expect(drawn.find('.threads-model')?.textContent).toBe('')
  await drawn.unmount()
})

it('shows clickable quiet Antigravity · Limited label with reasons and remedies, and dispatches new-thread remedy', async () => {
  const agy = testThread({
    id: '6', title: 't', cwd: '/repo/app', model: 'Gemini 2.5 Pro', provider: 'google', thinking: 'medium', modelFrom: 'thread',
    agent: {
      kind: 'antigravity-agent', title: 'Antigravity', about: 'runs your Antigravity CLI',
      capabilities: [
        {
          id: 'host-tools', label: 'Superego tools', status: 'unsupported',
          reason: "Antigravity can't use Superego tools (browser pane, managed processes, or opening panes) yet.",
          remedy: 'Start a new thread on another agent when you need Superego tools.',
          action: { label: 'New thread in this folder', kind: 'new-thread' },
        },
        {
          id: 'fork', label: 'Thread fork', status: 'unsupported',
          reason: "You can't fork an Antigravity thread.",
          remedy: 'Start a new thread in the same folder to branch off.',
          action: { label: 'New thread in this folder', kind: 'new-thread' },
        },
      ],
    },
  })
  expect(modelButtonLabel(agy)).toBe('Antigravity · Limited')
  const dispatchSpy = vi.spyOn(ui.registry.router, 'dispatch').mockResolvedValue(null)
  const drawn = await ui.render({ view: 'threads.model', place: 'header', thread: agy })
  const button = drawn.find('.threads-model--labeled') as HTMLButtonElement
  expect(button).not.toBeNull()
  expect(button.textContent).toBe('Antigravity · Limited')
  expect(button.getAttribute('data-capability-state')).toBe('limited')

  // Click opens popover with honest reasons, remedies, and deduplicated remedy button.
  await drawn.click('.threads-model--labeled')
  await ui.until(() => Boolean(document.querySelector('.threads-model-popover')), 'capability popover')
  const popover = document.querySelector('.threads-model-popover')!
  expect(popover.textContent).toContain("Antigravity can't use Superego tools")
  expect(popover.textContent).toContain("You can't fork an Antigravity thread.")
  const newThreadButtons = [...popover.querySelectorAll('button')].filter((b) => b.textContent === 'New thread in this folder')
  expect(newThreadButtons).toHaveLength(1)

  newThreadButtons[0]!.click()
  await ui.until(() => dispatchSpy.mock.calls.length > 0, 'thread.draft dispatched')
  expect(dispatchSpy).toHaveBeenCalledWith('thread.draft', { machine: 'local', cwd: '/repo/app' }, expect.objectContaining({ source: 'threads' }))
  dispatchSpy.mockRestore()
  await drawn.unmount()
})

it('opens and closes capability details via keyboard and hides the label once restored', async () => {
  const limited = testThread({
    id: '9', title: 't', cwd: '/repo/app', model: 'Gemini 2.5 Pro', provider: 'google',
    agent: {
      kind: 'antigravity-agent', title: 'Antigravity', about: 'runs your Antigravity CLI',
      capabilities: [{ id: 'fork', label: 'Thread fork', status: 'unsupported', reason: "You can't fork an Antigravity thread." }],
    },
  })
  const drawn = await ui.render({ view: 'threads.model', place: 'header', thread: limited })
  const button = drawn.find('.threads-model--labeled') as HTMLButtonElement
  button.focus()
  button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  button.click()
  await ui.until(() => Boolean(document.querySelector('.threads-model-popover')), 'keyboard popover open')
  expect(document.querySelector('.threads-model-popover')?.textContent).toContain("You can't fork an Antigravity thread.")
  await ui.key('escape')
  await ui.until(() => !document.querySelector('.threads-model-popover'), 'popover closed on Escape')
  await drawn.unmount()

  // Restored: all capabilities supported -> label disappears, back to quiet icon-only button.
  const restored = testThread({
    ...limited,
    agent: { ...limited.agent!, capabilities: [{ id: 'fork', label: 'Thread fork', status: 'supported' }] },
  })
  expect(modelButtonLabel(restored)).toBeUndefined()
  const drawnRestored = await ui.render({ view: 'threads.model', place: 'header', thread: restored })
  expect(drawnRestored.find('.threads-model--labeled')).toBeNull()
  await drawnRestored.unmount()
})

it('shows capability details in the thread details rail only when degraded', async () => {
  const degraded = testThread({
    id: '10', title: 't', cwd: '/repo/app', model: 'Gemini 2.5 Pro', provider: 'google',
    agent: {
      kind: 'antigravity-agent', title: 'Antigravity',
      capabilities: [{ id: 'host-tools', label: 'Superego tools', status: 'unsupported', reason: "Antigravity can't use Superego tools yet." }],
    },
  })
  const drawn = await ui.render({ view: 'threads.details', place: 'beside', thread: degraded })
  expect(drawn.find('.threads-details__capabilities')?.textContent).toContain("Antigravity can't use Superego tools yet.")
  await drawn.unmount()

  const healthy = testThread({
    ...degraded,
    agent: { ...degraded.agent!, capabilities: [{ id: 'host-tools', label: 'Superego tools', status: 'supported' }] },
  })
  const drawnHealthy = await ui.render({ view: 'threads.details', place: 'beside', thread: healthy })
  expect(drawnHealthy.find('.threads-details__capabilities')).toBeNull()
  await drawnHealthy.unmount()
})

it('uses the same capability logic for Claude Agent (fork only, never claiming browser tools are missing)', async () => {
  const claude = testThread({
    id: '7', title: 't', cwd: '/repo/app', model: 'Claude Opus', provider: 'anthropic', thinking: 'high', modelFrom: 'thread',
    agent: {
      kind: 'claude-agent', title: 'Claude Agent', about: 'runs your Claude Code',
      capabilities: [
        { id: 'host-tools', label: 'Superego tools', status: 'supported' },
        {
          id: 'fork', label: 'Thread fork', status: 'unsupported',
          reason: "You can't fork a Claude Agent thread.",
          remedy: 'Start a new thread in the same folder to branch off.',
          action: { label: 'New thread in this folder', kind: 'new-thread' },
        },
      ],
    },
  })
  expect(modelButtonLabel(claude)).toBe('Claude Agent · Limited')
  const drawn = await ui.render({ view: 'threads.model', place: 'header', thread: claude })
  const button = drawn.find('.threads-model--labeled') as HTMLButtonElement
  expect(button.textContent).toBe('Claude Agent · Limited')
  await drawn.click('.threads-model--labeled')
  await ui.until(() => Boolean(document.querySelector('.threads-model-popover')), 'Claude capability popover')
  const popover = document.querySelector('.threads-model-popover')!
  expect(popover.textContent).toContain("You can't fork a Claude Agent thread.")
  expect(popover.textContent).not.toContain('browser')
  await drawn.unmount()
})

it('distinguishes tools-offline from unsupported and offers custom retry action', async () => {
  const offline = testThread({
    id: '8', title: 't', cwd: '/repo/app', model: 'Gemini 2.5 Pro', provider: 'google',
    agent: {
      kind: 'antigravity-agent', title: 'Antigravity', about: 'runs your Antigravity CLI',
      capabilities: [
        {
          id: 'host-tools', label: 'Superego tools', status: 'offline',
          reason: "Superego tools didn't connect.",
          remedy: 'Retry the tool bridge without losing your draft.',
          action: { label: 'Retry tools', kind: 'action', action: 'antigravity-agent.retryTools', params: { thread: '8' } },
        },
      ],
    },
  })
  expect(modelButtonLabel(offline)).toBe('Antigravity · Tools offline')
  const drawn = await ui.render({ view: 'threads.model', place: 'header', thread: offline })
  const button = drawn.find('.threads-model--labeled') as HTMLButtonElement
  expect(button.textContent).toBe('Antigravity · Tools offline')
  expect(button.getAttribute('data-capability-state')).toBe('tools-offline')

  await drawn.click('.threads-model--labeled')
  await ui.until(() => Boolean(document.querySelector('.threads-model-popover')), 'offline popover')
  const popover = document.querySelector('.threads-model-popover')!
  expect(popover.textContent).toContain("Superego tools didn't connect.")
  const retryBtn = [...popover.querySelectorAll('button')].find((b) => b.textContent === 'Retry tools')!
  expect(retryBtn).toBeDefined()

  retryBtn.click()
  await ui.until(() => ui.calls.some((c) => c.method === 'action.run'), 'retry action dispatched')
  expect(ui.calls).toContainEqual(expect.objectContaining({ method: 'action.run', params: expect.objectContaining({ id: 'antigravity-agent.retryTools', params: { thread: '8' } }) }))
  await drawn.unmount()
})

it('passes explicit machine and thread for thread.handoffSibling from both ModelButton popover and DetailsPane', async () => {
  await ui.unmount()
  const local = fakeMachine({ id: 'local', label: 'This computer', methods: { 'thread.watch': () => ({ value: { entries: [] } }) } })
  const remote = fakeMachine({ id: 'workbox', label: 'Workbox', methods: { 'thread.watch': () => ({ value: { entries: [] } }) } })
  ui = await mountUi({ extensions: [threads], machines: [local, remote] })

  const claude = testThread({
    id: '7', title: 'Remote task', cwd: '/remote/app',
    agent: {
      kind: 'claude-agent', title: 'Claude Agent', about: 'runs your Claude Code',
      capabilities: [{
        id: 'fork', label: 'Thread fork', status: 'unsupported',
        reason: "You can't fork a Claude Agent thread.",
        remedy: 'Hand off to a new thread in the same folder instead.',
        action: { label: 'Hand off to new thread', kind: 'action', action: 'thread.handoffSibling', params: { thread: '7' } },
      }],
    },
  })
  const dispatchSpy = vi.spyOn(ui.registry.router, 'dispatch').mockResolvedValue(null)

  const modelDrawn = await ui.render({ view: 'threads.model', place: 'header', machine: 'workbox', thread: claude })
  await modelDrawn.click('.threads-model--labeled')
  await ui.until(() => Boolean(document.querySelector('.threads-model-popover')), 'popover opened')
  const popBtn = [...document.querySelectorAll<HTMLButtonElement>('.threads-model-popover button')].find((b) => b.textContent === 'Hand off to new thread')!
  popBtn.click()
  expect(dispatchSpy).toHaveBeenCalledWith('thread.handoffSibling', { machine: 'workbox', thread: '7' }, expect.objectContaining({ machine: 'workbox', source: 'threads' }))
  await modelDrawn.unmount()

  dispatchSpy.mockClear()
  const detailsDrawn = await ui.render({ view: 'threads.details', place: 'beside', machine: 'workbox', thread: claude })
  const detailsBtn = [...detailsDrawn.container.querySelectorAll('button')].find((b) => b.textContent === 'Hand off to new thread')!
  detailsBtn.click()
  expect(dispatchSpy).toHaveBeenCalledWith('thread.handoffSibling', { machine: 'workbox', thread: '7' }, expect.objectContaining({ machine: 'workbox', source: 'details' }))
  await detailsDrawn.unmount()

  dispatchSpy.mockRestore()
})
