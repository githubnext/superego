// Where views go: the views' defaults, the user's layout (`app.layout`) on top, the narrow layout on a phone; the places
// that went with the rail dropped from a layout, and a view that fits only those refused; placing and taking out.
import { describe, expect, it, vi } from 'vitest'
import { defineApp, type Json, type ThreadInfo } from '@superegotools/protocol'
import { defineUiExtension, type UiExtension } from '../src/renderer/extension-api.ts'
import { createRegistry, profileScope } from '../src/renderer/registry.tsx'
import { paneMenu, placedFor, viewsIn } from '../src/renderer/placement.tsx'
import { isLayout, parseLayout, placesNow, placeView, resolveLayout, unplacedIn, withoutGone, type Layout, type Placeable } from '../src/shared/layout.ts'
import { layoutOf } from '../src/renderer/placement.tsx'

const app = defineApp({ name: 'superego', id: 'superego' })
const None = () => null

/** The bundled app's views, as they declare their places. */
const bundled: Placeable[] = [
  { id: 'threads.details', fits: ['beside', 'pane'] },
  { id: 'threads.model', fits: ['header'], default: 'header' },
  { id: 'superego-agent.clear', fits: ['header'], default: 'header' },
  { id: 'superego-agent.machine', fits: ['header'], default: 'header', order: 10 },
  { id: 'files.folder', fits: ['beside', 'pane'] },
  { id: 'git.changes', fits: ['pane'], default: 'pane' },
  { id: 'clock.time', fits: ['titlebar', 'header'], default: 'titlebar', narrow: 'header' },
]

describe('resolving the layout', () => {
  it("puts the bundled app's views where they go by default", () => {
    expect(resolveLayout(bundled, undefined)).toEqual({
      titlebar: ['clock.time'], beside: [], pane: ['git.changes'], header: ['superego-agent.machine', 'threads.model', 'superego-agent.clear'],
    })
  })

  it("takes the user's changes over the defaults, and keeps a view out of places it doesn't fit", () => {
    const placed = resolveLayout(bundled, { place: { 'threads.details': 'beside', 'superego-agent.clear': null, 'threads.model': 'titlebar' } })
    expect(placed.beside).toEqual(['threads.details'])
    expect(placed.header).toEqual(['superego-agent.machine'])
    expect(placed.titlebar).toEqual(['clock.time'])
  })

  it('ignores views it does not know, so a removed extension drops out', () => {
    const layout: Layout = { place: { 'gone.view': 'beside', 'threads.details': 'beside' }, order: { beside: ['gone.view', 'threads.details'] } }
    expect(resolveLayout(bundled, layout).beside).toEqual(['threads.details'])
    expect(resolveLayout(bundled.filter((v) => !v.id.startsWith('threads.')), layout).beside).toEqual([])
  })

  it('puts a view in two places at once', () => {
    const placed = resolveLayout(bundled, { place: { 'files.folder': ['beside', 'pane'] } })
    expect(placed.beside).toEqual(['files.folder'])
    expect(placed.pane).toEqual(['files.folder', 'git.changes'])
  })

  it("orders a place as the user's layout lists it, then by the views' order", () => {
    const placed = resolveLayout(bundled, { place: { 'files.folder': 'pane' }, order: { pane: ['git.changes'] } })
    expect(placed.pane).toEqual(['git.changes', 'files.folder'])
  })

  it("narrow: the views' own narrow places, then the user's narrow changes", () => {
    const narrow = resolveLayout(bundled, undefined, { narrow: true })
    expect(narrow.header).toEqual(['superego-agent.machine', 'threads.model', 'superego-agent.clear', 'clock.time'])
    expect(narrow.titlebar).toEqual([])
    const layout: Layout = { place: { 'threads.details': 'beside' }, narrow: { place: { 'clock.time': null } } }
    const changed = resolveLayout(bundled, layout, { narrow: true })
    expect(changed.beside).toEqual(['threads.details'])
    expect(changed.header).not.toContain('clock.time')
  })

  it("narrow: what the user says beats what the view says, hidden included", () => {
    expect(resolveLayout(bundled, { place: { 'clock.time': null } }, { narrow: true }).header).not.toContain('clock.time')
    // Put where a phone has no room (the title bar), it goes where the view goes on a phone instead.
    expect(resolveLayout(bundled, { place: { 'clock.time': 'titlebar' } }, { narrow: true }).header).toContain('clock.time')
    expect(resolveLayout(bundled, { place: { 'files.folder': 'beside' } }, { narrow: true }).beside).toEqual(['files.folder'])
    // The phone's own layer beats the wide one.
    expect(resolveLayout(bundled, { place: { 'clock.time': null }, narrow: { place: { 'clock.time': 'header' } } }, { narrow: true }).header).toContain('clock.time')
  })
})

