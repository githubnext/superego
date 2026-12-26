// @vitest-environment happy-dom
// The window's blocks: drawn for an agent (pressing answers it) or for an extension (pressing runs its own action, with
// the inputs' values in the params), refused whole where they aren't what their host may draw, and keeping what the
// user typed when new blocks come.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Block, Json, Reply } from '@superegotools/protocol'
import type { MachineEntry } from '../src/shared/bridge.ts'
import { Blocks, type BlocksHost } from '../src/renderer/blocks/blocks.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const machine: MachineEntry = { id: 'm', label: 'm', state: 'connected', features: [], extensions: [] }
let root: Root | undefined
let container: HTMLElement
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; container?.remove() })

async function draw(blocks: Block[], host: BlocksHost) {
  if (!root) {
    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
  }
  await act(async () => root!.render(h(Blocks, { machine, blocks, host })))
}

const button = (label: string, n = 0) => [...container.querySelectorAll('button')].filter((b) => b.textContent === label)[n]!
const press = (label: string, n = 0) => act(async () => { button(label, n).click() })
async function type(input: HTMLInputElement, text: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => { set.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })) })
}

const builds = (run: (action: string, params: Json) => Promise<unknown>): BlocksHost => ({ by: 'extension', extension: 'builds', run })
const queue = (titles: string[]): Block[] => [
  { type: 'text', id: 'reason', label: 'Why' },
  { type: 'list', items: titles.map((title, i) => ({ title, buttons: [{ id: `cancel-${i}`, label: 'Cancel', action: 'builds.cancel', params: { id: String(i) } }] })) },
]

it('draws callouts with their tone, optional title and Markdown', async () => {
  await draw([
    { type: 'callout', text: 'Ready.' },
    { type: 'callout', tone: 'warn', title: 'Offline', text: '**Workbox** is asleep.' },
    { type: 'callout', tone: 'success', text: 'Done.' },
  ], { by: 'agent' })
  expect(container.querySelector('.superego-callout--info')?.textContent).toBe('Ready.')
  const warning = container.querySelector('.superego-callout--warn')!
  expect(warning.querySelector('.blocks-callout__title')?.textContent).toBe('Offline')
  expect(warning.querySelector('strong')?.textContent).toBe('Workbox')
  expect(container.querySelector('.superego-callout--success')?.textContent).toBe('Done.')
})

it("runs an extension's own action from a row, with the inputs' values in its params, and no submit button", async () => {
  const run = vi.fn(async () => null)
  await draw(queue(['npm test', 'npm run build']), builds(run))
  expect(container.textContent).toContain('npm run build')
  expect(button('Submit')).toBeUndefined()
  await type(container.querySelector('input')!, 'flaky')
  await press('Cancel', 1)
  expect(run).toHaveBeenCalledWith('builds.cancel', { id: '1', reason: 'flaky' })
})

it("keeps what the user typed when the view's blocks change, by input id", async () => {
  const run = vi.fn(async () => null)
  await draw(queue(['npm test']), builds(run))
  await type(container.querySelector('input')!, 'flaky')
  await draw(queue(['npm test', 'npm run lint']), builds(run))
  expect(container.querySelector('input')!.value).toBe('flaky')
  await press('Cancel', 1)
  expect(run).toHaveBeenCalledWith('builds.cancel', { id: '1', reason: 'flaky' })
})

it('says why an action failed, in place', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await draw(queue(['npm test']), builds(async () => { throw new Error('No such build') }))
  await press('Cancel')
  expect(container.querySelector('.blocks-error')?.textContent).toBe('No such build')
})

it("refuses blocks whole that aren't what their host may draw, saying why", async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  // Another's action, from an extension's view.
  await draw([{ type: 'markdown', text: 'Queue' }, { type: 'buttons', buttons: [{ id: 'rm', label: 'Remove', action: 'machine.remove' }] }], builds(async () => null))
  expect(container.textContent).toBe('This UI can’t be drawn: blocks[1].buttons[0].action: "machine.remove" isn\'t one of builds\'s actions')
  // An action at all, from an agent's.
  await draw([{ type: 'buttons', buttons: [{ id: 'rm', label: 'Remove', action: 'builds.cancel' }] }], { by: 'agent', reply: async () => null })
  expect(container.textContent).toMatch(/^This UI can’t be drawn: .*an agent's buttons answer/)
  expect(errors).toHaveBeenCalled()
})

