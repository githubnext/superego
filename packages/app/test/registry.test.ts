// The UI registry: what an extension registers is its own, a profile's is scoped to that profile on its machine, and
// installing a profile again replaces everything it registered before.
import { describe, expect, it, vi } from 'vitest'
import { defineApp, type ThreadInfo } from '@superegotools/protocol'
import { defineWindowAction } from '../src/renderer/actions.tsx'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { Contained } from '../src/renderer/contained.tsx'
import { defineUiExtension, type UiExtension } from '../src/renderer/extension-api.ts'
import { createRegistry, extensionCommands, parentScopeOf, profileScope, seenIn, speaks } from '../src/renderer/registry.tsx'
import type { MachineEntry } from '../src/shared/bridge.ts'
import { childSees } from '../src/renderer/placement.tsx'
import { entryView, paneKind, fileKind, settingsView, shownPanes, toolView, urlKind } from '../src/renderer/lookups.ts'

const app = defineApp({ name: 'superego', id: 'superego' })
const profile = { scope: 'user' as const, name: 'default', dir: '/home/me/.superego/profiles/default' }
const thread = (withProfile: boolean): ThreadInfo => ({
  id: '1', title: 't', cwd: '/', createdAt: 0, activeAt: 0, project: { root: '/', name: '/' }, status: { state: 'idle' },
  ...(withProfile ? { profile } : {}),
})
const Order = () => null
const Other = () => null
const orders = (component = Order): UiExtension => defineUiExtension({
  name: 'orders',
  setup(superego) {
    superego.tool('find_order', component)
    superego.entry('orders.note', component)
    superego.settings('orders', component)
    superego.pane('order', { title: 'Order', component })
  },
})

