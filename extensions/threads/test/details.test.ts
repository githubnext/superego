// @vitest-environment happy-dom
// Thread details (⌘I), Direction C — Compact Utility Rail: summary block, open panes & extension surfaces,
// child & referenced threads, and collapsible Files touched / Tools called / Metadata disclosures.
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import threads from '../src/ui.tsx'
import canvas from '../../canvas/src/ui.tsx'
import processes from '../../processes/src/ui.tsx'
import { leadBoard } from '../../../profiles/lead/board.tsx'
import { BOARD, EMPTY_BOARD } from '../../../profiles/lead/shared.ts'
import { CANVAS, CANVAS_V } from '../../canvas/src/shared.ts'
import { LIST, type ProcessInfo } from '../../processes/src/shared.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const entry = (model: unknown) => ({ id: Math.random().toString(36).slice(2), createdAt: Date.now(), model: [model] })
const watch = (entries: unknown[]) => ({
  'thread.watch': ({ since }: { since?: number }) => since ? new Promise(() => {}) : { value: { entries, status: { state: 'idle' } }, next: 1 },
})

it('renders the compact summary: model, cost pill (omitted for agent threads), machine dot + cwd, and context bar', async () => {
  const main = testThread({
    id: 't1', title: 'Main thread', cwd: '/Users/mikker/dev/gh/superego',
    model: 'gemini-4-neon', provider: 'google', cost: 3.64,
    context: { tokens: 267_000, max: 1_068_000 },
    profile: { name: 'lead', scope: 'user', dir: '/p' },
  })
  const agent = testThread({
    id: 't2', title: 'Claude Agent thread', cwd: '/Users/mikker/app',
    model: 'Claude Opus', provider: 'anthropic', cost: 1.5,
    agent: { kind: 'claude-agent', title: 'Claude Agent', about: 'runs your Claude Code' },
  })
  ui = await mountUi({ extensions: [threads], machines: [fakeMachine({ label: 'This computer', threads: [main, agent], methods: watch([]) })] })

  const drawn = await ui.render({ view: 'threads.details', place: 'beside', thread: main })
  expect(drawn.find('.threads-details__model')?.textContent).toBe('gemini-4-neon')
  expect(drawn.find('.threads-details__cost')?.textContent).toBe('$3.64')
  expect(drawn.find('.threads-details__machine')?.textContent).toBe('This computer')
  expect(drawn.find('.threads-details__cwd')?.textContent).toBe('~/dev/gh/superego')
  expect(drawn.find('.threads-details__context-text')?.textContent).toBe('25% · 267k')
  expect(drawn.find('.threads-details__meter')?.getAttribute('aria-valuenow')).toBe('25')
  // Only text meant to be read/copied has superego-selectable, never the container or clickable rows.
  expect(drawn.find('.threads-details')?.classList.contains('superego-selectable')).toBe(false)
  expect(drawn.find('.threads-details__cwd')?.classList.contains('superego-selectable')).toBe(true)
  await drawn.unmount()

  const agentDrawn = await ui.render({ view: 'threads.details', place: 'beside', thread: agent })
  expect(agentDrawn.find('.threads-details__model')?.textContent).toBe('Claude Opus')
  expect(agentDrawn.find('.threads-details__cost')).toBeNull()
  await agentDrawn.unmount()
})

it("names the thread's profile and whose it is, telling the app's own from the user's of that name", async () => {
  const of = (id: string, scope: 'app' | 'user' | 'project') => testThread({ id, title: id, profile: { name: 'lead', scope, dir: `/${scope}/lead` } })
  const threadsOf = [of('t1', 'app'), of('t2', 'user'), of('t3', 'project')]
  const plain = testThread({ id: 't4', title: 'Plain', profile: null })
  ui = await mountUi({ extensions: [threads], machines: [fakeMachine({ threads: [...threadsOf, plain], methods: watch([]) })] })
  const said: (string | undefined)[] = []
  for (const thread of [...threadsOf, plain]) {
    const drawn = await ui.render({ view: 'threads.details', place: 'beside', thread })
    said.push(drawn.find('.threads-details__profile')?.textContent ?? undefined)
    await drawn.unmount()
  }
  expect(said).toEqual([`lead·${ui.registry.app.name}`, 'lead·User', 'lead·Project', undefined])
})

it('lists child threads and transcript-referenced threads, deduplicated and excluding self', async () => {
  const lead = testThread({ id: 'lead1', title: 'Lead thread', cwd: '/Users/mikker/repo' })
  const child = testThread({ id: 'lane1', title: 'Add Delete project', parent: 'lead1', status: { state: 'done' } })
  const referenced = testThread({ id: 'ref1', title: 'Everyone is building an ADE', status: { state: 'idle' } })
  const remote = testThread({ id: 'rem1', title: 'Remote lane', status: { state: 'working' } })
  const entries = [
    entry({ role: 'assistant', content: [{ type: 'text', text: 'See [ADE](thread:ref1), [self](thread:lead1), [dup](thread:lane1), and [remote](thread:workbox/rem1).' }] }),
  ]
  const local = fakeMachine({
    id: 'local', label: 'This computer', threads: [lead, child, referenced],
    methods: watch(entries),
  })
  const workbox = fakeMachine({ id: 'workbox', label: 'workbox', threads: [remote] })
  ui = await mountUi({ extensions: [threads], machines: [local, workbox] })

  const drawn = await ui.render({ view: 'threads.details', place: 'beside', thread: lead })
  await ui.until(() => drawn.container.querySelectorAll('.threads-details__section a.threads-details__row').length === 3, 'related threads')
  const rows = [...drawn.container.querySelectorAll('.threads-details__section a.threads-details__row')]
  expect(rows.map((r) => r.querySelector('.threads-details__row-label')?.textContent)).toEqual([
    'Add Delete project', 'Everyone is building an ADE', 'Remote lane',
  ])
  expect(rows[2]!.querySelector('.threads-details__row-meta')?.textContent).toBe('workbox')
  await drawn.unmount()
})

