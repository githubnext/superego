// superego/testing, as an author uses it: a daemon with a scripted model, a window over fakes or that daemon, and the
// cases an extension has to survive: teardown, being set up twice, a helper edited, one profile on two machines, a
// machine gone or older, and a phone.
import { createElement as h } from 'react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { defineDaemonExtension } from '../src/index.ts'
import { defineAction, defineUiExtension, usePlacement, useValue, type ViewProps } from '../src/ui.ts'
import { callTool, daemonMachine, fakeMachine, mountUi, say, testDaemon, testThread, type TestDaemon, type TestWindow } from '../src/testing.ts'

const open: (TestDaemon | TestWindow)[] = []
const keep = <T extends TestDaemon | TestWindow>(it: T) => { open.push(it); return it }
afterEach(async () => {
  for (const it of open.splice(0).reverse()) await ('peer' in it ? it.close() : it.unmount())
})

/** A profile with a tool that queues work per thread, a scoped value of the queue, and a data view of it. */
const PROFILE = {
  'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./queue.ts'] })\n`,
  'label.ts': `export const label = 'first'\n`,
  'queue.ts': `import { defineDaemonExtension, defineExtension, defineTool, obj, str } from 'superego'
import { label } from './label.ts'
export default defineDaemonExtension({
  name: 'queue', version: '1.0.0', api: '^5',
  setup(superego) {
    const queue = superego.scopedValue('queue.items', [])
    superego.method('queue.label', () => label)
    superego.agent(defineExtension({ name: 'queue', tools: [defineTool({
      name: 'enqueue', description: 'Queue work.', parameters: obj({ what: str() }),
      async execute({ what }, api) {
        const thread = superego.threads.of(api.conversationId)
        queue.update(thread, (view) => [{ type: 'list', items: [...(view[0]?.items ?? []), { title: what }] }])
        return { output: [{ type: 'text', text: 'Queued ' + what }] }
      },
    })] }))
    superego.view('queue.list', { title: 'Queue', context: 'thread', fits: ['beside', 'pane'], default: 'beside', value: 'queue.items' })
    globalThis.__queueSetUps = (globalThis.__queueSetUps ?? 0) + 1
    superego.signal.addEventListener('abort', () => { globalThis.__queueTornDown = (globalThis.__queueTornDown ?? 0) + 1 })
  },
})
`,
}
const g = globalThis as { __queueSetUps?: number; __queueTornDown?: number }

describe('a daemon with a scripted model', () => {
  it("runs the profile's tool, publishes the thread's own queue, and tears it down when a helper changes", async () => {
    const daemon = keep(await testDaemon({ profile: PROFILE, model: [callTool('enqueue', { what: 'lint' }), say('Queued it.')] }))
    const thread = await daemon.thread('Queue a lint')
    expect(await daemon.transcript(thread.id)).toContain('Queued it.')
    const queue = await daemon.watch<{ type: 'list'; items: { title: string }[] }[]>('queue.items', { scope: thread.id })
    expect(queue.value).toEqual([{ type: 'list', items: [{ title: 'lint' }] }])
    expect(await daemon.call('queue.label')).toBe('first')
    expect(daemon.extensions.map((e) => e.name)).toContain('queue')
    // A helper edited alone: the profile loads again, its extension torn down and set up anew with the new code.
    const before = { setUps: g.__queueSetUps ?? 0, torn: g.__queueTornDown ?? 0 }
    await daemon.edit('label.ts', `export const label = 'second'\n`)
    await daemon.reload()
    expect(await daemon.call('queue.label')).toBe('second')
    expect(g.__queueTornDown).toBe(before.torn + 1)
    expect(g.__queueSetUps).toBe(before.setUps + 1)
    // The value is the new set-up's: it starts empty.
    await queue.until((view) => view.length === 0, 'the queue to start over')
  })

  it('refuses a second extension of the same name, and keeps the first', async () => {
    const one = defineDaemonExtension({ name: 'twice', setup(superego) { superego.method('twice.which', () => 'first') } })
    const two = defineDaemonExtension({ name: 'twice', setup(superego) { superego.method('twice.which', () => 'second') } })
    await expect(testDaemon({ extensions: [one, two] })).rejects.toThrow(/already set up/)
  })

  it('answers with the echo model, from the folder agents share, to a second client too', async () => {
    const seen = defineDaemonExtension({ name: 'seen', setup(superego) { superego.method('seen.agents', () => superego.agentsDir) } })
    const daemon = await testDaemon({ extensions: [seen], model: 'echo' })
    expect(await daemon.call('seen.agents')).toBe(daemon.agentsDir)
    expect(daemon.app.id).toMatch(/^superego-test-/)
    const thread = await daemon.thread('say this back')
    expect(await daemon.transcript(thread.id)).toContain('say this back')
    // Another window's connection sees the same machine.
    const other = await daemon.connect()
    expect((await other.peer.call<{ id: string }[]>('thread.list', {})).map((t) => t.id)).toEqual([thread.id])
    other.close()
    // Restarted, it still echoes.
    expect(await daemon.restart()).toBe(daemon)
    keep(daemon)
    await daemon.send(thread, 'and this')
    expect(await daemon.transcript(thread.id)).toContain('and this')
  })

  it('keeps threads, state and the handle across a restart, with a new script', async () => {
    const daemon = keep(await testDaemon({ profile: PROFILE, model: [callTool('enqueue', { what: 'lint' }), say('Hello.')] }))
    const thread = await daemon.thread('hi')
    const queue = await daemon.watch<{ items: { title: string }[] }[]>('queue.items', { scope: thread.id })
    const before = daemon.peer
    await daemon.restart({ model: [callTool('enqueue', { what: 'test' }), say('Again.')] })
    // The same handle: its calls and watches reach the new daemon.
    expect(daemon.peer).not.toBe(before)
    expect(daemon.extensions.map((e) => e.name)).toContain('queue')
    await daemon.send(thread.id, 'once more')
    expect(await daemon.transcript(thread.id)).toContain('Again.')
    // Its queue is in memory: the new daemon's starts over.
    await queue.until((view) => view[0]?.items[0]?.title === 'test', 'the new daemon\'s queue')
    expect(queue.seen.map((view) => view[0]?.items.map((i) => i.title))).toEqual([['lint'], undefined, ['test']])
  })

  it("says a thread's tool calls, with their args and results, and its facts", async () => {
    const facts = defineDaemonExtension({ name: 'facts', setup(superego) { superego.facts(({ id }) => ({ seen: id })) } })
    const daemon = keep(await testDaemon({ profile: PROFILE, extensions: [facts], model: [callTool('enqueue', { what: 'lint' }), callTool('nope'), say('Done.')] }))
    const thread = await daemon.thread('Queue a lint')
    expect(await daemon.toolCalls(thread)).toEqual([
      { id: expect.any(String), name: 'enqueue', args: { what: 'lint' }, result: { isError: false, text: 'Queued lint' } },
      { id: expect.any(String), name: 'nope', args: {}, result: { isError: true, text: expect.stringContaining('Tool nope is not available') } },
    ])
    expect(await daemon.facts(thread)).toEqual({ facts: { seen: thread.id } })
    expect(await daemon.facts((await daemon.thread()).id)).toEqual({ facts: { seen: expect.any(String) } })
    await expect(daemon.facts('nothing')).rejects.toThrow(/No thread nothing/)
  })
})

/** A UI half: the queue beside the thread, with a button to clear it, and ⌘⇧Q to show it. */
const cleared: string[] = []
let tornDown = 0
const queueUi = defineUiExtension({
  name: 'queue', version: '1.0.0', api: '^5',
  setup(superego) {
    superego.view('queue.list', {
      title: 'Queue', context: 'thread', fits: ['beside', 'pane'], default: 'beside',
      component: ({ machine, thread }: ViewProps<'thread'>) => {
        const items = useValue<string[]>(machine, 'queue.items', { scope: thread.id })
        if (machine.state !== 'connected') return h('p', null, `${machine.label} is away.`)
        return h('div', null, h('p', null, items?.length ? items.join(', ') : 'Nothing queued.'),
          h('button', { type: 'button', onClick: () => void superego.dispatch('queue.clear', { id: thread.id }, { machine: machine.id }) }, 'Clear'))
      },
    })
    superego.action(defineAction({ id: 'queue.show', title: 'Show the queue', keys: 'mod+shift+q', run: () => { cleared.push('shown') } }))
    superego.signal.addEventListener('abort', () => { tornDown++ })
  },
})

describe('stills of pages', () => {
  const snapper = {
    'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./snap.ts'] })\n`,
    'snap.ts': `import { defineDaemonExtension, defineExtension, defineTool, obj, str } from 'superego'
export default defineDaemonExtension({
  name: 'snap', version: '1.0.0', api: '^5.49',
  setup(superego) {
    superego.agent(defineExtension({ name: 'snap', tools: [defineTool({
      name: 'snap', description: 'A still of a page.', parameters: obj({ url: str() }),
      async execute({ url }, api) {
        const still = await superego.pages.capture(superego.threads.of(api.conversationId), { url, scheme: 'dark' })
        return { output: [{ type: 'text', text: still.width + 'x' + still.height + ' ' + still.url + ' ' + still.data }] }
      },
    })] }))
  },
})
`,
  }

  it("takes one through the test's app, a profile's extension asking; without one, says there's no app", async () => {
    const asked: unknown[] = []
    const daemon = keep(await testDaemon({
      profile: snapper, model: [callTool('snap', { url: 'http://localhost:5173/' }), say('ok')],
      pages: { capture: (thread, request) => { asked.push([typeof thread, request]); return { data: 'iVBO', mimeType: 'image/png', width: request.width, height: request.height, url: request.url } } },
    }))
    const thread = await daemon.thread('snap it')
    expect((await daemon.toolCalls(thread))[0]!.result).toEqual({ isError: false, text: '1280x800 http://localhost:5173/ iVBO' })
    expect(asked).toEqual([['string', { url: 'http://localhost:5173/', width: 1280, height: 800, scheme: 'dark' }]])
    const none = keep(await testDaemon({ profile: snapper, model: [callTool('snap', { url: 'http://localhost:5173/' }), say('ok')] }))
    const other = await none.thread('snap it')
    expect((await none.toolCalls(other))[0]!.result).toMatchObject({ isError: true, text: expect.stringContaining('No Superego app is open') })
  })
})