describe('the UI registry', () => {
  it("scopes a profile's UI to that profile's threads on its machine", () => {
    const registry = createRegistry(app, [], () => {})
    registry.installProfile('box', profile, [orders()])
    const there = { machine: 'box', thread: thread(true) }
    expect(toolView(registry, 'find_order', there)).toBe(Order)
    expect(entryView(registry, 'orders.note', there)).toBe(Order)
    expect(paneKind(registry, 'order', there)?.component).toBe(Order)
    expect(settingsView(registry, 'orders', 'box')).toBe(Order)
    // The same profile folder on another machine, and a thread without the profile, see none of it.
    for (const where of [{ machine: 'local', thread: thread(true) }, { machine: 'box', thread: thread(false) }]) {
      expect(toolView(registry, 'find_order', where)).toBeUndefined()
      expect(paneKind(registry, 'order', where)).toBeUndefined()
    }
    expect(settingsView(registry, 'orders', 'local')).toBeUndefined()
  })

  it("refuses a profile's project page and sidebar destination but accepts its project section", () => {
    const registry = createRegistry(app, [], () => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      registry.installProfile('box', profile, [defineUiExtension({ name: 'orders', setup(superego) {
        superego.destination({ id: 'orders', label: 'Orders', icon: 'O', component: Other })
        superego.projectPage(Other)
        superego.slot('project.section', Order)
      } })])
      expect(warn).toHaveBeenCalledWith("Profile extension orders: a project's page from a profile's UI isn't supported")
      expect(warn).toHaveBeenCalledWith('Profile extension orders: destinations are window-wide')
      expect(registry.destinations).toEqual([])
      expect(registry.projectPages).toEqual([])
      expect(registry.slots['project.section']).toMatchObject([{ component: Order, owner: { profile: profileScope('box', profile) } }])
    } finally { warn.mockRestore() }
  })

  it("marks a profile's slot that reaches its threads' children, and finds a child's parent's profile here or on another machine", () => {
    const registry = createRegistry(app, [], () => {})
    registry.installProfile('local', profile, [defineUiExtension({ name: 'leads', setup(superego) {
      superego.slot('composer.above', Order, { children: true })
      superego.slot('header.chips', Other)
    } })])
    expect(registry.slots['composer.above'].map((s) => s.children)).toEqual([true])
    expect(registry.slots['header.chips'].map((s) => s.children)).toEqual([undefined])
    const lead = { ...thread(true), id: '7' }
    const machines = [{ id: 'local', machine: { id: 'mac-daemon' } }, { id: 'box', machine: { id: 'box-daemon' } }] as MachineEntry[]
    const threads = { local: [lead] }
    const mine = profileScope('local', profile)
    // A child here (`parent`), and one on another machine (`parentAt`, by this machine's daemon id): the lead's profile.
    expect(parentScopeOf({ machine: 'local', thread: { ...thread(false), parent: '7' } }, machines, threads)).toBe(mine)
    expect(parentScopeOf({ machine: 'box', thread: { ...thread(false), parentAt: { machine: 'mac-daemon', thread: '7' } } }, machines, threads)).toBe(mine)
    // A machine the window doesn't reach, a parent it doesn't list, or no parent: none.
    expect(parentScopeOf({ machine: 'box', thread: { ...thread(false), parentAt: { machine: 'gone', thread: '7' } } }, machines, threads)).toBeUndefined()
    expect(parentScopeOf({ machine: 'local', thread: { ...thread(false), parent: '8' } }, machines, threads)).toBeUndefined()
    expect(parentScopeOf({ machine: 'local', thread: thread(false) }, machines, threads)).toBeUndefined()
    // A child sees its lead's slot that reaches children; not one going without that extension, nor one with no lead.
    const child = { machine: 'local', thread: { ...thread(false), parent: '7' } }
    const above = registry.slots['composer.above']
    expect(childSees(above, child, mine).map((e) => e.component)).toEqual([Order])
    expect(childSees(above, { ...child, thread: { ...child.thread, without: ['leads'] } }, mine)).toEqual([])
    expect(childSees(above, child, undefined)).toEqual([])
  })

  it('replaces everything a profile registered when it is installed again', () => {
    const registry = createRegistry(app, [], () => {})
    registry.installProfile('box', profile, [orders(Order)])
    registry.installProfile('box', profile, [orders(Other)])
    const there = { machine: 'box', thread: thread(true) }
    expect(toolView(registry, 'find_order', there)).toBe(Other)
    expect(registry.tools).toHaveLength(1)
    registry.installProfile('box', profile, [])
    expect([registry.tools, registry.entries, registry.settings, registry.panes].map((list) => list.length)).toEqual([0, 0, 0, 0])
  })

  it("keeps a pane kind's default width, and refuses one that is neither a width nor a formula", () => {
    const wide = (room: number) => Math.min(900, room * 0.6)
    const sized = defineUiExtension({ name: 'sized', setup(superego) { superego.pane('wide', { title: 'Wide', component: Order, defaultWidth: wide }) } })
    const registry = createRegistry(app, [sized], () => {})
    expect(paneKind(registry, 'wide', { machine: 'local', thread: thread(false) })?.defaultWidth).toBe(wide)
    for (const width of [0, -1, Number.NaN, '700']) {
      const bad = defineUiExtension({ name: 'bad', setup(superego) { superego.pane('bad', { title: 'Bad', component: Order, defaultWidth: width as number }) } })
      expect(() => createRegistry(app, [bad], () => {})).toThrow("Extension bad: pane kind bad's defaultWidth is a width in px or a function of the room")
    }
  })

  it('refuses a second extension of a name, and keeps the first of two renderers for one tool', () => {
    expect(() => createRegistry(app, [orders(), orders()], () => {})).toThrow(/already set up/)
    const twice = defineUiExtension({ name: 'more', setup(superego) { superego.tool('find_order', Other) } })
    const registry = createRegistry(app, [orders(), twice], () => {})
    expect(toolView(registry, 'find_order', { machine: 'local', thread: thread(false) })).toBe(Order)
  })

  it("refuses an extension that needs an extension API this window isn't, before it runs, and tells machines each one's version", () => {
    let ran = false
    const future = defineUiExtension({ name: 'future', version: '6.0.0', api: '^6', setup() { ran = true } })
    expect(() => createRegistry(app, [future], () => {})).toThrow('Extension future needs extension API ^6, and this Superego has 5.84.0: update Superego')
    // A profile's is left out, and the rest of the profile set up.
    const registry = createRegistry(app, [defineUiExtension({ name: 'mine', version: '1.2.0', api: '^5', setup() {} })], () => {})
    const errors = console.error
    console.error = () => {}
    try { registry.installProfile('box', profile, [future, orders()]) } finally { console.error = errors }
    expect(ran).toBe(false)
    expect(toolView(registry, 'find_order', { machine: 'box', thread: thread(true) })).toBe(Order)
    expect(registry.extensions).toEqual([{ name: 'mine', version: '1.2.0', api: '^5' }])
  })
})

