// @vitest-environment happy-dom
// The bar under a Browser pane's page, and its card while it's minimized (hand.tsx): what each says of who has the page,
// and that handing back, going on, taking over and answering do only what they say.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WebViewEvent } from '@superegotools/app/ui'
import type { Pane, Status } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import browser from '../src/ui.tsx'
import { HAND_BACK, KEPT, LIVE, TAKEN, type Next } from '../src/control.ts'
import { ANSWER, ASKS, BROWSER, DRIVING } from '../src/shared.ts'

let ui: TestWindow | undefined
beforeEach(() => { globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never })
afterEach(async () => { await ui?.unmount(); ui = undefined })

const url = 'http://localhost:5173/'
const question: Status = { state: 'blocked', kind: 'question', msg: '**Which** colour?' }

/** A thread's Browser pane in a window (`framed`: a browser's), its page's events told by `tell`, what's asked of its machine in `asked`. */
async function open({ status = { state: 'done' }, handBack = async () => 'message' as Next, framed = false, by, at = url }: { status?: Status; handBack?: () => Promise<Next>; framed?: boolean; by?: 'agent'; at?: string } = {}) {
  const pane: Pane = { id: 'p1', kind: BROWSER, params: { url: at }, ...(by ? { by } : {}) }
  const thread = (now: Status) => testThread({ id: 't1', status: now, panes: [pane], facts: { browser: { [DRIVING]: { pane: 'p1', host: 'mac', unseen: true } } } })
  const m = fakeMachine({
    threads: [thread(status)], values: { [LIVE]: { t1: {} }, [TAKEN]: { t1: {} }, [KEPT]: { t1: {} }, [ASKS]: { t1: [] } },
    methods: { [HAND_BACK]: async () => ({ next: await handBack() }), [ANSWER]: () => null, 'thread.send': () => null, 'pane.focus': () => null },
  })
  ui = await mountUi({ extensions: [browser], machines: [m] })
  const ops: unknown[][] = []
  let listener: ((event: WebViewEvent) => void) | undefined
  window.superego.forward = undefined
  window.superego.webView = framed ? undefined : () => new Proxy({} as never, {
    get: (_t, name) => name === 'onEvent' ? (next: typeof listener) => { listener = next } : (...args: unknown[]) => { ops.push([name, ...args]) },
  })
  const drawn = await ui.render({ thread: 't1', pane })
  if (!framed && !by) await vi.waitFor(() => expect(listener).toBeTruthy())
  return {
    m, ops, pane: drawn, tell: (event: WebViewEvent) => act(() => listener!(event)), status: (now: Status) => m.setThreads([thread(now)]),
    bar: () => drawn.find('.browser-hand')?.textContent ?? '',
    asked: () => m.calls.filter((c) => c.method === 'action.run').map((c) => c.params as { id: string; params: unknown }).filter(({ id }) => id !== 'pane.focus').map(({ id, params }) => [id, params]),
    card: () => ui!.render({ slot: 'composer.above', thread: 't1' }),
  }
}
const on = { thread: 't1', pane: 'p1' }
const user: WebViewEvent = { type: 'driving', driving: { by: 'user' } }, agent: WebViewEvent = { type: 'driving', driving: { by: 'agent' } }

it('hands the page back, and only that', async () => {
  const p = await open()
  p.tell(user)
  await vi.waitFor(() => expect(p.bar()).toContain('You’re driving'))
  await p.pane.click('Hand back')
  await vi.waitFor(() => expect(p.asked()).toEqual([[HAND_BACK, on]]))
  p.m.setValue(KEPT, { holds: { p1: { state: 'handedBack' } } }, 't1')
  p.tell({ type: 'driving', driving: null })
  await vi.waitFor(() => expect(p.bar()).toBe('You handed the page backThe agent goes on when you tell it to.Tell it to go on'))
  expect(p.asked()).toHaveLength(1)
  await p.pane.click('Tell it to go on')
  await vi.waitFor(() => expect(p.asked().at(-1)).toEqual(['thread.send', { thread: 't1', text: 'Go on' }]))
})

it('hands it back and goes on: with a message, sent only once the page is known to be back', async () => {
  let done!: (next: Next) => void
  const p = await open({ handBack: () => new Promise((resolve) => { done = resolve }) })
  p.tell(user)
  await vi.waitFor(() => expect(p.bar()).toContain('You’re driving'))
  await p.pane.click('Hand back and continue')
  await vi.waitFor(() => expect(done).toBeTruthy())
  // Under way, nothing's pressed twice, and nothing's sent yet.
  expect((p.pane.find('.browser-hand button') as HTMLButtonElement).disabled).toBe(true)
  expect(p.asked()).toEqual([[HAND_BACK, on]])
  done('message')
  await vi.waitFor(() => expect(p.asked()).toEqual([[HAND_BACK, on], ['thread.send', { thread: 't1', text: 'Go on' }]]))
})

it("doesn't go on when the page isn't known to be back: says why, and can be tried again", async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const p = await open({ handBack: async () => { throw new Error("The app didn't answer in time.") } })
  p.tell(user)
  await vi.waitFor(() => expect(p.bar()).toContain('You’re driving'))
  await p.pane.click('Hand back and continue')
  await vi.waitFor(() => expect(p.pane.find('.browser-hand [role=alert]')?.textContent).toBe("The app didn't answer in time."))
  expect(p.asked()).toEqual([[HAND_BACK, on]])
  expect((p.pane.find('.browser-hand button') as HTMLButtonElement).disabled).toBe(false)
  expect(logged).toHaveBeenCalled()
  logged.mockRestore()
})

