// The rail's buttons in the user's order, new ones at the end; ⌘1–⌘9 go to them as they stand, through actions the keymap
// can rebind.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineApp } from '@superego/protocol'
import { coreActions, type WindowContext } from '../src/renderer/actions.tsx'
import { bindings, conflicts } from '../src/shared/shortcuts.ts'
import { moveBefore, RAIL_TABS, railItems, railTabs, tabAction, withNewAtEnd, type RailTab } from '../src/renderer/rail-tabs.ts'

const app = defineApp({ name: 'superego', id: 'superego' })
const actions = coreActions(app)
const tabsAction = (n: number) => actions.find((a) => a.id === tabAction(n))!

describe("the rail's tabs", () => {
  it('are ⌘1 to ⌘9, an action each, with no clash among the shell\'s own shortcuts', () => {
    expect(Array.from({ length: RAIL_TABS }, (_, i) => tabsAction(i + 1).keys)).toEqual(['mod+1', 'mod+2', 'mod+3', 'mod+4', 'mod+5', 'mod+6', 'mod+7', 'mod+8', 'mod+9'])
    expect(tabsAction(1).title).toBe('Go to rail tab 1')
  })

  // Off macOS ⌃ is the command key: the shell's ⌃ shortcuts (⌃I, ⌃T) give way to its mod ones there, never two on a key.
  afterEach(() => { vi.unstubAllGlobals() })
  it.each(['MacIntel', 'Win32', 'Linux x86_64'])('leave no two of the shell\'s own shortcuts on one key, on %s', (platform) => {
    vi.stubGlobal('navigator', { platform })
    expect(conflicts(bindings(actions, undefined))).toEqual(new Map())
  })

  it('stand in the user\'s order, the rail\'s views and the sidebars together; the rest after, as the layout puts them', () => {
    const rail = [{ id: 'ego.button' }, { id: 'board.button' }]
    const sidebars = [{ id: 'threads.list' }, { id: 'files.folder' }]
    expect(railItems(rail, sidebars).map((i) => `${i.kind}:${i.view.id}`)).toEqual(['rail:ego.button', 'rail:board.button', 'sidebar:threads.list', 'sidebar:files.folder'])
    expect(railItems(rail, sidebars, ['threads.list', 'gone.view', 'ego.button']).map((i) => i.view.id)).toEqual(['threads.list', 'ego.button', 'board.button', 'files.folder'])
  })

  it('add a button new to the rail at the end, and move one before another, or to the end', () => {
    expect(withNewAtEnd(undefined, ['ego.button', 'threads.list'])).toEqual(['ego.button', 'threads.list'])
    expect(withNewAtEnd(['threads.list', 'gone.view'], ['ego.button', 'threads.list', 'new.view'])).toEqual(['threads.list', 'gone.view', 'ego.button', 'new.view'])
    expect(withNewAtEnd(['threads.list', 'ego.button'], ['ego.button', 'threads.list'])).toBeUndefined()
    expect(moveBefore(['a', 'b', 'c', 'd'], 'd', 'b')).toEqual(['a', 'd', 'b', 'c'])
    expect(moveBefore(['a', 'b', 'c', 'd'], 'a', undefined)).toEqual(['b', 'c', 'd', 'a'])
    expect(moveBefore(['a', 'b', 'c'], 'b', 'gone')).toEqual(['a', 'c', 'b'])
  })

  it('go to the buttons as they stand: an action run, a sidebar shown, a button with no action pressed; one whose action isn\'t offered has no number', () => {
    const run = vi.fn()
    const show = vi.fn()
    const press = vi.fn()
    const rail = [{ id: 'ego.button', action: 'ego.open' }, { id: 'board.button' }, { id: 'other.button', action: 'other.open' }]
    const sidebars = [{ id: 'threads.list' }, { id: 'files.folder' }]
    const items = railItems(rail, sidebars, ['threads.list', 'board.button'])
    const tabs = railTabs(items, { offered: (action) => action !== 'other.open', run, show, press })
    expect(tabs.map((t) => t.id)).toEqual(['threads.list', 'board.button', 'ego.button', 'files.folder'])
    tabs[0]!.open()
    expect(show).toHaveBeenCalledWith(sidebars[0])
    tabs[1]!.open()
    expect(press).toHaveBeenCalledWith(rail[1])
    tabs[2]!.open()
    expect(run).toHaveBeenCalledWith('ego.open')
  })

  it('number nine at most', () => {
    const sidebars = Array.from({ length: 12 }, (_, i) => ({ id: `s.v${i}` }))
    const tabs = railTabs(railItems([], sidebars), { offered: () => true, run() {}, show() {}, press() {} })
    expect(tabs.map((t) => t.id)).toEqual(sidebars.slice(0, 9).map((s) => s.id))
  })

  it('a number opens its tab, and is offered only while there is one', () => {
    const open = [vi.fn(), vi.fn()]
    const tabs: RailTab[] = open.map((fn, i) => ({ id: `t.${i}`, open: fn }))
    const context = { railTabs: () => tabs } as unknown as WindowContext
    void tabsAction(2).run({} as never, context)
    expect(open[1]).toHaveBeenCalledOnce()
    expect(open[0]).not.toHaveBeenCalled()
    expect(tabsAction(2).when?.(context)).toBe(true)
    expect(tabsAction(3).when?.(context)).toBe(false)
  })
})