describe('a window for a UI half', () => {
  it('draws a view from a fake machine, and its button calls the machine', async () => {
    const thread = testThread({ id: 't1' })
    const machine = fakeMachine({
      extensions: ['queue'], threads: [thread], values: { 'queue.items': { t1: ['lint', 'test'], t2: ['other'] } },
      methods: { 'queue.clear': ({ id }: { id: string }) => { cleared.push(id); machine.setValue('queue.items', [], id) } },
    })
    const ui = keep(await mountUi({ extensions: [queueUi], machines: [machine], select: { thread: 't1' } }))
    expect(ui.placed('beside', { thread: 't1' })).toContain('queue.list')
    const beside = await ui.render({ view: 'queue.list', place: 'beside', thread: 't1' })
    expect(beside.text()).toContain('lint, test')
    // Only this thread's scope was asked for.
    expect(machine.calls).toEqual([])
    await beside.click('Clear')
    expect(cleared).toEqual(['t1'])
    expect(beside.text()).toContain('Nothing queued.')
    expect(await ui.press('mod+shift+q')).toBe('queue.show')
  })

  it("tears its extensions down when it's unmounted: their signals abort", async () => {
    const ui = await mountUi({ extensions: [queueUi] })
    const before = tornDown
    await ui.unmount()
    expect(tornDown).toBe(before + 1)
  })

  it("leaves the app's own app.shown out of calls, and versions a fake for each window it's mounted in", async () => {
    const machine = fakeMachine({ extensions: ['queue'], threads: [testThread({ id: 't1' }), testThread({ id: 't2' })] })
    const first = keep(await mountUi({ extensions: [queueUi], machines: [machine], select: { thread: 't1' } }))
    await first.select({ thread: 't2' })
    // The window telling the app which thread it shows isn't a call of the test's.
    expect(first.calls.filter((c) => c.machine === 'app')).toEqual([])
    expect(first.machines[0]!.entry.extensions).toEqual([{ name: 'queue', version: '1.0.0' }])
    await first.unmount()
    open.splice(open.indexOf(first), 1)
    const newer = keep(await mountUi({ extensions: [{ ...queueUi, version: '2.0.0' }], machines: [machine] }))
    expect(newer.machines[0]!.entry.extensions).toEqual([{ name: 'queue', version: '2.0.0' }])
    expect(machine.entry.extensions).toEqual([{ name: 'queue' }])
  })

  it("replaces a profile's UI installed again: the first torn down, nothing drawn twice", async () => {
    const ref = { scope: 'user' as const, name: 'default', dir: '/profiles/default' }
    const thread = testThread({ id: 't1', profile: ref })
    const ui = keep(await mountUi({ machines: [fakeMachine({ threads: [thread], values: { 'queue.items': { t1: ['lint'] } } })], profile: { ref, extensions: [queueUi] } }))
    const before = tornDown
    await ui.installProfile('local', ref, [queueUi])
    expect(tornDown).toBe(before + 1)
    const beside = await ui.render({ place: 'beside', thread: 't1' })
    expect(beside.text().match(/lint/g)).toHaveLength(1)
    // Not in another thread: a profile's UI is its own threads'.
    expect(ui.placed('beside', { thread: 't1' })).toContain('queue.list')
  })

  it("keeps an extension's stores under its name, given bare or already named", async () => {
    const kanban = defineUiExtension({
      name: 'kanban',
      setup(superego) {
        superego.store<string[]>('columns', ['todo'], { persist: true }).set(['todo', 'done'])
        superego.store<boolean>('kanban.folded', false, { persist: true }).set(true)
      },
    })
    const stored = () => Object.keys(localStorage).filter((key) => key.includes('kanban')).sort()
    const bundled = await mountUi({ extensions: [kanban] })
    expect(stored()).toEqual(['superego.kanban.columns', 'superego.kanban.folded'])
    await bundled.unmount()
    // A profile's the same, kept apart for that profile.
    const ref = { scope: 'user' as const, name: 'default', dir: '/profiles/default' }
    keep(await mountUi({ profile: { ref, extensions: [kanban] } }))
    expect(stored()).toHaveLength(2)
    for (const key of stored()) expect(key).toMatch(/^superego\.profile\..+\.kanban\.(columns|folded)$/)
  })

  it("fails on a profile's UI that fails to start, where the window would go on without it", async () => {
    const ref = { scope: 'user' as const, name: 'default', dir: '/profiles/default' }
    const broken = defineUiExtension({ name: 'broken', setup() { throw new Error('no columns') } })
    const errors = console.error
    console.error = () => {}
    try {
      await expect(mountUi({ profile: { ref, extensions: [broken] } })).rejects.toThrow('no columns')
      const ui = keep(await mountUi({ profile: { ref, extensions: [] } }))
      await expect(ui.installProfile('local', ref, [broken])).rejects.toThrow('no columns')
    } finally { console.error = errors }
  })

  it("makes test threads of the window's profile, given none", async () => {
    expect(testThread().profile).toBeUndefined()
    const ui = keep(await mountUi({ profile: { extensions: [queueUi] } }))
    const thread = testThread()
    expect(thread.profile).toEqual({ scope: 'user', name: 'default', dir: '/profiles/default' })
    expect(ui.placed('beside', { thread: thread.id })).toEqual([])
    expect(testThread({ profile: null }).profile).toBeUndefined()
    const other = { scope: 'user' as const, name: 'other', dir: '/profiles/other' }
    expect(testThread({ profile: other }).profile).toBe(other)
    await ui.unmount(); open.pop()
    expect(testThread().profile).toBeUndefined()
  })

  it('clicks what says a text, whatever its role, and says what there is when nothing does', async () => {
    const clicked: string[] = []
    const rows = defineUiExtension({
      name: 'rows', setup(superego) {
        superego.view('rows.list', { title: 'Rows', context: 'thread', fits: ['beside'], default: 'beside', component: () => h('div', null,
          h('div', { role: 'tablist' }, h('div', { role: 'tab', onClick: () => clicked.push('tab') }, 'Builds')),
          h('ul', null, h('li', { onClick: () => clicked.push('row') }, h('strong', null, 'lint'), h('span', null, 'running'))),
          h('div', { role: 'menuitem', 'aria-label': 'Archive', onClick: () => clicked.push('menu') }, '⌫'),
          h('button', { type: 'button', disabled: true }, 'Retry'),
          h('button', { type: 'button', onClick: () => clicked.push('button') }, 'Run (2)'),
        ) })
      },
    })
    const ui = keep(await mountUi({ extensions: [rows], machines: [fakeMachine({ threads: [testThread({ id: 't1' })] })] }))
    const beside = await ui.render({ place: 'beside', thread: 't1' })
    await beside.click('Builds')
    await beside.click('lint')
    await beside.click('Archive')
    await beside.click('Run (2)')
    expect(clicked).toEqual(['tab', 'row', 'menu', 'button'])
    await expect(beside.click('Retry')).rejects.toThrow('"Retry" is disabled')
    await expect(beside.click('Deploy')).rejects.toThrow(/Nothing to click that says "Deploy".*"Builds" \(tab\).*"Archive" \(menuitem\)/)
  })

  it('says a machine is away', async () => {
    const thread = testThread({ id: 't1' })
    const machine = fakeMachine({ extensions: ['queue'], threads: [thread], values: { 'queue.items': { t1: ['old'], t2: ['x'] } } })
    const ui = keep(await mountUi({ extensions: [queueUi], machines: [machine] }))
    const beside = await ui.render({ view: 'queue.list', place: 'beside', thread: 't1' })
    expect(beside.text()).toContain('old')
    expect(beside.text()).not.toContain('x')
    await ui.setMachine('local', { state: 'disconnected' })
    expect(beside.text()).toContain('local is away.')
  })

  it('reads and changes a view declared on two machines as the thread it is drawn for has it', async () => {
    // One profile on two machines, its notes beside the thread on the box and in the header on the laptop.
    const ref = { scope: 'user' as const, name: 'default', dir: '/profiles/default' }
    const a = testThread({ id: 'a', profile: ref }), b = testThread({ id: 'b', profile: ref })
    const notes = (place: 'beside' | 'header', name: string) => defineUiExtension({
      name: 'notes', setup(superego) {
        superego.view('notes.list', { title: 'Notes', context: 'thread', fits: ['beside', 'header'], default: place, component: () => {
          const [on, toggle] = usePlacement('notes.list', place)
          return h('button', { type: 'button', onClick: () => toggle() }, `${name}:${on}`)
        } })
      },
    })
    const ui = keep(await mountUi({ machines: [fakeMachine({ id: 'box', threads: [a] }), fakeMachine({ id: 'laptop', threads: [b] })], select: { machine: 'box', thread: 'a' } }))
    await ui.installProfile('box', ref, [notes('beside', 'BOX')])
    await ui.installProfile('laptop', ref, [notes('header', 'LAPTOP')])
    const box = await ui.render({ place: 'beside', machine: 'box', thread: 'a' })
    const laptop = await ui.render({ place: 'header', machine: 'laptop', thread: 'b' })
    // The probe that read BOX:false: the hook reads the place as its thread's is drawn, not the window's.
    expect(box.text()).toBe('BOX:true')
    expect(laptop.text()).toBe('LAPTOP:true')
    // Toggled in the laptop's header, with the box's thread selected: worked out from the laptop's declaration, it
    // hides (it was put beside the thread and in the header, as the box's said). Kept by id, so it's hidden in every thread.
    await laptop.click('LAPTOP:true')
    expect(ui.placed('header', { machine: 'laptop', thread: 'b' })).toEqual([])
    expect(ui.placed('beside', { machine: 'box', thread: 'a' })).toEqual([])
    expect(laptop.text()).toBe('')
    // Moved there from the laptop's header (back where it was first): beside its thread, out of its header.
    await ui.dispatch('layout.place', { view: 'notes.list', place: 'header', on: true, machine: 'laptop', thread: 'b' })
    expect(ui.placed('header', { machine: 'laptop', thread: 'b' })).toEqual(['notes.list'])
    await ui.dispatch('layout.place', { view: 'notes.list', place: 'beside', from: 'header', machine: 'laptop', thread: 'b' })
    expect(ui.placed('beside', { machine: 'laptop', thread: 'b' })).toEqual(['notes.list'])
    expect(ui.placed('header', { machine: 'laptop', thread: 'b' })).toEqual([])
    expect(ui.placed('beside', { machine: 'box', thread: 'a' })).toEqual(['notes.list'])
    // Without a thread named (⌘I's way), the selected one's: the laptop's thread, its header toggled on.
    await ui.select({ machine: 'laptop', thread: 'b' })
    await ui.dispatch('layout.place', { view: 'notes.list', place: 'header' })
    expect(ui.placed('header', { machine: 'laptop', thread: 'b' })).toEqual(['notes.list'])
    await expect(ui.dispatch('layout.place', { view: 'notes.list', place: 'beside', machine: 'laptop', thread: 'gone' })).rejects.toThrow('No thread gone on laptop')
  })

  it('places views on a phone: nothing in the title bar, which a phone has none of', async () => {
    const ui = keep(await mountUi({ extensions: [queueUi], narrow: true }))
    expect(ui.placed('titlebar')).toEqual([])
  })
})

