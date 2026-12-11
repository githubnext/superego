// @vitest-environment happy-dom
// `pane:<kind>` links: a pane a message names (`[the board](pane:board)`), drawn with its kind's icon and opened beside
// the thread through `pane.open` (which finds the same pane where it's open, for the window to bring forward). A kind
// the thread hasn't, or one that only opens on something to show, is struck through, saying why, and opens nothing.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { defineApp, type ThreadInfo } from '@superegotools/protocol'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { createRegistry, RegistryProvider, type Registry } from '../src/renderer/registry.tsx'
import { linkHandler, linkSchemes } from '../src/renderer/lookups.ts'
import { follow, LinkPlace, paneToOpen, registerLinks, useLinkPlace, type LinkPlaceValue } from '../src/renderer/links.tsx'
import { Markdown } from '../src/renderer/Markdown.tsx'
import type { MachineEntry } from '../src/shared/bridge.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const app = defineApp({ name: 'superego', id: 'superego' })
const profile = { scope: 'user' as const, name: 'lead', dir: '/home/me/.superego/profiles/lead' }
const thread = (withProfile = false): ThreadInfo => ({
  id: 't1', title: 't', cwd: '/home/me/work', createdAt: 0, activeAt: 0, project: { root: '/home/me/work', name: 'work' }, status: { state: 'idle' },
  ...(withProfile ? { profile } : {}),
})
const local: MachineEntry = { id: 'local', label: 'This computer', state: 'connected', features: [] }
const View = () => null
const Shapes = (props: { 'aria-hidden'?: boolean }) => h('svg', { ...props, 'data-icon': 'shapes' })

let opened: { id: string; params: unknown; options: unknown }[] = []
function registry(): Registry {
  opened = []
  const r = createRegistry(app, [], (core) => {
    registerLinks(core)
    core.pane('canvas', { title: 'Canvas', icon: Shapes, component: View, menu: true })
    core.pane('editor', { title: 'Editor', component: View, fallback: true })
  })
  // The profile's own pane kind, with no icon: in its own threads only.
  r.installProfile('local', profile, [defineUiExtension({ name: 'board', setup: (s) => s.pane('lead-board', { title: 'Board', component: View, menu: true }) })])
  vi.spyOn(r.router, 'dispatch').mockImplementation(async (id, params, options) => { opened.push({ id, params, options }); return undefined })
  return r
}

let place: LinkPlaceValue
function Probe({ text, withProfile }: { text: string; withProfile: boolean }) {
  place = useLinkPlace(local, thread(withProfile), { source: 'thread' })
  return h(LinkPlace.Provider, { value: place }, h(Markdown, { text }))
}
let unmount: (() => Promise<void>) | undefined
afterEach(async () => { await unmount?.(); unmount = undefined })
async function mount(r: Registry, text: string, withProfile = false) {
  const element = document.createElement('div')
  const root = createRoot(element)
  await act(() => root.render(h(RegistryProvider, { registry: r, children: h(Probe, { text, withProfile }) })))
  unmount = () => act(async () => root.unmount())
  return element
}
const link = (element: HTMLElement, text: string) => [...element.querySelectorAll<HTMLAnchorElement>('a.md__pane-ref')].find((a) => a.textContent === text)!
const click = (a: HTMLElement) => act(async () => { a.click(); await new Promise((resolve) => setTimeout(resolve, 0)) })

it('says which pane kind a link opens for a thread: one it has that shows something by itself, else why not', () => {
  const r = registry()
  expect(paneToOpen(r, 'canvas', { machine: 'local', thread: thread() })).toMatchObject({ pane: { kind: 'canvas' } })
  expect(paneToOpen(r, 'editor', { machine: 'local', thread: thread() })).toEqual({ problem: 'this pane opens only on something to show' })
  expect(paneToOpen(r, 'nope', { machine: 'local', thread: thread() })).toEqual({ problem: 'no nope pane here' })
  expect(paneToOpen(r, '', { machine: 'local', thread: thread() })).toEqual({ problem: 'no such pane here' })
  // A profile's kind, in its own threads only.
  expect(paneToOpen(r, 'lead-board', { machine: 'local', thread: thread(true) })).toMatchObject({ pane: { kind: 'lead-board' } })
  expect(paneToOpen(r, 'lead-board', { machine: 'local', thread: thread() })).toEqual({ problem: 'no lead-board pane here' })
})

it('claims pane: links only where panes open, keeping them in HTML; and names them in ⌃O’s list', () => {
  const r = registry()
  expect(linkHandler(r, 'pane:canvas', 'link', {})).toBeUndefined()
  expect(linkHandler(r, 'pane:canvas', 'code', { machine: 'local', thread: thread(), openPane: async () => undefined })).toBeUndefined()
  const handler = linkHandler(r, 'pane:canvas', 'link', { machine: 'local', thread: thread(), openPane: async () => undefined })
  expect(handler?.target?.('pane:canvas', 'link')).toBe('canvas pane')
  expect(linkSchemes(r, { machine: 'local', thread: thread() })).toContain('pane')
})

it('draws a pane link with its kind’s icon, and opens it beside the thread', async () => {
  const r = registry()
  const element = await mount(r, 'See [the canvas](pane:canvas) and [the board](pane:lead-board).', true)
  const canvas = link(element, 'the canvas')
  expect(canvas.querySelector('svg')?.dataset.icon).toBe('shapes')
  expect(canvas.title).toBe('Canvas')
  expect(canvas.classList.contains('md__file--missing')).toBe(false)
  // A kind with no icon of its own: a pane's.
  expect(link(element, 'the board').querySelector('svg')).not.toBeNull()
  await click(canvas)
  expect(opened).toEqual([{ id: 'pane.open', params: { thread: 't1', kind: 'canvas' }, options: { machine: 'local', source: 'thread' } }])
  await click(link(element, 'the board'))
  expect(opened.at(-1)?.params).toEqual({ thread: 't1', kind: 'lead-board' })
})

it('strikes through a pane the thread hasn’t, or one that needs something to show, and opens nothing', async () => {
  const r = registry()
  const element = await mount(r, '[the board](pane:lead-board) and [an editor](pane:editor)')
  const board = link(element, 'the board')
  expect(board.classList.contains('md__file--missing')).toBe(true)
  expect(board.title).toBe('lead-board: no lead-board pane here')
  expect(board.querySelector('svg')).toBeNull()
  expect(link(element, 'an editor').title).toBe('Editor: this pane opens only on something to show')
  await click(board)
  await click(link(element, 'an editor'))
  expect(opened).toEqual([])
  // Followed from ⌃O's list: why not, the same.
  expect(await follow(linkHandler(r, 'pane:lead-board', 'link', place)!, 'pane:lead-board', 'link', place, false)).toBe('no lead-board pane here')
})

it('says why, when opening the pane failed', async () => {
  const r = registry()
  const element = await mount(r, '[the canvas](pane:canvas)')
  vi.mocked(r.router.dispatch).mockRejectedValueOnce(new Error('The window is not ready'))
  await click(link(element, 'the canvas'))
  expect(link(element, 'the canvas').classList.contains('md__file--missing')).toBe(true)
  expect(link(element, 'the canvas').title).toBe('Canvas: The window is not ready')
})