describe('optional and required extensions', () => {
  const Card = () => null
  const Sidebar = () => null
  const optional = defineUiExtension({
    name: 'ask-user',
    setup(superego) {
      superego.slot('composer.above', Card)
      superego.tool('ask_user', Card)
    },
  })
  const required = defineUiExtension({ name: 'threads', required: true, setup(superego) { superego.view('threads.details', { title: 'Details', context: 'thread', fits: ['beside'], default: 'beside', component: Sidebar }) } })

  it("draws nothing of an optional extension for a thread that goes without it, and all of a required one's", () => {
    const registry = createRegistry(app, [optional, required], () => {})
    const without = { machine: 'local', thread: { ...thread(false), without: ['ask-user', 'threads'] } }
    const with_ = { machine: 'local', thread: thread(false) }
    expect(toolView(registry, 'ask_user', with_)).toBe(Card)
    expect(toolView(registry, 'ask_user', without)).toBeUndefined()
    expect(seenIn(registry.slots['composer.above'], without)).toHaveLength(0)
    expect(seenIn(registry.views, without).map((e) => e.id)).toEqual(['threads.details'])
  })

  it("draws an installed extension's UI for every thread on its machine, whatever its profile, but one that goes without it", () => {
    const registry = createRegistry(app, [], () => {})
    const installed = { scope: 'user' as const, name: 'orders', dir: '/home/me/.superego/user-extensions/orders', extension: true as const }
    registry.installProfile('local', installed, [orders()], { installed: true })
    expect(toolView(registry, 'find_order', { machine: 'local', thread: thread(true) })).toBe(Order)
    expect(toolView(registry, 'find_order', { machine: 'local', thread: thread(false) })).toBe(Order)
    expect(toolView(registry, 'find_order', { machine: 'local', thread: { ...thread(true), without: ['orders'] } })).toBeUndefined()
    expect(toolView(registry, 'find_order', { machine: 'box', thread: thread(true) })).toBeUndefined()
  })

  it('draws an extension installed on several machines once in a thread: its own machine\'s', () => {
    const Chip = () => null
    const chips = (component = Chip, Tool = Order) => defineUiExtension({
      name: 'orders', setup(superego) { superego.slot('header.chips', component); superego.tool('find_order', Tool); superego.pane('order', { title: 'Order', component: Tool }) },
    })
    const registry = createRegistry(app, [], () => {})
    const installed = { scope: 'user' as const, name: 'orders', dir: '/home/me/.superego/extensions/orders', extension: true as const }
    const BoxChip = () => null
    registry.installProfile('local', installed, [chips()], { installed: true })
    registry.installProfile('box', installed, [chips(BoxChip, Other)], { installed: true })
    registry.installProfile('far', installed, [chips()], { installed: true })
    // Set up again (its files changed, the window refocused): still one.
    registry.installProfile('box', installed, [chips(BoxChip, Other)], { installed: true })
    const on = (machine: string) => ({ machine, thread: thread(false) })
    expect(seenIn(registry.slots['header.chips'], on('box')).map((s) => s.component)).toEqual([BoxChip])
    expect(seenIn(registry.slots['header.chips'], on('local')).map((s) => s.component)).toEqual([Chip])
    expect(toolView(registry, 'find_order', on('box'))).toBe(Other)
    expect(toolView(registry, 'find_order', on('local'))).toBe(Order)
    expect(paneKind(registry, 'order', on('box'))?.component).toBe(Other)
    expect(seenIn(registry.slots['header.chips'], on('elsewhere'))).toEqual([])
  })

  it("sets up what's the window's once for an extension installed on several machines, its actions run by the shown thread's machine's copy", async () => {
    const ran: string[] = []
    const heard: string[] = []
    const Chip = () => null
    const mail = (machine: string) => defineUiExtension({
      name: 'mail', api: '^5.84', setup(superego) {
        superego.destination({ id: 'mail', label: 'Mail', icon: 'M', component: Chip })
        superego.slot('header.chips', Chip)
        superego.slot('overlay', Chip)
        superego.action(defineWindowAction({ id: 'mail.show', title: 'Mail', keys: 'mod+shift+m', run: () => { ran.push(machine) } }))
        superego.composer.command({ name: 'mail', title: 'Mail', run: () => {} } as never)
        superego.settings('mail', Chip)
        superego.appSettings({ id: 'mail', title: 'Mail', settings: [{ key: 'mail.account', type: 'string', title: 'Account' }] } as never)
        superego.view('mail.inbox', { title: 'Inbox', context: 'window', fits: ['pane'], component: Chip } as never)
        superego.theme({ id: 'mail.dark', name: 'Mail dark', appearance: 'dark' })
        superego.sidebarFilter(() => undefined)
        superego.on('select', () => { heard.push(machine) })
      },
    })
    const registry = createRegistry(app, [], () => {})
    const installed = { scope: 'user' as const, name: 'mail', dir: '/home/me/.superego/extensions/mail' }
    for (const machine of ['local', 'box', 'far']) expect(registry.installProfile(machine, installed, [mail(machine)], { installed: true })).toEqual([])
    expect(registry.problems).toEqual({})
    const once = () => {
      expect(registry.router.all().filter((a) => a.id === 'mail.show')).toHaveLength(1)
      expect(registry.slots.overlay).toHaveLength(1)
      expect(registry.appSettings.filter((s) => s.id === 'mail')).toHaveLength(1)
      expect(registry.views.filter((v) => v.id === 'mail.inbox')).toHaveLength(1)
      expect(registry.themes.filter((t) => t.id === 'mail.dark')).toHaveLength(1)
      expect(registry.destinations.map((page) => page.id)).toEqual(['mail'])
      expect(registry.sidebarFilters).toHaveLength(1)
      expect(registry.listeners.filter((l) => l.event === 'select')).toHaveLength(1)
    }
    once()
    const on = (machine: string) => ({ machine, thread: thread(false) })
    for (const machine of ['local', 'box', 'far']) {
      expect(seenIn(registry.slots['header.chips'], on(machine))).toHaveLength(1)
      expect(extensionCommands(registry, machine, thread(false)).filter((c) => c.name === 'mail')).toHaveLength(1)
      expect(settingsView(registry, 'mail', machine)).toBe(Chip)
    }
    // Run by the shown thread's machine's copy; with none shown, the first's; not offered on a machine without it.
    const shown = (machine: string | undefined) => registry.router.setContext({ selection: machine ? { machine, thread: '1' } : undefined, threadOf: () => thread(false) } as never)
    shown('box')
    await registry.router.dispatch('mail.show')
    shown(undefined)
    await registry.router.dispatch('mail.show')
    shown('elsewhere')
    expect(registry.router.offered('mail.show')).toBe(false)
    expect(ran).toEqual(['box', 'local'])
    registry.emit('select', { selection: undefined, before: undefined })
    expect(heard).toEqual(['local'])
    // The copy holding the window's part going (uninstalled there), the next takes it over: still once.
    registry.installProfile('local', installed, [], { installed: true })
    once()
    registry.emit('select', { selection: undefined, before: undefined })
    expect(heard).toEqual(['local', 'box'])
    shown('local')
    expect(registry.router.offered('mail.show')).toBe(false)
    // Set up again (its files changed): still once.
    registry.installProfile('box', installed, [mail('box')], { installed: true })
    once()
    expect(registry.problems).toEqual({})
    for (const machine of ['local', 'box', 'far']) registry.installProfile(machine, installed, [], { installed: true })
    expect(registry.router.all().some((a) => a.id === 'mail.show')).toBe(false)
    expect([registry.slots.overlay, registry.appSettings.filter((s) => s.id === 'mail'), registry.views.filter((v) => v.id === 'mail.inbox'), registry.sidebarFilters]).toEqual([[], [], [], []])
  })

  it("hides the open panes of an optional extension a thread goes without, keeping the core's and unknown kinds", () => {
    const Page = () => null
    const web = defineUiExtension({ name: 'browser', setup(superego) { superego.pane('browser', { title: 'Browser', component: Page, urls: true }) } })
    const registry = createRegistry(app, [web], (core) => core.pane('editor', { title: 'Editor', component: Page }))
    const panes = [{ id: 'a', kind: 'browser' }, { id: 'b', kind: 'editor' }, { id: 'c', kind: 'order' }]
    const with_ = { machine: 'local', thread: { ...thread(false), panes } }
    const without = { machine: 'local', thread: { ...thread(false), panes, without: ['browser'] } }
    expect(shownPanes(registry, with_).map((p) => p.id)).toEqual(['a', 'b', 'c'])
    expect(shownPanes(registry, without).map((p) => p.id)).toEqual(['b', 'c'])
    // Web links open in the kind that shows web pages, while there is one.
    expect(urlKind(registry, with_)).toBe('browser')
    expect(urlKind(registry, without)).toBeUndefined()
  })

  it('opens a file in the kind that takes it, else in the one that takes any file, else nowhere', () => {
    const View = () => null
    const csv = defineUiExtension({ name: 'csv', setup(superego) { superego.pane('table', { title: 'Table', component: View, opens: (path) => path.endsWith('.csv') }) } })
    const registry = createRegistry(app, [csv], (core) => core.pane('editor', { title: 'Editor', component: View, fallback: true }))
    const where = { machine: 'local', thread: thread(false) }
    expect(fileKind(registry, where, 'a.csv')).toBe('table')
    expect(fileKind(registry, where, 'a.md')).toBe('editor')
    expect(fileKind(createRegistry(app, [csv], () => {}), where, 'a.md')).toBeUndefined()
  })
})