it("never answers a question that waits: the user's taken to it", async () => {
  const p = await open({ status: question, handBack: async () => 'question' })
  p.tell(agent)
  // The agent has it still, and waits: its question, as it asked it.
  await vi.waitFor(() => expect(p.bar()).toBe('The agent is waiting for youWhich colour?Take overStop'))
  p.tell(user)
  await vi.waitFor(() => expect(p.bar()).toContain('You’re driving'))
  await p.pane.click('Hand back and continue')
  const focused = () => p.m.calls.some((c) => c.method === 'action.run' && (c.params as { id: string }).id === 'pane.focus')
  await vi.waitFor(() => expect(focused()).toBe(true))
  expect(p.asked()).toEqual([[HAND_BACK, on]])
  // One that came up as the page was handed back, likewise.
  p.m.setValue(KEPT, { holds: { p1: { state: 'handedBack' } } }, 't1')
  p.tell({ type: 'driving', driving: null })
  await vi.waitFor(() => expect(p.bar()).toContain('The agent goes on when you answer it.'))
  await p.pane.click('Tell it to go on')
  expect(p.asked().map(([id]) => id)).not.toContain('thread.send')
})

it("asks whether the agent may use a site, or put files in one, where the page is", async () => {
  const p = await open({ by: 'agent', at: 'https://github.com/', status: { state: 'blocked', kind: 'permission' } })
  expect(p.bar()).toBe('The agent opened a page on github.comOpen page')
  p.m.setValue(ASKS, [{ id: 'a1', thread: 't1', site: 'github.com', pane: 'p1', at: 1 }], 't1')
  await vi.waitFor(() => expect(p.bar()).toBe("Let the agent use github.com?It would act as you there, with your sign-ins.AllowAlways allowDon't allow"))
  await p.pane.click("Don't allow")
  await vi.waitFor(() => expect(p.asked()).toEqual([[ANSWER, { id: 'a1', answer: 'deny' }]]))
  p.m.setValue(ASKS, [], 't1')
  p.m.setValue(KEPT, { refused: ['github.com'] }, 't1')
  await vi.waitFor(() => expect(p.bar()).toBe('The agent can’t use github.comYou didn’t allow it in this thread.Open page'))
  p.m.setValue(ASKS, [{ id: 'a2', thread: 't1', site: 'github.com', pane: 'p1', files: ['/work/a.csv'], at: 1 }], 't1')
  await vi.waitFor(() => expect(p.bar()).toBe("Let the agent upload a.csv to github.com?/work/a.csvAllowDon't allow"))
})

it('says whose the page is elsewhere, never offering to take over what this window has not', async () => {
  const p = await open({ framed: true, status: { state: 'working' } })
  // Framed, the page is this window's own: nothing to say while the agent has none.
  expect(p.pane.find('.browser-hand')).toBeNull()
  expect(p.pane.find('.browser-stage')?.classList.contains('is-framed')).toBe(false)
  p.m.setValue(LIVE, { p1: { host: 'mini', unseen: false } }, 't1')
  await vi.waitFor(() => expect(p.bar()).toBe('The agent is using this page on miniThe page here is a separate one.Stop'))
  p.status(question)
  await vi.waitFor(() => expect(p.bar()).toBe('The agent is waiting for youWhich colour?Stop'))
  // The user's there: handed back from here too. Its app gone, whether it's still theirs isn't known, nor can it be.
  p.m.setValue(LIVE, {}, 't1')
  p.m.setValue(TAKEN, { p1: 'mini' }, 't1')
  p.m.setValue(KEPT, { holds: { p1: { state: 'taken', host: 'mini' } } }, 't1')
  await vi.waitFor(() => expect(p.bar()).toBe('You have the page on miniThe agent can’t use this page until you hand it back.Hand back and continueHand back'))
  p.m.setValue(TAKEN, {}, 't1')
  await vi.waitFor(() => expect(p.bar()).toBe('You may still have this page on miniSuperego isn’t connected there.'))
})

it('minimizes to a card over the composer: the same page, expanded without changing who has it, or taken over', async () => {
  const p = await open({ status: { state: 'working' } })
  p.tell(agent)
  p.m.setValue(LIVE, { p1: { host: 'local', unseen: false, step: { tool: 'browser_click', state: 'working' }, preview: { path: '/a.jpg', mimeType: 'image/jpeg' } } }, 't1')
  const chip = await ui!.render({ slot: 'thread.badge', thread: 't1' })
  expect(chip.find('.browser-unseen-badge')).toBeTruthy()
  const slot = await p.card()
  expect(slot.text()).toBe('')
  await p.pane.click('Minimize the browser')
  await vi.waitFor(() => expect(slot.text()).toBe('Agent is drivingClickingTake over'))
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Expand the browser')
  // Its card says it: not the row's mark too.
  expect(chip.find('.browser-unseen-badge')).toBeNull()
  p.ops.length = 0
  await slot.click('Expand the browser')
  await vi.waitFor(() => expect(slot.text()).toBe(''))
  expect(p.ops.filter(([op]) => op === 'drive')).toEqual([])
  await p.pane.click('Minimize the browser')
  await vi.waitFor(() => expect(slot.text()).toContain('Take over'))
  await slot.click('Take over')
  expect(p.ops.filter(([op]) => op === 'drive')).toEqual([['drive', 'take']])
  await vi.waitFor(() => expect(slot.text()).toBe(''))
  // Drawn anew (its thread shown again), it leaves the keyboard where it is.
  await p.pane.click('Minimize the browser')
  await vi.waitFor(() => expect(slot.find('.browser-mini')).toBeTruthy())
  await slot.unmount()
  const field = document.body.appendChild(document.createElement('input'))
  field.focus()
  const again = await p.card()
  expect(again.find('.browser-mini')).toBeTruthy()
  expect(document.activeElement).toBe(field)
  field.remove()
})
