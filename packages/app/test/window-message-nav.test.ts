// @vitest-environment happy-dom
// Going through what you wrote from the composer, over a real daemon: ↑ to the messages waiting their turn, then the
// ones you sent, ↓ and esc back; a waiting one taken back to change (e, or Edit in its menu), a sent one forked to
// write again (e, Fork & edit), forked at (f), reused (r, ⏎) or copied; no forking a thread of another kind of agent.
import { afterEach, expect, it } from 'vitest'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import { defineDaemonExtension } from '@superegotools/daemon'
import { MESSAGE_ENTRY, obj, type ThreadInfo } from '@superegotools/protocol'
import { callTool, fakeMachine, mountUi, testDaemon, testThread, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const box = () => $('.composer textarea') as HTMLTextAreaElement
const typed = () => box()?.value
const focused = () => document.activeElement as HTMLElement | null
/** Your sent messages' bubbles, oldest first. */
const sent = () => $$('.transcript .msg--user[data-message-nav]')
const queued = () => $$('.queued-row')
const rightClick = (el: Element) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
const menuItems = () => $$('.superego-menu__item').map((item) => item.querySelector('.superego-menu__text')?.textContent)

let daemon: TestDaemon
let ui: TestWindow
afterEach(async () => { await ui?.unmount(); await daemon?.close() })

/** The id of the entry of thread `id` that is your message `text`. */
async function messageId(id: string, text: string) {
  const { value } = await daemon.call<{ value: { entries: { id: number; kind: string; model?: { role: string; content: unknown }[] }[] } }>('thread.watch', { thread: id })
  return value.entries.find((e) => e.model?.[0]?.role === 'user' && JSON.stringify(e.model[0].content).includes(text))!.id
}

/** A thread you sent `messages` to, each answered, shown with the composer focused. */
async function conversation(...messages: string[]) {
  daemon = await testDaemon({ model: 'echo' })
  const thread = await daemon.thread(undefined, { title: 'Talk' })
  for (const text of messages) await daemon.send(thread, text)
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => sent().length === messages.length, 'the messages shown')
  box().focus()
  return thread
}

it('goes up through your sent messages from the empty composer, newest first, and back down to it; esc goes straight back', async () => {
  await conversation('first ask', 'second ask')
  await ui.key('up')
  expect(focused()).toBe(sent()[1])
  expect(focused()?.hasAttribute('data-reached')).toBe(true)
  expect(focused()?.dataset.keys).toBe('E Fork & edit · F Fork · R Reuse · C Copy · Esc')
  await ui.key('up')
  expect(focused()).toBe(sent()[0])
  // The first: nowhere further up.
  await ui.key('up')
  expect(focused()).toBe(sent()[0])
  await ui.key('down')
  expect(focused()).toBe(sent()[1])
  await ui.key('down')
  expect(focused()).toBe(box())
  await ui.key('up')
  await ui.key('up')
  await ui.key('escape')
  expect(focused()).toBe(box())
})

it('leaves ↑ to the words typed, unless the caret is at their very start', async () => {
  await conversation('only ask')
  await ui.type('.composer textarea', 'half a thought')
  box().setSelectionRange(5, 5)
  await ui.key('up')
  expect(focused()).toBe(box())
  box().setSelectionRange(0, 0)
  await ui.key('up')
  expect(focused()).toBe(sent()[0])
})

it('a sent message reached takes no keys once clicked instead (its words selected), and ⌘C is left to copy them', async () => {
  await conversation('select me')
  sent()[0]!.focus()
  await ui.key('e')
  await ui.key('r')
  await ui.settle()
  expect(typed()).toBe('')
  expect(ui.calls.some((c) => c.method === 'action.run' && c.params.id === 'thread.fork')).toBe(false)
})