describe('the views placed nowhere', () => {
  it('are those with no default, until the user places or hides them', () => {
    expect(unplacedIn(bundled, undefined)).toEqual(['threads.details', 'files.folder'])
    expect(unplacedIn(bundled, { place: { 'threads.details': 'beside', 'files.folder': null, 'git.changes': null } })).toEqual([])
    // The wide layout's say holds on a phone, and the phone's own only there.
    expect(unplacedIn(bundled, { place: { 'files.folder': null } }, { narrow: true })).toEqual(['threads.details'])
    const phone: Layout = { narrow: { place: { 'threads.details': null } } }
    expect(unplacedIn(bundled, phone, { narrow: true })).toEqual(['files.folder'])
    expect(unplacedIn(bundled, phone)).toEqual(['threads.details', 'files.folder'])
  })
})

describe('the places gone with the rail', () => {
  it('drops them from a layout, leaving a view put there where it goes by default', () => {
    const old: Layout = JSON.parse(JSON.stringify({
      place: { 'threads.list': 'sidebar', 'clock.button': ['rail', 'drawer'], 'files.folder': ['sidebar', 'beside'], 'git.changes': null },
      order: { rail: ['clock.button'], pane: ['git.changes'] },
      narrow: { place: { 'unread.bell': 'drawer' }, order: { drawer: ['unread.bell'] } },
    }))
    const { layout, dropped } = withoutGone(old)
    expect(layout).toEqual({ place: { 'files.folder': 'beside', 'git.changes': null }, order: { pane: ['git.changes'] } })
    expect(dropped.sort()).toEqual(['clock.button', 'drawer', 'files.folder', 'rail', 'threads.list', 'unread.bell'])
    // As stored (said once on the console) and as layout.json reads: no problem made of them.
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    expect(layoutOf(old as never)).toEqual(layout)
    expect(layoutOf(old as never)).toEqual(layout)
    expect(info).toHaveBeenCalledTimes(1)
    info.mockRestore()
    expect(parseLayout(JSON.stringify(old), bundled.map((v) => ({ ...v, title: v.id })))).toEqual({ layout })
  })
})

describe('placing a view', () => {
  it('toggles a view in a place, keeping only what differs from its default', () => {
    const on = placeView(bundled, undefined, 'threads.details', 'beside')
    expect(on).toEqual({ place: { 'threads.details': 'beside' } })
    expect(placeView(bundled, on, 'threads.details', 'beside')).toEqual({})
    // Already there: on stays on.
    expect(placeView(bundled, on, 'threads.details', 'beside', { on: true })).toEqual(on)
    // Into a second place, and out of a default one.
    expect(placeView(bundled, on, 'threads.details', 'pane').place).toEqual({ 'threads.details': ['beside', 'pane'] })
    expect(placeView(bundled, { order: { pane: ['git.changes'] } }, 'git.changes', 'pane', { on: false })).toEqual({ order: { pane: ['git.changes'] }, place: { 'git.changes': null } })
  })

  it('leaves the layout alone for a view it does not know', () => {
    expect(placeView(bundled, { place: { x: 'beside' } }, 'nothing.here', 'beside')).toEqual({ place: { x: 'beside' } })
  })

  it('reads only layouts', () => {
    expect(isLayout({ place: { a: 'beside', b: ['beside', 'pane'], c: null }, order: { pane: ['a'] }, narrow: { place: {} } })).toBe(true)
    expect(isLayout({ place: { a: 1 } } as Json)).toBe(false)
    expect(isLayout({ narrow: { narrow: {} } })).toBe(false)
    expect(isLayout({ sidebars: [] })).toBe(false)
    expect(isLayout([])).toBe(false)
  })
})