describe('a window on test daemons', () => {
  it('shows one profile on two machines, each thread its own machine\'s queue', async () => {
    const box = keep(await testDaemon({ profile: PROFILE, model: [callTool('enqueue', { what: 'on box' }), say('ok')] }))
    const laptop = keep(await testDaemon({ profile: PROFILE, model: [callTool('enqueue', { what: 'on laptop' }), say('ok')] }))
    const a = await box.thread('queue')
    const b = await laptop.thread('queue')
    const ui = keep(await mountUi({ machines: [daemonMachine(box, 'box'), daemonMachine(laptop, 'laptop')] }))
    // The data view the profile declares, drawn by the window: once in each thread, from its own machine.
    expect(ui.placed('beside', { machine: 'box', thread: a.id })).toEqual(['queue.list'])
    const onBox = await ui.render({ place: 'beside', machine: 'box', thread: a.id })
    const onLaptop = await ui.render({ place: 'beside', machine: 'laptop', thread: b.id })
    await ui.settle()
    expect(onBox.text()).toContain('on box')
    expect(onBox.text()).not.toContain('on laptop')
    expect(onLaptop.text()).toContain('on laptop')
  })

  it("follows its daemon across a restart, and takes its profile as the window's", async () => {
    const daemon = keep(await testDaemon({ profile: PROFILE, model: [callTool('enqueue', { what: 'lint' }), say('ok')] }))
    const thread = await daemon.thread('queue')
    // No ref given: the daemon's, which its threads name; and while it's mounted, a test thread's.
    const ui = keep(await mountUi({ machines: [daemon], profile: { extensions: [] } }))
    expect(thread.profile).toEqual(daemon.profile)
    expect(testThread().profile).toEqual(daemon.profile)
    const beside = await ui.render({ view: 'queue.list', place: 'beside', thread: thread.id })
    await ui.until(() => beside.text().includes('lint'), 'the queue')
    await daemon.restart({ model: [callTool('enqueue', { what: 'test' }), say('ok')] })
    await daemon.send(thread, 'another')
    await ui.until(() => beside.text().includes('test'), 'the queue, from the restarted daemon')
    expect(ui.machines[0]!.entry.state).toBe('connected')
  })

  it("draws what the daemon says as it says it, quietly, and lets its profile's UI land before it's unmounted", async () => {
    const errors: string[] = []
    const quiet = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(' ')) })
    try {
      const profile = {
        ...PROFILE,
        'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./queue.ts'], ui: ['./ui.ts'] })\n`,
        'ui.ts': `import { defineUiExtension } from 'superego/ui'\nexport default defineUiExtension({ name: 'queue-ui', setup() { globalThis.queueUiRan = true } })\n`,
      }
      const daemon = keep(await testDaemon({ profile, model: [callTool('enqueue', { what: 'lint' }), say('ok'), callTool('enqueue', { what: 'test' }), say('ok')] }))
      const thread = await daemon.thread('queue')
      const ui = await mountUi({ machines: [daemon] })
      const beside = await ui.render({ place: 'beside', thread: thread.id })
      await ui.until(() => beside.text().includes('lint'), 'the queue')
      // Changed outside anything the window does: drawn all the same, with nothing said about act().
      await daemon.send(thread.id, 'queue another')
      await ui.until(() => beside.text().includes('test'), 'the queue changed')
      // Its UI, fetched from the daemon, ran in this window as in the app's.
      expect((globalThis as { queueUiRan?: boolean }).queueUiRan).toBe(true)
      await ui.unmount()

      // A window unmounted while it still fetches the profile's UI (its modules slow to come): closing the daemon right
      // after fails nothing.
      const slow = daemonMachine(daemon)
      const call = slow.call
      slow.call = async (method, params) => {
        if (method === 'profile.module') await new Promise((r) => setTimeout(r, 200))
        return call(method, params)
      }
      const again = await mountUi({ machines: [slow] })
      await again.unmount()
      await daemon.close()
      // Long enough for a fetch let go of to have failed, and said so.
      await new Promise((r) => setTimeout(r, 400))
      expect(errors).toEqual([])
    } finally {
      quiet.mockRestore()
    }
  })

  it("lets a profile's UI land before its daemon closes or restarts under the window, and still says one that fails to load", async () => {
    const errors: string[] = []
    const quiet = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(' ')) })
    onTestFinished(() => quiet.mockRestore())
    /** A daemon under a window that is still fetching its profile's UI, `body` its module. */
    const mounted = async (body: string) => {
      const daemon = keep(await testDaemon({
        profile: { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ ui: ['./ui.ts'] })\n`, 'ui.ts': body },
      }))
      const thread = await daemon.thread()
      const slow = daemonMachine(daemon)
      const call = slow.call
      let fetching = false
      slow.call = async (method, params) => {
        if (method === 'profile.module') { fetching = true; await new Promise((r) => setTimeout(r, 200)) }
        return call(method, params)
      }
      const ui = keep(await mountUi({ machines: [slow], select: { thread: thread.id } }))
      await ui.until(() => fetching, 'the fetch to start')
      return { daemon, ui }
    }
    const good = `import { defineUiExtension } from 'superego/ui'\nexport default defineUiExtension({ name: 'landed', setup() { globalThis.landed = (globalThis.landed ?? 0) + 1 } })\n`
    const landed = () => (globalThis as { landed?: number }).landed

    const closed = await mounted(good)
    await closed.daemon.close()
    expect(landed()).toBe(1)
    expect(closed.ui.machines[0]!.entry.state).toBe('disconnected')
    // What's asked of it now fails, saying so.
    await expect(closed.ui.dispatch('queue.clear', {}, { machine: 'local' })).rejects.toThrow()
    await closed.ui.unmount()

    const restarted = await mounted(good)
    await restarted.daemon.restart()
    expect(landed()).toBe(2)
    expect(restarted.ui.machines[0]!.entry.state).toBe('connected')
    // Both at once: neither waits on the other, nor acts in a window that's gone.
    await Promise.all([restarted.daemon.close(), restarted.ui.unmount()])
    expect(errors).toEqual([])

    const broken = await mounted(`throw new Error('broken as it runs')\n`)
    await broken.daemon.close()
    expect(errors).toEqual([expect.stringContaining('broken as it runs')])
  })
})