it('r or ⏎ on a sent message puts its words in the composer, after what\'s typed, and gives it the keyboard', async () => {
  await conversation('do the thing', 'and the other')
  await ui.key('up')
  await ui.key('r')
  await ui.until(() => typed() === 'and the other', 'its words in the composer')
  expect(focused()).toBe(box())
  box().setSelectionRange(0, 0)
  await ui.key('up')
  await ui.key('up')
  expect(focused()).toBe(sent()[0])
  await ui.key('enter')
  await ui.until(() => typed() === 'and the other\n\ndo the thing', 'after what was there')
})

it('c on a sent message copies its words, and says so under it', async () => {
  await conversation('copy **these** words')
  // Copied as a keypress copies (copy-text.ts): what the page selected for it.
  let copied: string | undefined
  Object.assign(document, { execCommand: () => { copied = document.querySelector<HTMLTextAreaElement>('body > textarea[readonly]')?.value; return true } })
  await ui.key('up')
  await ui.key('c')
  await ui.until(() => sent()[0]!.dataset.keys === 'Copied', 'said')
  expect(copied).toBe('copy **these** words')
  // Still reached: its keys still work.
  expect(focused()).toBe(sent()[0])
  expect(focused()?.hasAttribute('data-reached')).toBe(true)
})

it('e on a sent message forks the thread to just before it, shows the fork, its words in its composer to change and send', async () => {
  const thread = await conversation('first ask', 'second ask')
  await ui.key('up')
  await ui.key('e')
  await ui.until(() => $('.thread__title')?.textContent === 'Talk (fork)', 'the fork shown')
  await ui.until(() => typed() === 'second ask', 'its words in the fork\'s composer')
  expect(focused()).toBe(box())
  const fork = ui.calls.find((c) => c.method === 'action.run' && c.params.id === 'thread.fork')!
  expect(fork.params.params).toEqual({ thread: thread.id, before: await messageId(thread.id, 'second ask') })
  // The fork has the conversation up to the first answer, not the message forked from.
  const forked = (await daemon.call<{ id: string; title: string }[]>('thread.list', {})).find((t) => t.title === 'Talk (fork)')!
  const transcript = await daemon.transcript(forked.id)
  expect(transcript).toContain('first ask')
  expect(transcript).not.toContain('second ask')
  // The original's untouched.
  expect(await daemon.transcript(thread.id)).toContain('second ask')
})

it('Fork & edit and Fork from here in a sent message\'s menu: before it, and at it', async () => {
  const thread = await conversation('first ask', 'second ask')
  rightClick(sent()[0]!.querySelector('.superego-context')!.firstElementChild!)
  await ui.until(() => menuItems().includes('Fork from here'), 'the menu')
  expect(menuItems()).toEqual(['Fork & edit', 'Fork from here', 'Reuse in composer', 'Copy'])
  await ui.window!.click('Fork from here')
  await ui.until(() => $('.thread__title')?.textContent === 'Talk (fork)', 'the fork shown')
  const forks = ui.calls.filter((c) => c.method === 'action.run' && c.params.id === 'thread.fork')
  expect(forks[0]!.params.params).toEqual({ thread: thread.id, at: await messageId(thread.id, 'first ask') })
  // Up to it, with it: the first ask, not the second.
  await ui.until(() => sent().length === 1, 'the fork\'s one message')
  expect(sent()[0]!.textContent).toContain('first ask')
  expect(typed()).toBe('')
  // f from the keyboard, on the newest: up to it, both messages.
  await ui.select({ thread: thread.id })
  await ui.until(() => $('.thread__title')?.textContent === 'Talk' && sent().length === 2, 'the original again')
  box().focus()
  await ui.key('up')
  await ui.key('f')
  await ui.until(() => $('.thread__title')?.textContent === 'Talk (fork)' && sent().length === 2, 'forked at the newest, shown')
  expect(ui.calls.filter((c) => c.method === 'action.run' && c.params.id === 'thread.fork').at(-1)!.params.params).toEqual({ thread: thread.id, at: await messageId(thread.id, 'second ask') })

  // Fork & edit from the menu, on the first: an empty thread, its words in the composer.
  await ui.select({ thread: thread.id })
  await ui.until(() => $('.thread__title')?.textContent === 'Talk' && sent().length === 2, 'the original again')
  rightClick(sent()[0]!.querySelector('.superego-context')!.firstElementChild!)
  await ui.until(() => menuItems().includes('Fork & edit'), 'the menu')
  await ui.window!.click('Fork & edit')
  await ui.until(() => $('.thread__title')?.textContent === 'Talk (fork)' && sent().length === 0, 'the empty fork shown')
  await ui.until(() => typed() === 'first ask', 'its words in the composer')
  expect(ui.calls.filter((c) => c.method === 'action.run' && c.params.id === 'thread.fork').at(-1)!.params.params).toEqual({ thread: thread.id, before: await messageId(thread.id, 'first ask') })
})