// Moving a view, as `layout.place` does for ⌘I and the views' "Move to…" menus: in, out, from one place to another,
// wide and on a phone, keeping only what differs from the views' defaults.
const moving: Placeable[] = [
  { id: 'threads.details', fits: ['beside', 'pane'] },
  { id: 'clock.time', fits: ['titlebar', 'header'], default: 'titlebar', narrow: 'header' },
  { id: 'files.folder', fits: ['beside', 'pane'] },
  { id: 'git.changes', fits: ['pane'], default: 'pane' },
]
const resolvedMoving = (layout: Layout, narrow = false) => resolveLayout(moving, layout, { narrow })

describe('moving a view', () => {
  it('puts a view in a place and takes it out again, leaving nothing stored', () => {
    const added = placeView(moving, {}, 'threads.details', 'beside', { on: true })
    expect(added).toEqual({ place: { 'threads.details': 'beside' } })
    expect(placeView(moving, added, 'threads.details', 'beside', { on: false })).toEqual({})
  })

  it('keeps a view in its other places when it is put in one more', () => {
    const both = placeView(moving, { place: { 'files.folder': 'beside' } }, 'files.folder', 'pane', { on: true })
    expect(placesNow(moving, both, 'files.folder')).toEqual(['beside', 'pane'])
  })

  it('moves the details from beside the thread to the pane menu and back, in one change each', () => {
    const inBeside: Layout = { place: { 'threads.details': 'beside' } }
    const inPane = placeView(moving, inBeside, 'threads.details', 'pane', { from: 'beside' })
    expect(inPane).toEqual({ place: { 'threads.details': 'pane' } })
    expect(resolvedMoving(inPane).pane).toEqual(['threads.details', 'git.changes'])
    expect(resolvedMoving(inPane).beside).toEqual([])
    expect(placeView(moving, inPane, 'threads.details', 'beside', { from: 'pane' })).toEqual(inBeside)
  })

  it('moves a view back where it was by default, leaving nothing stored', () => {
    const moved = placeView(moving, {}, 'clock.time', 'header', { from: 'titlebar' })
    expect(moved).toEqual({ place: { 'clock.time': 'header' } })
    expect(placeView(moving, moved, 'clock.time', 'titlebar', { from: 'header' })).toEqual({})
  })

  it("changes the phone's layer when narrow, leaving the wide one", () => {
    const layout: Layout = { place: { 'threads.details': 'beside' } }
    const moved = placeView(moving, layout, 'clock.time', 'titlebar', { from: 'header', narrow: true })
    expect(moved).toEqual({ place: { 'threads.details': 'beside' }, narrow: { place: { 'clock.time': 'titlebar' } } })
    expect(resolvedMoving(moved, true).titlebar).toEqual(['clock.time'])
    expect(placeView(moving, moved, 'clock.time', 'header', { from: 'titlebar', narrow: true })).toEqual(layout)
    const off = placeView(moving, layout, 'threads.details', 'beside', { on: false, narrow: true })
    expect(off.narrow).toEqual({ place: { 'threads.details': null } })
    expect(resolvedMoving(off).beside).toEqual(['threads.details'])
  })
})