it('renders collapsible Files touched (open when <= 5), Tools called (collapsed), and Metadata (collapsed)', async () => {
  const thread = testThread({
    id: 't1', title: 'Work', createdAt: new Date(2025, 11, 5, 10, 0).getTime(),
    profile: { name: 'lead', scope: 'user', dir: '/p' },
  })
  const entries = [
    entry({
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'CHANGELOG.md' } },
        { type: 'toolCall', id: 'c2', name: 'edit', arguments: { path: 'extensions/threads/src/ui.tsx' } },
        { type: 'toolCall', id: 'c3', name: 'bash', arguments: { command: 'pnpm test' } },
      ],
    }),
    entry({ role: 'toolResult', toolCallId: 'c3', isError: true, content: 'failed' }),
  ]
  const machine = fakeMachine({ threads: [thread], methods: watch(entries) })
  ui = await mountUi({ extensions: [threads], machines: [machine] })

  const drawn = await ui.render({ view: 'threads.details', place: 'beside', thread })
  await ui.until(() => drawn.container.querySelectorAll('.threads-details__disclosure').length === 3, 'all three disclosures')
  const [filesEl, toolsEl, metaEl] = [...drawn.container.querySelectorAll<HTMLDetailsElement>('.threads-details__disclosure')]
  expect(filesEl!.open).toBe(true)
  expect(filesEl!.querySelector('.threads-details__disclosure-meta')?.textContent).toBe('2')
  expect([...filesEl!.querySelectorAll('.threads-details__file')].map((f) => f.textContent)).toEqual([
    'CHANGELOG.md', 'extensions/threads/src/ui.tsx',
  ])
  expect(toolsEl!.open).toBe(false)
  expect(toolsEl!.querySelector('.threads-details__disclosure-meta')?.textContent).toBe('3 · 1 failed')
  expect(metaEl!.open).toBe(false)
  expect(metaEl!.querySelector('.threads-details__disclosure-meta')?.textContent).toMatch(/Dec/)
  await drawn.unmount()
})

it('shows Canvas, Processes, and Lead board jump rows in details.section and opens their panes on click', async () => {
  const thread = testThread({ id: 'lead1', title: 'Lead thread' })
  const lane = testThread({ id: 'lane1', title: 'Lane', parent: 'lead1', status: { state: 'working' } })
  const proc: ProcessInfo = {
    id: 'p_1', name: 'dev', owner: { thread: 'lead1' }, cwd: '/tmp', command: 'pnpm dev',
    kind: 'server', grace: 2000, restart: 'never', keep: false, state: 'running', seen: true,
    by: { thread: 'lead1' }, startedAt: Date.now(), run: 1,
  }
  const board = { ...EMPTY_BOARD, activity: { lane1: { tool: 'bash', subject: 'pnpm test', at: Date.now() } } }
  const canvasData = {
    v: CANVAS_V, brief: '', marks: [], rounds: [{ id: 'r1', title: 'Round 1', cards: [], frames: [
      { id: 'r1a', letter: 'a', label: 'A', url: '', viewport: { width: 800, height: 600 }, scheme: 'light' },
      { id: 'r1b', letter: 'b', label: 'B', url: '', viewport: { width: 800, height: 600 }, scheme: 'light' },
    ] }],
  }
  const machine = fakeMachine({
    threads: [thread, lane],
    values: {
      [CANVAS]: { lead1: canvasData },
      [LIST]: { lead1: [proc] },
      [BOARD]: { lead1: board },
    },
    methods: { ...watch([]), 'action.run': () => ({}) },
  })
  ui = await mountUi({ extensions: [threads, canvas, processes, leadBoard()], machines: [machine] })

  const drawn = await ui.render({ view: 'threads.details', place: 'beside', thread })
  await ui.until(() => drawn.container.querySelectorAll('.threads-details__surface-row').length === 3, 'all 3 surface rows')
  const rows = [...drawn.container.querySelectorAll<HTMLButtonElement>('.threads-details__surface-row')]
  const summary = rows.map((r) => [
    r.querySelector('.threads-details__row-label')?.textContent,
    r.querySelector('.threads-details__row-meta')?.textContent,
  ])
  expect(summary).toEqual([
    ['Canvas', '2 frames'],
    ['Processes', '1 live'],
    ['Board', '1 running'],
  ])
  rows[0]!.click()
  rows[1]!.click()
  rows[2]!.click()
  await ui.until(() => machine.calls.filter((c) => c.method === 'action.run').length === 3, 'pane.open dispatched')
  const opened = machine.calls.filter((c) => c.method === 'action.run').map((c) => (c.params as { params: { kind: string } }).params.kind)
  expect(opened).toEqual(['canvas', 'processes', 'lead-board'])
  await drawn.unmount()
})
