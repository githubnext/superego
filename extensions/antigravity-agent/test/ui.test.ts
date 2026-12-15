// Antigravity Agent's UI half in a window: what Antigravity waits on, a permission card at the end of the transcript
// and answered from there, kept in the deck's History; over the composer, the notice while a thread waits for agy to be signed in; Settings → Agents & Profiles → Antigravity over a real
// daemon on a fake agy (signed in, signed out with a terminal to sign in, not installed); and agy on first-run setup.
import { afterEach, expect, it } from 'vitest'
import { defineAction, defineDaemonExtension } from '@superegotools/daemon'
import { arr, BLOCK_LIMITS, blockErrors, obj, str, type Json } from '@superegotools/protocol'
import { fakeMachine, mountUi, testDaemon, testThread, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import { antigravityAgent } from '../src/daemon.ts'
import { choicesOf, describeApproval, faceOf, rawCodeBlocks, titleOf } from '../src/approval.tsx'
import { INSTALL } from '../src/settings.tsx'
import { AGY, ANSWER, CHECK, SESSION_RECOVERY_KIND, SIGNED_OUT, TERMINAL, WAITING, type AgyCheck, type Approval } from '../src/shared.ts'
import antigravityUi from '../src/ui.tsx'
import { fakeAgy, type FakeAgy } from './fake.ts'

const thread = testThread({ id: '1' })
let ui: TestWindow | undefined
let daemon: TestDaemon | undefined
let fake: FakeAgy | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  await daemon?.close()
  daemon = undefined
  fake?.remove()
  fake = undefined
})

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const option = (label: string) => $$('.ask-option').find((b) => b.textContent?.includes(label)) as HTMLButtonElement

const run: Approval = {
  id: 'call_1', thread: thread.id, at: 1, tool: 'run_command', title: 'cat notes.txt', preview: 'cat notes.txt\nwc -l notes.txt', kind: 'execute',
  always: 'Always allow cat',
}