describe('actions of optional extensions', () => {
  it("aren't offered while a thread that goes without the extension is shown, and keep their own when", () => {
    let open = true
    const files = defineUiExtension({
      name: 'files',
      setup(superego) {
        superego.action(defineWindowAction({ id: 'files.open', title: 'Open', run: () => null }))
        superego.action(defineWindowAction({ id: 'files.close', title: 'Close', when: () => open, run: () => null }))
      },
    })
    const registry = createRegistry(app, [files], () => {})
    const shown = (t: ThreadInfo) => registry.router.setContext({ selection: { machine: 'local', thread: t.id }, threadOf: () => t } as never)
    shown(thread(false))
    expect([registry.router.offered('files.open'), registry.router.offered('files.close')]).toEqual([true, true])
    open = false
    expect(registry.router.offered('files.close')).toBe(false)
    open = true
    shown({ ...thread(false), without: ['files'] })
    expect([registry.router.offered('files.open'), registry.router.offered('files.close')]).toEqual([false, false])
  })
})

describe('versions', () => {
  const Card = () => null
  const Page = () => null
  // A required extension's UI half at 2.x: one a thread can't go without, gated by its version alone.
  const git = defineUiExtension({
    name: 'git', version: '2.1.0', required: true,
    setup(superego) {
      superego.slot('composer.above', Card)
      superego.tool('git_log', Card)
      superego.pane('diff', { title: 'Changes', component: Page })
      superego.action(defineWindowAction({ id: 'git.diff', title: 'Changes', run: () => null }))
    },
  })
  const panes = [{ id: 'a', kind: 'diff' }]
  const on = (machine: string) => ({ machine, thread: { ...thread(false), panes } })

  it("draws a UI half only for threads on machines that run its extension at its major, as each machine says", () => {
    const registry = createRegistry(app, [git], () => {})
    registry.setMachineExtensions('new', [{ name: 'git', version: '2.0.0' }])
    registry.setMachineExtensions('old', [{ name: 'git', version: '1.4.0' }])
    registry.setMachineExtensions('bare', [{ name: 'git' }])
    // Speaks: the same major, and a machine that doesn't announce it (switched off, or a UI-only extension's).
    for (const machine of ['new', 'quiet']) {
      expect(toolView(registry, 'git_log', on(machine))).toBe(Card)
      expect(seenIn(registry.slots['composer.above'], on(machine))).toHaveLength(1)
      expect(shownPanes(registry, on(machine)).map((p) => p.id)).toEqual(['a'])
    }
    // Another major (one that says none is 0.0.0): none of it, its open panes kept for when it speaks.
    for (const machine of ['old', 'bare']) {
      expect(toolView(registry, 'git_log', on(machine))).toBeUndefined()
      expect(seenIn(registry.slots['composer.above'], on(machine))).toHaveLength(0)
      expect(paneKind(registry, 'diff', on(machine))).toBeUndefined()
      expect(shownPanes(registry, on(machine))).toEqual([])
    }
    // The machine updated: it draws there now, and the registry says it changed.
    const before = registry.version
    registry.setMachineExtensions('old', [{ name: 'git', version: '2.3.0' }])
    expect(registry.version).toBeGreaterThan(before)
    expect(toolView(registry, 'git_log', on('old'))).toBe(Card)
  })

  it("doesn't offer its actions while a thread on a machine it doesn't speak with is shown", () => {
    const registry = createRegistry(app, [git], () => {})
    registry.setMachineExtensions('old', [{ name: 'git', version: '1.0.0' }])
    const shown = (machine: string) => registry.router.setContext({ selection: { machine, thread: '1' }, threadOf: () => thread(false) } as never)
    shown('local')
    expect(registry.router.offered('git.diff')).toBe(true)
    shown('old')
    expect(registry.router.offered('git.diff')).toBe(false)
  })

  it("draws its settings section only for machines it speaks with", () => {
    const sectioned = defineUiExtension({ name: 'git', version: '2.1.0', setup(superego) { superego.settings('git', Card) } })
    const registry = createRegistry(app, [sectioned], () => {})
    registry.setMachineExtensions('new', [{ name: 'git', version: '2.0.0' }])
    registry.setMachineExtensions('old', [{ name: 'git', version: '1.4.0' }])
    expect(settingsView(registry, 'git', 'new')).toBe(Card)
    expect(settingsView(registry, 'git', 'old')).toBeUndefined()
  })

  it("counts each 0.x minor as a major of its own, as semver does", () => {
    const early = (version: string) => ({ name: 'git', version })
    expect(speaks('0.2.1', early('0.2.0'))).toBe(true)
    expect(speaks('0.2.0', early('0.1.9'))).toBe(false)
    expect(speaks('1.2.0', early('1.0.0'))).toBe(true)
    expect(speaks(undefined, early('0.0.3'))).toBe(true)
  })

  it("leaves a profile's UI, from the machine itself, to that machine", () => {
    const registry = createRegistry(app, [], () => {})
    registry.installProfile('box', profile, [orders()])
    registry.setMachineExtensions('box', [{ name: 'orders', version: '3.0.0' }])
    expect(toolView(registry, 'find_order', { machine: 'box', thread: thread(true) })).toBe(Order)
  })
})