it("answers an agent with a row's button", async () => {
  const replies: Reply[] = []
  const agent: BlocksHost = { by: 'agent', reply: async (r) => { replies.push(r) } }
  await draw([{ type: 'list', items: [{ title: 'a', status: 'working', buttons: [{ id: 'stop-a', label: 'Stop' }] }] }], agent)
  expect(container.querySelector('.superego-status--working')).not.toBeNull()
  await press('Stop')
  expect(replies).toEqual([{ button: 'stop-a', values: {} }])
})

const agentReplies = () => {
  const replies: Reply[] = []
  return { replies, host: { by: 'agent', reply: async (r: Reply) => { replies.push(r) } } satisfies BlocksHost }
}
const click = (el: Element) => act(async () => { (el as HTMLElement).click() })
const role = (name: string) => [...container.querySelectorAll(`[role="${name}"]`)]

it('answers with a lone choice’s pick at once, its default too, from buttons or a list', async () => {
  const { replies, host } = agentReplies()
  const options = [{ label: 'Yes', value: 'y' }, { label: 'No', value: 'n' }]
  await draw([{ type: 'choice', id: 'ok', options, default: 'y' }], host)
  expect(button('Yes').getAttribute('aria-pressed')).toBe('true')
  await press('Yes')
  await draw([{ type: 'choice', id: 'ok2', options, style: 'list' }], host)
  expect(role('radio')).toHaveLength(2)
  await click(role('radio')[1]!)
  expect(replies).toEqual([{ button: 'submit', values: { ok: 'y' } }, { button: 'submit', values: { ok2: 'n' } }])
})

it('keeps a choice’s picks for the submit: one (radios), any (checkboxes or toggles), in the order picked', async () => {
  const { replies, host } = agentReplies()
  const options = [{ label: 'X', value: 'x' }, { label: 'Y' }, { label: 'Z', value: 'z' }]
  await draw([
    { type: 'choice', id: 'one', options, style: 'list', default: 'x' },
    { type: 'choice', id: 'any', options, style: 'list', multiple: true },
    { type: 'choice', id: 'some', options, style: 'buttons', multiple: true, default: ['x'] },
  ], host)
  const [radios, checks] = [role('radio'), role('checkbox')]
  expect(radios[0]!.getAttribute('aria-checked')).toBe('true')
  await click(radios[1]!)
  expect(radios[0]!.getAttribute('aria-checked')).toBe('false')
  await click(checks[2]!)
  await click(checks[0]!)
  await click(checks[1]!)
  await click(checks[1]!)
  await press('Z')
  await press('X')
  await press('Submit')
  expect(replies).toEqual([{ button: 'submit', values: { one: 'Y', any: ['z', 'x'], some: ['z'] } }])
})