it("offers no forking in a thread of another kind of agent (Claude Agent's), or from a daemon that can't", async () => {
  const said = { id: 1, kind: MESSAGE_ENTRY, model: [{ role: 'user', content: [{ type: 'text', text: 'hi there' }] }] }
  const machine = (thread: ThreadInfo, features: string[]) => fakeMachine({
    threads: [thread], features,
    methods: { 'thread.watch': () => ({ sub: 'w1', value: { entries: [said], docs: {} } }), 'profile.ui': () => ({ hash: 'none', entries: [] }) },
  })
  const claude = testThread({ id: 't1', title: 'Claude', agent: { kind: 'claude-agent', title: 'Claude Agent' } })
  ui = await mountUi({ window: true, machines: [machine(claude, ['thread-fork'])], select: { thread: 't1' } })
  await ui.until(() => sent().length === 1, 'the message shown')
  box().focus()
  await ui.key('up')
  expect(focused()).toBe(sent()[0])
  expect(focused()?.dataset.keys).toBe('R Reuse · C Copy · Esc')
  await ui.key('e')
  await ui.key('f')
  rightClick(sent()[0]!.querySelector('.superego-context')!.firstElementChild!)
  await ui.until(() => menuItems().length > 0, 'the menu')
  expect(menuItems()).toEqual(['Reuse in composer', 'Copy'])
  expect(ui.calls.some((c) => c.method === 'action.run' && c.params.id === 'thread.fork')).toBe(false)
  await ui.unmount()

  // A thread of Superego's own agent, from a daemon from before forking: none offered either; from one after, both.
  for (const [features, items] of [[[], ['Reuse in composer', 'Copy']], [['thread-fork'], ['Fork & edit', 'Fork from here', 'Reuse in composer', 'Copy']]] as const) {
    ui = await mountUi({ window: true, machines: [machine(testThread({ id: 't2', title: 'Own' }), [...features])], select: { thread: 't2' } })
    await ui.until(() => sent().length === 1, 'the message shown')
    rightClick(sent()[0]!.querySelector('.superego-context')!.firstElementChild!)
    await ui.until(() => menuItems().length > 0, 'the menu')
    expect(menuItems()).toEqual(items)
    await ui.unmount()
  }
})

// Its agent's `wait` runs until the thread is stopped: what's sent meanwhile waits its turn.
const waiter = defineDaemonExtension({
  name: 'waiter',
  setup(superego) {
    superego.agent(defineExtension({
      name: 'waiter',
      tools: [defineTool({
        name: 'wait', description: 'Waits until stopped.', parameters: obj({}), replay: 'safe',
        async execute(_args, _api, context) {
          while (!context.abortSignal?.aborted) await new Promise((r) => setTimeout(r, 20))
          throw new Error('stopped')
        },
      })],
    }))
  },
})