describe('views in the registry', () => {
  const orders: UiExtension = defineUiExtension({
    name: 'orders',
    setup(superego) {
      superego.view('orders.recent', { title: 'Recent orders', context: 'window', fits: ['titlebar'], default: 'titlebar', component: None })
      superego.view('orders.order', { title: 'Order', context: 'thread', fits: ['beside', 'pane'], default: 'pane', component: None })
      superego.pane('orders.log', { title: 'Log', component: None, menu: true })
    },
  })
  const thread: ThreadInfo = { id: '1', title: 't', cwd: '/', createdAt: 0, activeAt: 0, project: { root: '/', name: '/' }, status: { state: 'idle' } }

  it("declares views, and a pane menu that's the layout's", () => {
    const registry = createRegistry(app, [orders], () => {})
    expect(registry.views.map((v) => v.id)).toEqual(['orders.recent', 'orders.order', 'orders.log'])
    const placed = resolveLayout(registry.views, undefined)
    const where = { machine: 'local', thread }
    expect(paneMenu(registry, placed, where)).toEqual([{ kind: 'orders.order', title: 'Order' }, { kind: 'orders.log', title: 'Log' }])
    expect(paneMenu(registry, resolveLayout(registry.views, { place: { 'orders.log': null } }), where).map((m) => m.kind)).toEqual(['orders.order'])
    // A thread view that fits a pane is a pane kind of its id.
    expect(registry.panes.map((p) => p.kind)).toEqual(['orders.order', 'orders.log'])
  })

  it('refuses a view that fits only the places gone with the rail, saying so on its row; keeps the rest of one that fits others too', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const tree = defineUiExtension({
      name: 'tree',
      setup(superego) {
        superego.view('tree.list', { title: 'Tree', context: 'window', fits: ['sidebar' as never], default: 'sidebar' as never, component: None })
        superego.view('tree.button', { title: 'Tree', context: 'window', fits: ['rail', 'drawer'] as never, component: None })
        superego.view('tree.files', { title: 'Files', context: 'thread', fits: ['sidebar', 'beside'] as never, component: None })
      },
    })
    const registry = createRegistry(app, [tree], () => {})
    expect(registry.views.map((v) => v.id)).toEqual(['tree.files'])
    expect(registry.views.find((v) => v.id === 'tree.files')?.fits).toEqual(['beside'])
    expect(registry.problems.tree).toEqual([
      'Its view tree.list fits only sidebar, gone in 5.73: make it a pane',
      'Its view tree.button fits only rail, drawer, gone in 5.73: make it a pane',
    ])
    registry.teardown()
    expect(registry.problems).toEqual({})
    warn.mockRestore()
  })

  it("takes a view with a field gone with the rail, saying the field's gone; a profile's on the profile's row", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const tree = defineUiExtension({
      name: 'tree',
      setup(superego) {
        superego.view('tree.files', { title: 'Files', context: 'thread', fits: ['beside'], railButton: None, action: 'tree.show', component: None } as never)
        superego.view('tree.list', { title: 'Tree', context: 'thread', fits: ['sidebar' as never], component: None })
      },
    })
    const registry = createRegistry(app, [tree], () => {})
    expect(registry.views.map((v) => v.id)).toEqual(['tree.files'])
    expect(registry.problems.tree).toEqual([
      "Its view tree.files's railButton, action are gone in 5.73: make it a pane",
      'Its view tree.list fits only sidebar, gone in 5.73: make it a pane',
    ])
    const shop = { scope: 'user' as const, name: 'shop', dir: '/home/me/.superego/profiles/shop' }
    registry.installProfile('box', shop, [defineUiExtension({ name: 'shop', setup: (superego) => {
      superego.view('shop.list', { title: 'Shop', context: 'thread', fits: ['rail' as never], component: None })
    } })])
    expect(registry.profileProblems[profileScope('box', shop)]).toEqual(['shop: Its view shop.list fits only rail, gone in 5.73: make it a pane'])
    registry.installProfile('box', shop, [])
    expect(registry.profileProblems).toEqual({})
    warn.mockRestore()
  })

  it('names views after their extension', () => {
    const bad = defineUiExtension({ name: 'bad', setup(superego) { superego.view('other.view', { title: 'x', context: 'window', fits: ['beside'], component: None }) } })
    expect(() => createRegistry(app, [bad], () => {})).toThrow(/bad\.<name>/)
  })

  it("keeps a profile's views to the places that show its threads, and drops them when it's set up again without them", () => {
    const registry = createRegistry(app, [], () => {})
    const profile = { scope: 'user' as const, name: 'shop', dir: '/home/me/.superego/profiles/shop' }
    registry.installProfile('local', profile, [orders])
    const recent = registry.views.find((v) => v.id === 'orders.recent')
    expect(recent).toBeUndefined()
    expect(registry.views.find((v) => v.id === 'orders.order')?.fits).toEqual(['beside', 'pane'])
    const placed = resolveLayout(registry.views, undefined)
    const mine = { machine: 'local', thread: { ...thread, profile } }
    expect(viewsIn(registry, placed, 'pane', mine).map((v) => v.id)).toEqual(['orders.order', 'orders.log'])
    expect(viewsIn(registry, placed, 'pane', { machine: 'local', thread }).map((v) => v.id)).toEqual([])
    registry.installProfile('local', profile, [])
    expect(registry.views).toEqual([])
  })

  it("installs an installed extension's UI as the app's: in any place, a window's view too", () => {
    const notes = defineUiExtension({
      name: 'notes',
      setup(superego) {
        superego.view('notes.list', { title: 'Notes', context: 'window', fits: ['titlebar'], default: 'titlebar', component: None })
      },
    })
    const profile = { scope: 'user' as const, name: 'notes', dir: '/home/me/.superego/profiles/notes' }
    const registry = createRegistry(app, [], () => {})
    registry.installProfile('local', profile, [notes], { installed: true })
    expect(registry.views.find((v) => v.id === 'notes.list')?.fits).toEqual(['titlebar'])
    expect(viewsIn(registry, resolveLayout(registry.views, undefined), 'titlebar').map((v) => v.id)).toEqual(['notes.list'])
    // Set up again as a profile's: its window view goes.
    registry.installProfile('local', profile, [notes])
    expect(registry.views.find((v) => v.id === 'notes.list')).toBeUndefined()
  })

  it('resolves a view declared in several scopes from the scope a thread is in, once', () => {
    // The same profile on two machines, its notes beside the thread on one and in the pane menu on the other.
    const notes = (where: 'beside' | 'pane'): UiExtension => defineUiExtension({
      name: 'notes', setup(superego) { superego.view('notes.list', { title: `Notes (${where})`, context: 'thread', fits: ['beside', 'pane'], default: where, component: None }) },
    })
    const registry = createRegistry(app, [], () => {})
    const profile = { scope: 'user' as const, name: 'notes', dir: '/home/me/.superego/profiles/notes' }
    registry.installProfile('local', profile, [notes('beside')])
    registry.installProfile('box', profile, [notes('pane')])
    // The probe that gave {"beside":["notes.list","notes.list"]}: each id once, whatever is passed.
    expect(resolveLayout(registry.views, undefined).beside).toEqual(['notes.list'])
    const onLocal = { machine: 'local', thread: { ...thread, profile } }
    const onBox = { machine: 'box', thread: { ...thread, profile } }
    const local = placedFor(registry, undefined, { where: onLocal })
    expect(local.beside).toEqual(['notes.list'])
    expect(local.pane).toEqual([])
    expect(viewsIn(registry, local, 'beside', onLocal).map((v) => [v.title, v.owner.profile?.split('\u0000')[0]])).toEqual([['Notes (beside)', 'local']])
    const box = placedFor(registry, undefined, { where: onBox })
    expect(box.beside).toEqual([])
    expect(paneMenu(registry, box, onBox)).toEqual([{ kind: 'notes.list', title: 'Notes (pane)' }])
    // The user's layout names the view, not a scope: it applies in both.
    expect(placedFor(registry, { place: { 'notes.list': null } }, { where: onBox }).pane).toEqual([])
    // Not the profile's thread, nor the window: none of it.
    expect(placedFor(registry, undefined, { where: { machine: 'local', thread } }).beside).toEqual([])
    expect(placedFor(registry, undefined).beside).toEqual([])
    // A profile's data view, on two machines: once, from the thread's own machine.
    const board = { id: 'notes.board', extension: 'notes', title: 'Board', context: 'thread' as const, fits: ['beside' as const], default: 'beside' as const, value: 'notes.board', profiles: [profile.dir] }
    registry.setDataViews('local', [board])
    registry.setDataViews('box', [board])
    const withBoard = placedFor(registry, undefined, { where: onBox })
    expect(withBoard.beside).toEqual(['notes.board'])
    expect(viewsIn(registry, withBoard, 'beside', onBox).map((v) => v.machines)).toEqual([['box']])
  })
})