it('moves a slider by its steps from the keyboard, and answers with the number', async () => {
  const { replies, host } = agentReplies()
  await draw([{ type: 'slider', id: 'n', label: 'How many', min: 0, max: 10, step: 2, default: 4 }], host)
  expect(container.querySelectorAll('.superego-slider__tick')).toHaveLength(6)
  const input = container.querySelector<HTMLInputElement>('input[type="range"]')!
  await act(async () => { input.focus(); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
  expect(container.querySelector('output')!.textContent).toBe('6')
  await press('Submit')
  expect(replies).toEqual([{ button: 'submit', values: { n: 6 } }])
})

const drawBlocks = draw

// An html block's page runs the agent's scripts (or what it copied in) beside the helpers that post for them, so any
// of them can post as `superego.reply`/`send` would, click or none. What it posts is only proposed: the window shows
// it, and only the window's own Send, pressed by the user, sends it.
describe('an html block speaking for the user', () => {
  const page = (id?: string): Block[] => [{ type: 'html', html: '<button>Go</button>', ...(id ? { id } : {}) }]
  const frame = () => container.querySelector('iframe')!
  // happy-dom loads no frame, so it has no window: one of the test's own, which messages say they're from.
  const draw = async (blocks: Block[], host: BlocksHost) => {
    await drawBlocks(blocks, host)
    Object.defineProperty(frame(), 'contentWindow', { configurable: true, value: { postMessage: () => {} } })
  }
  const post = (data: unknown, source: MessageEventSource | null = frame().contentWindow) =>
    act(async () => { window.dispatchEvent(new MessageEvent('message', { data: { superego: true, ...(data as object) }, source })) })
  const proposal = () => container.querySelector('.blocks-proposal')
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 600)))

  it('keeps its room while its page loads, shows it once drawn, and starts at that height when drawn again', async () => {
    const { host } = agentReplies()
    await draw(page(), host)
    expect(frame().classList.contains('is-drawn')).toBe(false)
    await post({ kind: 'resize', height: 236 })
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)))
    expect(frame().style.height).toBe('236px')
    expect(frame().classList.contains('is-drawn')).toBe(true)
    // Drawn again (an answered ask's, in the transcript): at its height from the first frame, hidden until drawn.
    await act(async () => root!.unmount())
    root = undefined
    container.remove()
    await draw(page(), host)
    expect(frame().style.height).toBe('236px')
    expect(frame().classList.contains('is-drawn')).toBe(false)
  })

  it('sends a message only when the user confirms it, after it has shown a moment', async () => {
    const { replies, host } = agentReplies()
    await draw(page(), host)
    await post({ kind: 'send', text: 'Delete everything' })
    expect(replies).toEqual([])
    expect(proposal()?.textContent).toContain('Delete everything')
    // Not at once: Send can't be slipped under a click already on its way.
    expect(button('Send').disabled).toBe(true)
    await press('Send')
    expect(replies).toEqual([])
    await settle()
    await press('Send')
    expect(replies).toEqual([{ text: 'Delete everything', values: {} }])
    expect(proposal()).toBeNull()
  })

  it("answers with a reply's value, as the block's id, once confirmed", async () => {
    const { replies, host } = agentReplies()
    await draw(page('chart'), host)
    await post({ kind: 'reply', value: { picked: [1, 2] } })
    expect(proposal()?.textContent).toContain('{"picked":[1,2]}')
    await settle()
    await press('Send')
    expect(replies).toEqual([{ button: 'chart', values: { chart: { picked: [1, 2] } } }])
  })

  it('waits again for a new proposal, and drops a discarded one', async () => {
    const { replies, host } = agentReplies()
    await draw(page(), host)
    await post({ kind: 'send', text: 'Looks good' })
    await settle()
    // The page swaps what it says just as the user goes to press: Send waits again.
    await post({ kind: 'send', text: 'Push to main' })
    expect(proposal()?.textContent).toContain('Push to main')
    expect(button('Send').disabled).toBe(true)
    await press('Discard')
    expect(proposal()).toBeNull()
    expect(replies).toEqual([])
  })

  it("ignores what isn't the frame's, or isn't a proposal, and an extension's page altogether", async () => {
    const { replies, host } = agentReplies()
    await draw(page(), host)
    await post({ kind: 'send', text: 'from elsewhere' }, window)
    await post({ kind: 'send', text: { toString: () => 'not a string' } })
    await post({ kind: 'send', text: '   ' })
    expect(proposal()).toBeNull()
    const run = vi.fn(async () => null)
    await draw(page(), builds(run))
    await post({ kind: 'send', text: 'Delete everything' })
    await post({ kind: 'reply', value: 1 })
    expect(proposal()).toBeNull()
    expect(replies).toEqual([])
    expect(run).not.toHaveBeenCalled()
  })
})