describe("a profile's window actions", () => {
  it('are offered only while one of its threads is shown, and run as the shown thread\'s profile on its machine', async () => {
    const ran: string[] = []
    const builds = (said: string) => defineUiExtension({
      name: 'builds',
      setup(superego) { superego.action(defineWindowAction({ id: 'builds.open', title: 'Show the build queue', keys: 'mod+shift+b', run: () => { ran.push(said) } })) },
    })
    const registry = createRegistry(app, [], () => {})
    registry.installProfile('box', profile, [builds('box')])
    registry.installProfile('laptop', profile, [builds('laptop')])
    const shown = (machine: string, t: ThreadInfo) => registry.router.setContext({ selection: { machine, thread: t.id }, threadOf: () => t } as never)
    expect(registry.router.all().find((a) => a.id === 'builds.open')).toMatchObject({ keys: 'mod+shift+b' })
    shown('box', thread(false))
    expect(registry.router.offered('builds.open')).toBe(false)
    shown('laptop', thread(true))
    expect(registry.router.offered('builds.open')).toBe(true)
    await registry.router.dispatch('builds.open')
    shown('box', thread(true))
    await registry.router.dispatch('builds.open')
    expect(ran).toEqual(['laptop', 'box'])
    // Gone with the profile's UI on each machine; the action with the last.
    registry.installProfile('box', profile, [])
    expect(registry.router.offered('builds.open')).toBe(false)
    registry.installProfile('laptop', profile, [])
    expect(registry.router.all().some((a) => a.id === 'builds.open')).toBe(false)
  })
})