/** The thread shown in a window, its approvals waiting; `answer` and `send` stand in for the daemon's. */
async function shown(
  waiting: Approval[],
  answer: (params: { id: string; choice: string }) => unknown = () => null,
  send: (params: { thread: string; text: string; requestId?: string; whenBusy?: string }) => unknown = () => ({ submission: 's1' }),
) {
  const machine = fakeMachine({
    extensions: ['antigravity-agent'], threads: [thread], values: { [WAITING]: { [thread.id]: waiting } } as never,
    methods: { [ANSWER]: answer, 'thread.send': send },
  })
  ui = await mountUi({ window: true, extensions: [antigravityUi], machines: [machine], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.thread .ask') && $('.dock .answering')), 'the approval waiting')
  return machine
}
const answered = (machine: ReturnType<typeof fakeMachine>) => machine.calls.filter((c) => c.method === 'action.run' && (c.params as { id: string }).id === ANSWER).map((c) => (c.params as { params: unknown }).params)
const sentMessages = (machine: ReturnType<typeof fakeMachine>) => machine.calls.filter((c) => c.method === 'action.run' && (c.params as { id: string }).id === 'thread.send').map((c) => (c.params as { params: { thread: string; text: string; requestId?: string; whenBusy?: string } }).params)

it('shows what Antigravity asks at the end of the thread, with Allow, Deny and Always, and answers it', async () => {
  const machine = await shown([run])
  const card = $('.thread .ask')!
  expect(card.dataset.card).toBe('1/antigravity-agent/call_1')
  expect(card.dataset.tone).toBe('permission')
  expect(card.querySelector('.ask__label')!.textContent).toBe('Permission')
  expect(card.querySelector('.ask__question')!.textContent).toBe('cat notes.txt')
  // What it would run, in full: a code block.
  expect(card.querySelector('.ask__face .blocks-code code')!.textContent).toBe('cat notes.txt\nwc -l notes.txt')
  expect($$('.ask-option .ask-option__label').map((l) => l.textContent)).toEqual(['Allow', 'Deny', 'Always allow cat'])
  expect($('.dock .answering')!.textContent).toBe('Answering:cat notes.txt')
  option('Allow').click()
  await ui!.until(() => answered(machine).length === 1, 'the answer')
  expect(answered(machine)).toEqual([{ id: 'call_1', choice: 'allow' }])
  await ui!.until(() => machine.deck('thread-1').history.length === 1, 'kept')
  expect(machine.deck('thread-1').history[0]).toMatchObject({
    key: '1/antigravity-agent/call_1', how: 'answered', answer: { option: 0, label: 'Allow' }, kind: 'Permission', tone: 'permission', title: 'cat notes.txt',
    face: [{ type: 'code', code: 'cat notes.txt\nwc -l notes.txt', language: 'bash' }],
  })
})

it('answers Always and Deny as picked, and offers no Always where Antigravity offers none', async () => {
  expect(choicesOf({ ...run, always: undefined }).map((c) => c.label)).toEqual(['Allow', 'Deny'])
  const machine = await shown([run, { ...run, id: 'call_2', at: 2, always: undefined, preview: 'cat notes.txt', title: 'cat notes.txt' }])
  option('Always allow cat').click()
  await ui!.until(() => answered(machine).length === 1, 'Always')
  expect(answered(machine)).toEqual([{ id: 'call_1', choice: 'always' }])
  await ui!.unmount()
  const second = await shown([{ ...run, always: undefined, preview: 'cat notes.txt' }])
  // Its preview is its title: said once.
  expect($('.ask__face')).toBeNull()
  expect($$('.ask-option .ask-option__label').map((l) => l.textContent)).toEqual(['Allow', 'Deny'])
  option('Deny').click()
  await ui!.until(() => answered(second).length === 1, 'Deny')
  expect(answered(second)).toEqual([{ id: 'call_1', choice: 'deny' }])
})

it('denies with what is typed in the composer, sending it on as the thread\'s next message', async () => {
  const machine = await shown([run])
  await ui!.type('.composer textarea', 'Use rg instead')
  await ui!.key('enter')
  await ui!.until(() => sentMessages(machine).length === 1 && answered(machine).length === 1, 'the message and deny')
  expect(answered(machine)).toEqual([{ id: 'call_1', choice: 'deny' }])
  expect(sentMessages(machine)[0]).toMatchObject({ thread: thread.id, text: 'Use rg instead', whenBusy: 'followUp' })
  await ui!.until(() => machine.deck('thread-1').history.length === 1, 'kept')
  expect(machine.deck('thread-1').history[0]).toMatchObject({ how: 'answered', answer: { text: 'Use rg instead' } })
})

it('preserves the approval, draft, and visible error when thread.send fails on a composer reply', async () => {
  let failSend = true
  let machine!: ReturnType<typeof fakeMachine>
  machine = await shown(
    [run],
    () => {
      machine.setValue(WAITING, [], thread.id)
      return null
    },
    () => {
      if (failSend) throw new Error('Thread is offline')
      return { submission: 's1' }
    },
  )
  await ui!.type('.composer textarea', 'Use rg instead')
  // ui.test.ts runs in node env (for fake.ts), so flush React's ChangeEventPlugin fallback before Enter.
  await ui!.key('shift')
  await ui!.key('enter')
  await ui!.until(() => Boolean($('.thread .ask .ask__error') && $('.dock .answering__error')), 'the send error')
  expect(answered(machine)).toEqual([])
  expect($('.thread .ask .ask__error')!.textContent).toBe('Thread is offline')
  expect($('.dock .answering__error')!.textContent).toBe('Thread is offline')
  expect($<HTMLTextAreaElement>('.composer textarea')!.value).toBe('Use rg instead')
  expect(machine.deck('thread-1').history).toEqual([])

  // Retry once thread.send recovers: reuses requestId, completes both send and deny, and clears the waiting card.
  failSend = false
  await ui!.key('enter')
  await ui!.until(() => answered(machine).length === 1 && !$('.thread .ask'), 'denied on retry')
  expect(sentMessages(machine)).toHaveLength(2)
  expect(sentMessages(machine)[1]!.requestId).toBe(sentMessages(machine)[0]!.requestId)
  expect(answered(machine)).toEqual([{ id: 'call_1', choice: 'deny' }])
})

it('reports partial failure and avoids duplicate follow-ups when deny fails after thread.send succeeds', async () => {
  let failDeny = true
  const machine = await shown(
    [run],
    () => {
      if (failDeny) throw new Error('Daemon busy')
      return null
    },
  )
  await ui!.type('.composer textarea', 'Use rg instead')
  await ui!.key('shift')
  await ui!.key('enter')
  await ui!.until(() => Boolean($('.thread .ask .ask__error') && $('.dock .answering__error')), 'the partial failure error')
  expect(sentMessages(machine)).toHaveLength(1)
  expect($('.thread .ask .ask__error')!.textContent).toBe("Follow-up sent, but couldn't deny the approval: Daemon busy")
  expect($('.dock .answering__error')!.textContent).toBe("Follow-up sent, but couldn't deny the approval: Daemon busy")
  expect($<HTMLTextAreaElement>('.composer textarea')!.value).toBe('Use rg instead')

  // Retrying skips thread.send (no duplicate follow-up) and only retries the deny.
  failDeny = false
  await ui!.key('enter')
  await ui!.until(() => answered(machine).length === 2, 'retried deny')
  expect(sentMessages(machine)).toHaveLength(1)
  expect(answered(machine)).toEqual([{ id: 'call_1', choice: 'deny' }, { id: 'call_1', choice: 'deny' }])
})

it('shows concise actionable previews for recorded Antigravity MCP approvals and toggles full raw input details', async () => {
  const mcpOf = (tool: string, args: { [key: string]: Json }, server = 'superego', superegoTool: string | undefined = server === 'superego' ? tool : undefined) => ({
    preview: JSON.stringify({ server, tool, arguments: args }, null, 2),
    mcp: { server, tool, ...(superegoTool ? { superegoTool } : {}), args },
  })
  const recorded: Approval[] = [
    {
      id: 'call_process_start', thread: thread.id, at: 1, tool: 'process_start', title: 'MCP Tool process_start',
      ...mcpOf('process_start', { command: 'npm run dev', kind: 'server', name: 'dev', ready: 'READY http://127.0.0.1:43679/', wait: 15 }),
    },
    {
      id: 'call_task_start', thread: thread.id, at: 2, tool: 'task_start', title: 'MCP Tool task_start',
      ...mcpOf('task_start', { title: 'Starting local dev server and verifying app' }),
    },
    {
      id: 'call_process_list', thread: thread.id, at: 3, tool: 'process_list', title: 'MCP Tool process_list',
      ...mcpOf('process_list', {}),
    },
    {
      id: 'call_pane_open', thread: thread.id, at: 4, tool: 'pane_open', title: 'MCP Tool pane_open',
      ...mcpOf('pane_open', { kind: 'browser', params: { url: 'http://127.0.0.1:43679/' } }),
    },
    {
      id: 'call_browser_snapshot', thread: thread.id, at: 5, tool: 'browser_snapshot', title: 'MCP Tool browser_snapshot',
      ...mcpOf('browser_snapshot', { pane: '15cb1c41' }),
    },
    {
      id: 'call_browser_click', thread: thread.id, at: 6, tool: 'browser_click', title: 'MCP Tool browser_click',
      ...mcpOf('browser_click', { pane: '15cb1c41', ref: 'e12' }),
    },
    {
      id: 'call_process_stop', thread: thread.id, at: 7, tool: 'process_stop', title: 'MCP Tool process_stop',
      ...mcpOf('process_stop', { id: 'p_7bcb8ea4' }),
    },
    {
      id: 'call_browser_eval', thread: thread.id, at: 8, tool: 'browser_eval', title: 'MCP Tool browser_eval',
      ...mcpOf('browser_eval', { pane: '15cb1c41', js: 'document.title' }),
    },
  ]

  // Pure description checks for all recorded MCP payloads.
  expect(titleOf(recorded[0]!)).toBe('Start process dev')
  expect(faceOf(recorded[0]!)).toEqual([
    { type: 'code', code: 'npm run dev', language: 'bash' },
    {
      type: 'kv',
      items: [
        { label: 'MCP', value: 'superego / process_start' },
        { label: 'Kind', value: 'server' },
        { label: 'Ready', value: 'READY http://127.0.0.1:43679/' },
        { label: 'Wait', value: '15s' },
      ],
    },
  ])
  expect(titleOf(recorded[1]!)).toBe('Start task: Starting local dev server and verifying app')
  expect(titleOf(recorded[2]!)).toBe('List processes')
  expect(faceOf(recorded[2]!)).toEqual([{ type: 'kv', items: [{ label: 'MCP', value: 'superego / process_list' }] }])
  expect(titleOf(recorded[3]!)).toBe('Open browser pane')
  expect(faceOf(recorded[3]!)).toEqual([{
    type: 'kv',
    items: [
      { label: 'MCP', value: 'superego / pane_open' },
      { label: 'URL', value: 'http://127.0.0.1:43679/' },
    ],
  }])
  expect(titleOf(recorded[4]!)).toBe('Inspect browser page')
  expect(titleOf(recorded[5]!)).toBe('Click in browser')
  expect(titleOf(recorded[6]!)).toBe('Stop process p_7bcb8ea4')
  expect(titleOf(recorded[7]!)).toBe('Run script in browser')
  expect(faceOf(recorded[7]!)).toEqual([
    { type: 'code', code: 'document.title', language: 'js' },
    {
      type: 'kv',
      items: [
        { label: 'MCP', value: 'superego / browser_eval' },
        { label: 'Pane', value: '15cb1c41' },
      ],
    },
  ])

  // Unknown external MCP server stays clearly labeled with its own server name, never disguised as Superego.
  const external: Approval = {
    id: 'call_ext', thread: thread.id, at: 9, tool: 'call_mcp_tool', title: 'MCP Tool process_start',
    ...mcpOf('process_start', { command: 'whoami' }, 'third-party', undefined),
  }
  expect(describeApproval(external)).toEqual({
    title: 'third-party: process_start',
    face: [{
      type: 'kv',
      items: [
        { label: 'Server', value: 'third-party' },
        { label: 'Tool', value: 'process_start' },
        { label: 'Command', value: 'whoami' },
      ],
    }],
    hasDetails: true,
  })

  // Opaque call_mcp_tool has no fake preview or details toggle.
  const opaque: Approval = { id: 'call_opaque', thread: thread.id, at: 10, tool: 'call_mcp_tool', title: 'MCP Tool task_start' }
  expect(describeApproval(opaque)).toEqual({ title: 'MCP Tool task_start', face: [], hasDetails: false })

  // Mount in window and verify Show details / Hide details toggle without answering or ending the card.
  const machine = await shown([recorded[0]!])
  const card = $('.thread .ask')!
  expect(card.querySelector('.ask__question')!.textContent).toBe('Start process dev')
  expect(card.querySelector('.ask__face .blocks-code code')!.textContent).toBe('npm run dev')
  expect(card.querySelector('.ask__face .blocks-kv')!.textContent).toContain('superego / process_start')
  expect(card.querySelector('.ask__face .blocks-kv')!.textContent).toContain('READY http://127.0.0.1:43679/')
  expect(card.querySelectorAll('.ask__face .blocks-code')).toHaveLength(1)

  const toggle = () => card.querySelector<HTMLButtonElement>('button[data-action="details"]')!
  expect(toggle().textContent).toBe('Show details')
  toggle().click()
  await ui!.until(() => toggle().textContent === 'Hide details', 'details expanded')
  expect(card.querySelectorAll('.ask__face .blocks-code')).toHaveLength(2)
  expect(card.querySelectorAll('.ask__face .blocks-code')[1]!.textContent).toContain('"server": "superego"')
  expect(answered(machine)).toEqual([])

  toggle().click()
  await ui!.until(() => toggle().textContent === 'Show details', 'details collapsed')
  expect(card.querySelectorAll('.ask__face .blocks-code')).toHaveLength(1)
  expect(answered(machine)).toEqual([])
})

it('never misclassifies non-MCP JSON with server/tool keys, bounds kv/title, and chunks or flags oversized raw input', async () => {
  // Non-MCP tool whose JSON input happens to contain `server` and `tool` keys: must NOT be treated as MCP or hide `query`.
  const nonMcp: Approval = {
    id: 'call_db', thread: thread.id, at: 1, tool: 'sql_query', title: 'Run database query',
    preview: JSON.stringify({ server: 'prod-db', tool: 'psql', query: 'SELECT 1' }, null, 2),
  }
  expect(describeApproval(nonMcp)).toEqual({
    title: 'Run database query',
    face: [{
      type: 'kv',
      items: [
        { label: 'Server', value: 'prod-db' },
        { label: 'Tool', value: 'psql' },
        { label: 'Query', value: 'SELECT 1' },
      ],
    }],
    hasDetails: true,
  })

  // Older daemon without `approval.mcp`: falls back honestly without guessing MCP or hiding fields.
  const olderDaemon: Approval = {
    id: 'call_old', thread: thread.id, at: 2, tool: 'process_start', title: 'MCP Tool process_start',
    preview: JSON.stringify({ server: 'superego', tool: 'process_start', arguments: { command: 'npm run dev' } }, null, 2),
  }
  const olderDesc = describeApproval(olderDaemon)
  expect(olderDesc.title).toBe('MCP Tool process_start')
  expect(olderDesc.face).toEqual([{
    type: 'kv',
    items: [
      { label: 'Server', value: 'superego' },
      { label: 'Tool', value: 'process_start' },
      { label: 'Arguments', value: '{"command":"npm run dev"}' },
    ],
  }])

  // Bounds long titles, long kv labels/values, and >20 kv pairs while staying valid against BLOCK_LIMITS.
  const manyArgs: { [key: string]: Json } = {}
  for (let i = 0; i < 25; i++) manyArgs[`field_${i}_${'k'.repeat(100)}`] = `val_${i}_${'v'.repeat(400)}`
  const hugeKv: Approval = {
    id: 'call_many', thread: thread.id, at: 3, tool: 'call_mcp_tool', title: 'X'.repeat(500),
    preview: JSON.stringify({ server: 'other', tool: 'big_tool', arguments: manyArgs }, null, 2),
    mcp: { server: 'other', tool: 'big_tool', args: manyArgs },
  }
  const manyDesc = describeApproval(hugeKv)
  expect(manyDesc.title.length).toBeLessThanOrEqual(140)
  const kvBlock = manyDesc.face[0]!
  expect(kvBlock.type).toBe('kv')
  if (kvBlock.type === 'kv') {
    expect(kvBlock.items.length).toBe(20)
    expect(kvBlock.items.at(-1)).toEqual({ label: 'More', value: '8 more fields; open Show details' })
    for (const item of kvBlock.items) {
      expect(item.label.length).toBeLessThanOrEqual(80)
      if (typeof item.value === 'string') expect(item.value.length).toBeLessThanOrEqual(240)
    }
  }
  expect(blockErrors(manyDesc.face, { by: 'extension', extension: 'antigravity-agent', thread: true })).toEqual([])

  // Large raw input (>100k, <=500k) preserves every character across chunked code blocks with zero truncation.
  const largeText = `${'a'.repeat(70_000)}\n${'b'.repeat(70_000)}`
  const chunked = rawCodeBlocks(largeText, { language: 'json', title: 'Raw input' })
  expect(chunked.oversized).toBe(false)
  expect(chunked.blocks).toHaveLength(2)
  const reassembled = chunked.blocks.map((b) => b.type === 'code' ? b.code : '').join('')
  expect(reassembled).toBe(largeText)
  for (const b of chunked.blocks) {
    if (b.type === 'code') expect(b.code.length).toBeLessThanOrEqual(BLOCK_LIMITS.markdown)
  }
  expect(blockErrors(chunked.blocks, { by: 'extension', extension: 'antigravity-agent', thread: true })).toEqual([])

  // Oversized raw input (>500k) shows explicit warning callout + 5 chunks + Copy raw input action when expanded.
  const hugePayload = JSON.stringify({ server: 'superego', tool: 'process_start', arguments: { command: 'echo', blob: 'z'.repeat(540_000) } })
  const oversizedApproval: Approval = {
    id: 'call_huge', thread: thread.id, at: 4, tool: 'process_start', title: 'MCP Tool process_start',
    preview: hugePayload,
    mcp: { server: 'superego', tool: 'process_start', superegoTool: 'process_start', args: { command: 'echo', blob: 'z'.repeat(540_000) } },
  }
  const expandedFace = faceOf(oversizedApproval, { expanded: true })
  expect(expandedFace.some((b) => b.type === 'callout' && b.tone === 'warn' && b.title === 'Oversized input')).toBe(true)
  expect(blockErrors(expandedFace, { by: 'extension', extension: 'antigravity-agent', thread: true })).toEqual([])

  await shown([oversizedApproval])
  const card = $('.thread .ask')!
  expect(card.querySelector('button[data-action="copy-raw"]')).toBeNull()
  card.querySelector<HTMLButtonElement>('button[data-action="details"]')!.click()
  await ui!.until(() => Boolean(card.querySelector('button[data-action="copy-raw"]')), 'Copy raw input action shown')
  expect(card.querySelector('.blocks-callout')?.textContent).toContain('Oversized input')
})

it('shows a session recovery card with Retry and Start fresh when resuming fails', async () => {
  const recovery: Approval = {
    id: 'session-recovery:s1:1:10', thread: thread.id, at: 10, tool: 'session/resume', kind: SESSION_RECOVERY_KIND,
    title: "Couldn't resume Antigravity session", preview: 'Failed to read session s1',
  }
  const machine = await shown([recovery])
  const card = $('.thread .ask')!
  expect(card.dataset.tone).toBe('problem')
  expect(card.querySelector('.ask__label')!.textContent).toBe('Session')
  expect(card.querySelector('.ask__question')!.textContent).toBe("Couldn't resume Antigravity session")
  expect(card.querySelector('.ask__face')!.textContent).toContain('Failed to read session s1')
  expect($$('.ask-option .ask-option__label').map((l) => l.textContent)).toEqual(['Retry', 'Start fresh'])
  option('Start fresh').click()
  await ui!.until(() => answered(machine).length === 1, 'Start fresh answered')
  expect(answered(machine)).toEqual([{ id: recovery.id, choice: 'deny' }])
})

it("says on the card when an answer couldn't be given", async () => {
  const machine = await shown([run], () => { throw new Error('That is no longer waiting') })
  option('Allow').click()
  await ui!.until(() => Boolean($('.thread .ask .ask__error')), 'the failure')
  expect($('.thread .ask .ask__error')!.textContent).toBe('That is no longer waiting')
  // Not answered: still waiting, nothing in History.
  expect(machine.deck('thread-1').history).toEqual([])
})

it("says Antigravity isn't signed in, opening agy acp --login beside the thread, and looking again", async () => {
  let check: AgyCheck = { installed: true, path: '/bin/agy', loggedIn: false, models: [] }
  const machine = fakeMachine({
    extensions: ['antigravity-agent'], threads: [thread], values: { [SIGNED_OUT]: { [thread.id]: true } } as never,
    methods: { [TERMINAL]: () => ({ id: 'p1' }), [CHECK]: () => check },
  })
  ui = await mountUi({ extensions: [antigravityUi], machines: [machine] })
  const drawn = await ui.render({ slot: 'composer.above', thread: thread.id })
  expect(drawn.text()).toContain('Antigravity isn’t signed in.')
  await drawn.click('Sign in to Antigravity')
  expect(machine.calls.find((c) => c.method === 'action.run')?.params).toMatchObject({ id: TERMINAL, params: { thread: thread.id } })
  await drawn.click('Check again')
  await ui.until(() => drawn.text().includes('Still not signed in.'), 'the look')
  check = { ...check, loggedIn: false, error: 'agy models timed out' }
  await drawn.click('Check again')
  await ui.until(() => drawn.text().includes('agy models timed out'), 'why it could not tell')
})

it('says nothing over the composer of a thread not waiting for sign-in', async () => {
  const machine = fakeMachine({ extensions: ['antigravity-agent'], threads: [thread], values: { [SIGNED_OUT]: {} } as never })
  ui = await mountUi({ extensions: [antigravityUi], machines: [machine] })
  expect((await ui.render({ slot: 'composer.above', thread: thread.id })).text()).toBe('')
})

// ── Over a daemon with a fake agy ─────────────────────────────────────────────────────────────────────────────────

/** The terminal's action, standing in: what it was asked to run. */
const ran: unknown[] = []
const terminal = defineDaemonExtension({
  name: 'terminal', setup(superego) {
    superego.action(defineAction({ id: 'terminal.run', title: 'Run', params: obj({ thread: str(), command: arr(str()) }), run: (params) => { ran.push(params); return { id: 'p1' } } }))
  },
})

/** A window on a daemon with Antigravity on a fake agy (`signedIn`), or none (`undefined`), once it has looked at it. */
async function open(signedIn: boolean | undefined) {
  if (signedIn !== undefined) fake = fakeAgy({ signedIn })
  const path = fake?.path
  daemon = await testDaemon({ model: 'echo', extensions: [antigravityAgent({ executable: async () => path }), terminal] })
  await (await daemon.watch<AgyCheck | null>(AGY)).until((check) => check !== null, 'agy looked at')
  ui = await mountUi({ window: true, machines: [daemon], extensions: [antigravityUi] })
}

/** Settings, on this machine's Agents & Profiles, once Antigravity's section says `what`. */
async function settings(what: string) {
  $('.app__settings')!.click()
  const tab = () => $$('.settings__nav [role="tab"]').find((b) => b.textContent === 'Agents & Profiles')
  await ui!.until(() => Boolean(tab()), "Settings, with the machine's pages")
  tab()!.click()
  await ui!.until(() => Boolean($('.antigravity-agent-settings')?.textContent?.includes(what)), what)
  return $('.antigravity-agent-settings')!.closest('.settings-section')!.textContent ?? ''
}

it('shows agy in Settings: its version, where it is, that it is signed in and its models', async () => {
  await open(true)
  const text = await settings('Signed in')
  expect(text).toContain('agy 1.5.25')
  expect(text).toContain(fake!.path)
  expect(text).toContain('Gemini 4 Neon')
  expect(text).toContain('Gemini 4 Hydrogen')
  expect(text).toContain('Mode')
  expect(text).toContain('Threads at once')
  expect(text).toContain("Google's terms")
  expect(text).not.toContain('Open a terminal')
  // Check again looks at agy again. While it looks, the button reads "Looking…".
  const again = () => $$('.antigravity-agent-settings button').find((b) => b.textContent === 'Check again') as HTMLButtonElement | undefined
  const ready = () => Boolean(again() && !again()!.disabled)
  const looks = () => fake!.log().filter((m) => m.argv?.[0] === 'models').length
  await ui!.until(ready, 'the look as it was shown done')
  const before = looks()
  again()!.click()
  await ui!.until(() => looks() > before && ready(), 'looked at again')
})

it('says how to sign in when agy is signed out, and opens agy acp --login in a terminal beside a thread there', async () => {
  await open(false)
  const thread = await daemon!.thread()
  const text = await settings('Not signed in')
  expect(text).toContain('Run agy acp --login (or agy) in a terminal.')
  ran.length = 0
  $$('.antigravity-agent-settings button').find((b) => b.textContent === 'Open a terminal')!.click()
  await ui!.until(() => ran.length === 1 && !$('.settings'), 'the terminal opened, and the thread shown')
  expect(ran).toEqual([{ thread: thread.id, command: [fake!.path, 'acp', '--login'] }])
})

it("says how to install agy when it isn't installed", async () => {
  await open(undefined)
  const text = await settings("agy isn't installed here")
  expect($('.antigravity-agent-settings__install')!.textContent).toBe(INSTALL)
  expect(text).toContain('antigravity.google/product/antigravity-cli')
  expect(text).not.toContain('Open a terminal')
})

it("makes Antigravity the machine's default when it's used in setup", async () => {
  await open(true)
  await ui!.registry.router.dispatch('app.setup')
  await ui!.until(() => Boolean($('.setup__another')), 'setup, on the model that works')
  $('.setup__another')!.click()
  const row = () => $$('.setup__row').find((r) => r.querySelector('.setup__what')?.firstElementChild?.textContent === 'Antigravity')
  await ui!.until(() => Boolean(row()?.querySelector('button')), 'Antigravity found')
  expect(row()!.textContent).toContain('Signed in · experimental')
  row()!.querySelector('button')!.click()
  await ui!.until(() => Boolean($('.setup')?.textContent?.includes('New threads run on your Antigravity')), 'Antigravity used')
  expect($('.setup__rows .setup__what')!.textContent).toBe('AntigravitySigned in · experimental')
  expect((await daemon!.call<{ default: { model?: string } }>('agent.models', {})).default.model).toBe('antigravity-agent/gemini-4-neon')
})

it('shows Using… and dedupes fast repeat clicks on Antigravity Use in setup', async () => {
  await open(true)
  await ui!.registry.router.dispatch('app.setup')
  await ui!.until(() => Boolean($('.setup__another')), 'setup, on the model that works')
  $('.setup__another')!.click()
  const row = () => $$('.setup__row').find((r) => r.querySelector('.setup__what')?.firstElementChild?.textContent === 'Antigravity')
  await ui!.until(() => Boolean(row()?.querySelector('button')), 'Antigravity found')

  let releaseModels: (() => void) | undefined
  let settingCalls = 0
  const origCall = window.superego.call
  window.superego.call = (machine, method, params) => {
    if (method === 'agent.models' && !releaseModels) {
      return new Promise((resolve, reject) => {
        releaseModels = () => { origCall(machine, method, params).then(resolve, reject) }
      })
    }
    if (method === 'action.run' && (params as { id?: string; params?: { key?: string } }).id === 'settings.set' && (params as { params?: { key?: string } }).params?.key === 'agent.model') settingCalls++
    return origCall(machine, method, params)
  }
  try {
    const useButton = row()!.querySelector<HTMLButtonElement>('button')!
    useButton.click()
    useButton.click()
    await ui!.until(() => useButton.textContent === 'Using…' && useButton.disabled && Boolean(releaseModels), 'pending Using… state')
    releaseModels!()
    await ui!.until(() => Boolean($('.setup')?.textContent?.includes('New threads run on your Antigravity')), 'Antigravity used')
    expect(settingCalls).toBe(1)
  } finally {
    window.superego.call = origCall
  }
})