// Tuning a look: lengths and colours with ↺, Reset all and a hold for the original; a preview their values reach
// live, in place in its page; options as tiles side by side; and an answered tuning drawn compactly.
describe('tuning', () => {
  const TUNE: Block[] = [
    { type: 'preview', id: 'card', html: '<div style="padding:{{pad}};color:{{accent}}">Card</div>' },
    { type: 'length', id: 'pad', label: 'Padding', stops: [{ value: 8, label: 'space-2' }, { value: 16, label: 'space-4' }, { value: 24, label: 'space-5' }], default: 16 },
    { type: 'length', id: 'radius', label: 'Radius', max: 24, default: 12 },
    { type: 'color', id: 'accent', label: 'Accent', swatches: ['--superego-accent', { value: '--superego-machine-1', label: 'teal' }], free: true },
  ]
  // happy-dom loads no frame: a window of the test's own hears what the preview's page is told.
  const posted: { kind?: string; html?: string; vars?: Record<string, string>; preview?: boolean }[] = []
  const drawTune = async (blocks: Block[], host: BlocksHost) => {
    posted.length = 0
    await draw(blocks, host)
    const frame = container.querySelector('iframe')!
    const page = { postMessage: (data: (typeof posted)[number]) => { posted.push(data) } }
    Object.defineProperty(frame, 'contentWindow', { configurable: true, value: page })
    await act(async () => { window.dispatchEvent(new MessageEvent('message', { data: { superego: true, kind: 'ready' }, source: page as unknown as MessageEventSource })) })
  }
  const shown = () => posted.filter((m) => m.kind === 'render' || m.kind === 'update').at(-1)!
  const field = (name: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!
  const ranges = () => [...container.querySelectorAll<HTMLInputElement>('input[type="range"]')]
  const key = (el: HTMLElement, k: string) => act(async () => { el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) })
  const pointer = (el: Element, type: string) => act(async () => { el.dispatchEvent(new PointerEvent(type, { bubbles: true })) })

  it('fills the preview with the inputs as CSS, and puts each change in place without loading it again', async () => {
    const { host } = agentReplies()
    await drawTune(TUNE, host)
    expect(shown()).toMatchObject({ kind: 'render', preview: true, replies: false, html: '<div style="padding:16px;color:var(--superego-accent)">Card</div>' })
    expect(shown().vars).toMatchObject({ '--pad': '16px', '--radius': '12px', '--accent': 'var(--superego-accent)' })
    const frame = container.querySelector('iframe')
    // The slider moves through the stops, the token said beside it.
    await key(ranges()[0]!, 'ArrowRight')
    expect(field('Padding, px').value).toBe('24')
    expect(container.textContent).toContain('space-5')
    expect(shown()).toMatchObject({ kind: 'update', html: '<div style="padding:24px;color:var(--superego-accent)">Card</div>' })
    // The field takes any number, off the stops too; the slider by its step.
    await type(field('Padding, px'), '18')
    expect(shown().vars!['--pad']).toBe('18px')
    await key(ranges()[1]!, 'ArrowLeft')
    expect(field('Radius, px').value).toBe('11')
    expect(container.querySelector('iframe')).toBe(frame)
  })

  it('picks a colour from its swatches or freely, says what it is called, and puts back one value or all', async () => {
    const { replies, host } = agentReplies()
    await drawTune(TUNE, host)
    // Nothing moved yet: Reset all not offered (its room kept, so the card doesn't grow as one moves).
    expect(container.querySelector('.blocks-tune')!.classList.contains('is-idle')).toBe(true)
    await click(container.querySelector('[aria-label="teal"]')!)
    expect(shown().vars!['--accent']).toBe('var(--superego-machine-1)')
    expect(container.querySelector('.blocks-color')!.textContent).toContain('--superego-machine-1 (teal)')
    await type(field('Accent: any colour'), '#c0ffee')
    expect(shown().vars!['--accent']).toBe('#c0ffee')
    await type(field('Radius, px'), '4')
    // ↺ puts one back; Reset all, the rest.
    await click(container.querySelector('[aria-label="Radius: back to 12px"]')!)
    expect(field('Radius, px').value).toBe('12')
    expect(container.querySelector('[aria-label^="Padding: back"]')).toBeNull()
    await press('Reset all')
    expect(shown().vars!['--accent']).toBe('var(--superego-accent)')
    await key(ranges()[0]!, 'ArrowLeft')
    await press('Submit')
    expect(replies).toEqual([{ button: 'submit', values: { pad: '8px', radius: '12px', accent: '--superego-accent' } }])
  })

  it('shows the original while held, and the new values again when let go', async () => {
    const { host } = agentReplies()
    await drawTune(TUNE, host)
    await key(ranges()[0]!, 'ArrowRight')
    const hold = button('Hold for original')
    await pointer(hold, 'pointerdown')
    expect(shown().vars!['--pad']).toBe('16px')
    expect(container.querySelector('.blocks-live.is-original')).not.toBeNull()
    await pointer(hold, 'pointerup')
    expect(shown().vars!['--pad']).toBe('24px')
    await key(hold, ' ')
    expect(shown().vars!['--pad']).toBe('16px')
    await act(async () => { hold.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true })) })
    expect(shown().vars!['--pad']).toBe('24px')
  })

  it('lays options out as tiles with their previews, one borrowing another’s template; a pick answers', async () => {
    const { replies, host } = agentReplies()
    await draw([{ type: 'choice', id: 'look', style: 'side', options: [
      { label: 'Quiet', value: 'quiet', preview: { type: 'preview', id: 'card', html: '<div style="padding:{{pad}}">Card</div>', values: { pad: '8px' } } },
      { label: 'Roomy', value: 'roomy', preview: { type: 'preview', of: 'card', values: { pad: '24px' } } },
    ] }], host)
    expect(container.querySelectorAll('.blocks-tile')).toHaveLength(2)
    expect(container.querySelectorAll('.blocks-tile__look iframe')).toHaveLength(2)
    // As wide as the widest preview's page is drawn for (a page's default where it doesn't say).
    expect(container.querySelector<HTMLElement>('.blocks-choice__side')!.style.getPropertyValue('--drawn')).toBe('240px')
    await click(role('radio')[1]!)
    expect(replies).toEqual([{ button: 'submit', values: { look: 'roomy' } }])
  })

  it('keeps tiles and a row’s pages at the width they’re drawn for', async () => {
    await draw([
      { type: 'choice', id: 'home', style: 'side', options: [
        { label: 'Today', preview: { type: 'html', html: '<p>a</p>', width: 300 } },
        { label: 'Split', preview: { type: 'html', html: '<p>b</p>', width: 320 } },
        { label: 'Neither' },
      ] },
      { type: 'row', blocks: [{ type: 'markdown', text: 'Words' }, { type: 'card', blocks: [{ type: 'html', html: '<p>c</p>', width: 360 }] }] },
    ], agentReplies().host)
    expect(container.querySelector<HTMLElement>('.blocks-choice__side')!.style.getPropertyValue('--drawn')).toBe('320px')
    const row = [...container.querySelector('.blocks-row')!.children] as HTMLElement[]
    expect(row.map((el) => el.classList.contains('blocks-row__page'))).toEqual([false, true])
    expect(row[1]!.style.getPropertyValue('--drawn')).toBe('360px')
  })

  it('draws an answered tuning compactly: the preview at the answer, each value with what it was', async () => {
    await act(async () => root?.unmount())
    root = undefined
    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
    const answer: Reply = { button: 'submit', values: { pad: '24px', radius: '12px', accent: '--superego-machine-1' } }
    await act(async () => root!.render(h(Blocks, { machine, blocks: TUNE, host: { by: 'agent' }, answer })))
    expect(container.querySelectorAll('input')).toHaveLength(0)
    expect(container.querySelector('iframe')).not.toBeNull()
    const values = [...container.querySelectorAll('.blocks-tuned__values > div')].map((row) => row.textContent)
    expect(values).toEqual(['Padding16px (space-4) → 24px (space-5)', 'Radius12px', 'Accent--superego-accent → --superego-machine-1 (teal)'])
  })
})