describe('names', () => {
  it("takes a profile's settings component over the app's, as other lookups do", () => {
    const App = () => null
    const registry = createRegistry(app, [], (core) => core.settings('orders', App))
    registry.installProfile('box', profile, [orders(Other)])
    expect(settingsView(registry, 'orders', 'box')).toBe(Other)
    expect(settingsView(registry, 'orders', 'local')).toBe(App)
  })

  it("refuses entry kinds and settings sections outside the extension's name", () => {
    expect(() => createRegistry(app, [defineUiExtension({ name: 'a', setup(superego) { superego.entry('b.note', Order) } })], () => {})).toThrow(/must name its entry kinds/)
    expect(() => createRegistry(app, [defineUiExtension({ name: 'a', setup(superego) { superego.settings('b', Order) } })], () => {})).toThrow(/must name its settings sections/)
  })

  it("refuses an action or an app setting named the extension alone: those are `<extension>.<name>`", () => {
    const named = (setup: UiExtension['setup']) => () => createRegistry(app, [defineUiExtension({ name: 'a', setup })], () => {})
    expect(named((s) => s.action(defineWindowAction({ id: 'a', title: 'A', run: () => null })))).toThrow(/must name its actions/)
    expect(named((s) => s.appSettings({ id: 'a', title: 'A', settings: [{ key: 'a', title: 'A', default: false, type: 'boolean' }] }))).toThrow(/must name its settings/)
    expect(named((s) => { s.action(defineWindowAction({ id: 'a.go', title: 'Go', run: () => null })); s.settings('a', Order) })).not.toThrow()
  })
})