/** A thread at work on `go`, shown, `waiting` queued behind it, the composer focused. */
async function working(...waiting: string[]) {
  daemon = await testDaemon({ extensions: [waiter], model: [callTool('wait'), callTool('wait')] })
  const thread = await daemon.thread(undefined, { title: 'busy' })
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: thread.id } })
  await daemon.call('thread.send', { thread: thread.id, text: 'go' })
  await ui.until(() => Boolean($('.composer__stop')) && sent().length === 1, 'the agent at work')
  for (const text of waiting) await daemon.call('thread.send', { thread: thread.id, text, whenBusy: 'followUp' })
  await ui.until(() => queued().length === waiting.length, 'waiting')
  box().focus()
  return thread
}

it('goes up through the messages waiting their turn, bottom first, then into the transcript, and back down', async () => {
  await working('one later', 'two later')
  await ui.key('up')
  expect(focused()).toBe(queued()[1])
  expect(queued()[1]!.textContent).toContain('E Edit · Enter Send now · Backspace Take back')
  await ui.key('up')
  expect(focused()).toBe(queued()[0])
  await ui.key('up')
  expect(focused()).toBe(sent()[0])
  await ui.key('down')
  await ui.key('down')
  expect(focused()).toBe(queued()[1])
  await ui.key('down')
  expect(focused()).toBe(box())
})

it('e on a waiting message takes it back into the composer, after what\'s typed, its files too', async () => {
  const thread = await working()
  const plan = { name: 'plan.md', mimeType: 'text/markdown', data: btoa('# plan\n') }
  await daemon.call('thread.send', { thread: thread.id, text: 'change me', whenBusy: 'followUp', attachments: [plan] })
  await daemon.call('thread.send', { thread: thread.id, text: 'keep me', whenBusy: 'followUp' })
  await ui.until(() => queued().length === 2, 'waiting')
  await ui.type('.composer textarea', 'typed first')
  box().setSelectionRange(0, 0)
  await ui.key('up')
  await ui.key('up')
  expect(focused()).toBe(queued()[0])
  await ui.key('e')
  await ui.until(() => typed() === 'typed first\n\nchange me', 'its words after what was typed')
  await ui.until(() => queued().length === 1 && queued()[0]!.textContent!.includes('keep me'), 'taken out of the queue')
  expect($$('.composer__files .attachment').map((a) => a.textContent)).toEqual([expect.stringContaining('plan.md')])
  expect(focused()).toBe(box())
  expect(box().selectionStart).toBe(typed()!.length)

  // Edit in its menu does the same.
  rightClick(queued()[0]!)
  await ui.until(() => menuItems().includes('Edit'), 'the menu')
  expect(menuItems()).toEqual(['Edit', 'Send now', 'Take back'])
  await ui.window!.click('Edit')
  await ui.until(() => typed() === 'typed first\n\nchange me\n\nkeep me', 'the other after it')
  await ui.until(() => queued().length === 0, 'none waiting')
})

it('⌫ takes a waiting message back, ⏎ sends it now; one gone in already as you edit it says so, the composer left as it was', async () => {
  await working('drop me', 'steer me')
  await ui.key('up')
  await ui.key('up')
  await ui.key('backspace')
  await ui.until(() => queued().length === 1 && queued()[0]!.textContent!.includes('steer me'), 'taken back')
  expect(focused()).toBe(box())
  await ui.key('up')
  await ui.key('enter')
  await ui.until(() => queued()[0]?.textContent?.includes('Steers after this step') ?? false, 'a steer now')

  // Gone in while you pressed e: said, nothing put in the composer.
  const router = ui.registry.router
  const dispatch = router.dispatch
  router.dispatch = (async (id: string, params: unknown, options: unknown) => id === 'thread.withdraw' ? { status: 'placed' } : dispatch.call(router, id as never, params as never, options as never)) as typeof dispatch
  await ui.type('.composer textarea', 'mine')
  box().setSelectionRange(0, 0)
  await ui.key('up')
  expect(focused()).toBe(queued()[0])
  await ui.key('e')
  await ui.until(() => /went in already/.test($('.composer__error')?.textContent ?? ''), 'said')
  expect(typed()).toBe('mine')
  expect(queued()).toHaveLength(1)
})