describe('lifetime', () => {
  it("runs a UI setup's cleanup on revoke and on remount, aborts its signal, and refuses what it registers after", () => {
    const heard: string[] = []
    let generation = 0
    const apis: { signal: AbortSignal; tool(name: string, view: () => null): void }[] = []
    const timer = defineUiExtension({
      name: 'timer',
      setup(superego) {
        const mine = ++generation
        apis.push(superego)
        superego.tool('tick', Order)
        return () => { heard.push(`cleanup ${mine}`) }
      },
    })
    const broken = defineUiExtension({ name: 'broken', setup() { return () => { throw new Error('a broken cleanup') } } })
    const registry = createRegistry(app, [], () => {})
    const there = { machine: 'box', thread: thread(true) }
    registry.installProfile('box', profile, [broken, timer])
    expect(toolView(registry, 'tick', there)).toBe(Order)
    // Installed again (its files changed): the first goes, cleanup and all, before the second sets up; another's
    // cleanup that throws stops none of it.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    registry.installProfile('box', profile, [broken, timer])
    expect(heard).toEqual(['cleanup 1'])
    expect(apis[0]!.signal.aborted).toBe(true)
    expect(apis[1]!.signal.aborted).toBe(false)
    // Revoked: nothing of it left.
    registry.installProfile('box', profile, [])
    expect(heard).toEqual(['cleanup 1', 'cleanup 2'])
    expect(toolView(registry, 'tick', there)).toBeUndefined()
    error.mockRestore()
    // Late: refused, not left behind.
    expect(() => apis[1]!.tool('late', Order)).toThrow(/torn down/)
    expect(toolView(registry, 'late', there)).toBeUndefined()
  })
})

describe('what went in 5.73', () => {
  const spaces = defineUiExtension({ name: 'spaces', setup(superego) { (superego as unknown as { space(kind: string, space: object): void }).space('spaces.mail', {}) } })

  it("refuses superego.space with a word on what to do instead, said on a profile's row until it's set up again", () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const registry = createRegistry(app, [], () => {})
    const failed = registry.installProfile('box', profile, [spaces, orders()])
    expect(failed.map((f) => [f.extension, (f.error as Error).message])).toEqual([['spaces', 'superego.space is gone in 5.73: make it a pane']])
    // The rest set up all the same.
    expect(toolView(registry, 'find_order', { machine: 'box', thread: thread(true) })).toBe(Order)
    expect(registry.profileProblems[profileScope('box', profile)]).toEqual(['spaces didn’t start: superego.space is gone in 5.73: make it a pane'])
    registry.installProfile('box', profile, [orders()])
    expect(registry.profileProblems).toEqual({})
    error.mockRestore()
  })

  it("says an installed extension's on its own row, as the app's are", () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const registry = createRegistry(app, [], () => {})
    const installed = { scope: 'user' as const, name: 'spaces', dir: '/home/me/.superego/extensions/spaces', extension: true as const }
    registry.installProfile('box', installed, [spaces], { installed: true })
    expect(registry.problems.spaces).toEqual(['Its UI didn’t start: superego.space is gone in 5.73: make it a pane'])
    expect(registry.profileProblems).toEqual({})
    registry.installProfile('box', installed, [], { installed: true })
    expect(registry.problems).toEqual({})
    error.mockRestore()
  })

  it('keeps saying it where the extension caught the refusal and set up the rest', () => {
    const careful = defineUiExtension({
      name: 'careful',
      setup(superego) {
        try { (superego as unknown as { space(): void }).space() } catch { /* the test's: it goes on without */ }
        superego.tool('careful_tool', Order)
      },
    })
    const registry = createRegistry(app, [careful], () => {})
    expect(registry.problems.careful).toEqual(['superego.space is gone in 5.73: make it a pane'])
  })
})

describe('what went in 5.83', () => {
  // An extension written for asks: what it asked can't be drawn any more, so it's refused, saying to use cards.
  const asker = defineUiExtension({ name: 'asker', setup(superego) { (superego as unknown as { asks(use: () => unknown[]): void }).asks(() => []) } })

  it("refuses superego.asks with a word to use cards, on the extension's row; the rest of the window set up", () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const registry = createRegistry(app, [], () => {})
    const installed = { scope: 'user' as const, name: 'asker', dir: '/home/me/.superego/extensions/asker', extension: true as const }
    const failed = registry.installProfile('box', installed, [asker], { installed: true })
    expect(failed.map((f) => [f.extension, (f.error as Error).message])).toEqual([['asker', 'superego.asks is gone in 5.83: use cards']])
    expect(registry.problems.asker).toEqual(['Its UI didn’t start: superego.asks is gone in 5.83: use cards'])
    expect('asks' in registry).toBe(false)
    error.mockRestore()
  })

  it("says it on a profile's row, and keeps saying it where the extension caught the refusal", () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const registry = createRegistry(app, [], () => {})
    registry.installProfile('box', profile, [asker, orders()])
    expect(registry.profileProblems[profileScope('box', profile)]).toEqual(['asker didn’t start: superego.asks is gone in 5.83: use cards'])
    expect(toolView(registry, 'find_order', { machine: 'box', thread: thread(true) })).toBe(Order)
    const careful = defineUiExtension({
      name: 'careful',
      setup(superego) {
        try { (superego as unknown as { asks(use: () => unknown[]): void }).asks(() => []) } catch { /* the test's: it goes on to cards */ }
        superego.cards(() => [])
      },
    })
    expect(createRegistry(app, [careful], () => {}).problems.careful).toEqual(['superego.asks is gone in 5.83: use cards'])
    error.mockRestore()
  })
})

describe('what an extension draws, drawn apart', () => {
  it('says whose failed to draw, with the error and a retry, in its place', () => {
    const boundary = new Contained({ name: 'orders', children: null })
    boundary.state = Contained.getDerivedStateFromError(new Error('boom'))
    const html = renderToStaticMarkup(boundary.render() as never)
    expect(html).toContain('orders failed to draw')
    expect(html).toContain('boom')
    expect(html).toContain('Retry')
    // Until it throws, it's only what it holds.
    expect(renderToStaticMarkup(createElement(Contained, { name: 'orders', children: 'fine' }))).toBe('fine')
  })
})
