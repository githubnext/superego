// @vitest-environment happy-dom
// The kit's diffs by folder: the rows a list makes (folders joined, sorted, folded), the diffs' order left alone; and the
// view: only the rows on screen in the page, the file being read marked and in view, a page of the list added without
// what's on screen moving, counts as they come (none for a file not counted yet, or counted before a Refresh), worked
// from the keyboard (List more files, the last row, no path of theirs), the picker giving it back, or leaving it where a
// click outside put it.
import { act, createElement as h, useState, type ComponentProps, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DiffFiles, type DiffEntry } from '../src/renderer/diffs/files.ts'
import { FolderView } from '../src/renderer/diffs/folder-view.tsx'
import { folderOf, folderRows, folderTree } from '../src/renderer/diffs/folders.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const entry = (path: string, more: Partial<DiffEntry> = {}): DiffEntry => ({ path, change: 'modified', additions: 4, deletions: 1, ...more })
const HEIGHT = 260
const ROW = 26

describe('its rows', () => {
  const said = (paths: string[], closed: string[] = []) => folderRows(folderTree(paths.map((path) => ({ path }))), new Set(closed))
    .map((r) => `${'  '.repeat(r.depth)}${r.name}${r.files === undefined ? '' : ` (${r.files})`}`)
  const paths = ['src/b.ts', 'src/a.ts', 'README.md', 'packages/app/src/view.tsx', 'packages/app/src/diffs/list.tsx', 'packages/app/src/diffs/files.ts']

  it('puts folders before files, by name, joining one that holds only another', () => {
    const files = Object.freeze(paths.map((path) => Object.freeze({ path })))
    folderTree(files)
    expect(said(paths)).toEqual(['packages/app/src (3)', '  diffs (2)', '    files.ts', '    list.tsx', '  view.tsx', 'src (2)', '  a.ts', '  b.ts', 'README.md'])
  })
  it('leaves out what a closed folder holds; a file and a folder of one name are two rows', () => {
    expect(said(paths, ['packages/app/src/diffs/', 'src/'])).toEqual(['packages/app/src (3)', '  diffs (2)', '  view.tsx', 'src (2)', 'README.md'])
    expect(said(['lib', 'lib/a.ts'])).toEqual(['lib (1)', '  a.ts', 'lib'])
  })
})

describe('going up from a path', () => {
  it('is shorter each time, to nothing, whatever the slashes', () => {
    const up = (path: string) => { const all = []; for (let at = path; at && all.length <= path.length; at = folderOf(at)) all.push(folderOf(at)); return all }
    expect(up('a/b/c.ts')).toEqual(['a/b/', 'a/', ''])
    expect(up('/more')).toEqual(['/', ''])
    expect(up('/')).toEqual([''])
    expect(up('a//b')).toEqual(['a//', 'a/', ''])
    expect(folderRows(folderTree([{ path: '/x' }]), new Set())).toHaveLength(2)
  })
})

/** The view as `useDiffFolders` has it shown: the folders closed kept outside it. */
function Shown({ picker, close, button, ...props }: Omit<ComponentProps<typeof FolderView>, 'folders'> & { picker: boolean; close(): void; button: RefObject<HTMLElement | null> }) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const fold = (folder: string) => setClosed((was) => new Set(was.has(folder) ? [...was].filter((f) => f !== folder) : [...was, folder]))
  return h(FolderView, { ...props, folders: { shown: picker ? 'picker' : 'beside', closed, fold, close, button, toggle() {}, fit() {} } })
}

describe('its view', () => {
  let root: Root
  let diffs: RefObject<HTMLElement | null>
  let opener: HTMLButtonElement
  let top: string | undefined
  const onPick = vi.fn()
  const onClose = vi.fn()
  const onMore = vi.fn()
  beforeEach(() => {
    document.body.innerHTML = '<button></button><textarea></textarea><section tabindex="-1"></section><main></main>'
    opener = document.querySelector('button')!
    diffs = { current: document.querySelector('section') }
    root = createRoot(document.querySelector('main')!)
    top = undefined
    // happy-dom lays nothing out: the tree is ten rows tall.
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(HEIGHT)
  })
  afterEach(async () => { await act(async () => root.unmount()); vi.restoreAllMocks(); vi.clearAllMocks() })

  const list = () => document.querySelector<HTMLElement>('.diffs-folders__list')!
  const rows = () => [...document.querySelectorAll<HTMLElement>('.diffs-folders__row')]
  const row = (name: string) => rows().find((r) => r.querySelector('.diffs-folders__name')!.textContent === name)
  const marked = () => rows().filter((r) => r.getAttribute('aria-selected') === 'true').map((r) => r.querySelector('.diffs-folders__name')!.textContent)
  const here = () => document.getElementById(list().getAttribute('aria-activedescendant') ?? '')?.querySelector('.diffs-folders__name')!.textContent
  const draw = (files: DiffFiles, more: { held?: string; picker?: boolean; paged?: boolean } = {}) => act(async () => root.render(h(Shown, {
    files, diffs, held: more.held, atTop: () => top, picker: more.picker ?? false, onPick, close: onClose, button: { current: opener }, onMore: more.paged ? onMore : undefined,
  })))
  const scrollTree = (to: number) => act(async () => { list().scrollTop = to; list().dispatchEvent(new Event('scroll')) })
  const read = (path: string) => act(async () => { top = path; diffs.current!.dispatchEvent(new Event('scroll')); await new Promise((done) => requestAnimationFrame(done)) })
  const key = (name: string) => act(async () => { list().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) })
  const y = (name: string) => { const all = rows(); const pad = Number.parseFloat((list().firstElementChild as HTMLElement).style.paddingTop); return pad + all.indexOf(row(name)!) * ROW - list().scrollTop }
  const many = (n: number, folder = 'src') => Array.from({ length: n }, (_, i) => entry(`${folder}/f${String(i).padStart(5, '0')}.ts`))
  const listOf = (files: DiffEntry[], fetch: ConstructorParameters<typeof DiffFiles>[0] = async () => undefined) => { const made = new DiffFiles(fetch); made.set(files, 'one'); return made }

  it('draws only the rows on screen, of 10,000', async () => {
    await draw(listOf(many(10_000)))
    expect(rows().length).toBeLessThan(30)
    await scrollTree(5_000 * ROW)
    expect(rows().length).toBeLessThan(30)
    expect(row('f05000.ts')).toBeDefined()
  })

  it('marks the file being read and keeps it in view as the diffs scroll, leaving the tree be otherwise', async () => {
    await draw(listOf(many(500)), {})
    await read('src/f00300.ts')
    expect(marked()).toEqual(['f00300.ts'])
    expect(y('f00300.ts')).toBeGreaterThanOrEqual(0)
    expect(y('f00300.ts')).toBeLessThanOrEqual(HEIGHT - ROW)
    // Scrolled away in the tree: the same file read on doesn't take it back.
    await scrollTree(0)
    await read('src/f00300.ts')
    expect(list().scrollTop).toBe(0)
  })

  it('marks the file gone to over the one at the top, until it leaves the list', async () => {
    const files = listOf(many(5))
    top = 'src/f00003.ts'
    await draw(files, { held: 'src/f00004.ts' })
    expect(marked()).toEqual(['f00004.ts'])
    await act(async () => files.set(many(4), 'two'))
    expect(marked()).toEqual(['f00003.ts'])
  })

  it('marks the closed folder a file is in', async () => {
    top = 'src/f00001.ts'
    await draw(listOf(many(3)))
    await act(async () => row('src')!.click())
    expect(rows()).toHaveLength(1)
    expect(marked()).toEqual(['src'])
  })

  it('adds a page of the list without what it shows moving; its last row asks for the next', async () => {
    const files = listOf(many(100, 'src'))
    top = 'src/f00050.ts'
    await draw(files, { paged: true })
    await read('src/f00050.ts')
    const before = y('f00050.ts')
    await act(async () => files.append(many(100, 'app')))
    expect(y('f00050.ts')).toBe(before)
    // The marked file scrolled away: the first row on screen stays instead.
    await scrollTree(150 * ROW)
    const first = rows()[6]!.querySelector('.diffs-folders__name')!.textContent!
    expect(y(first)).toBe(0)
    await act(async () => files.append(many(100, 'lib')))
    expect(y(first)).toBe(0)
    await act(async () => list().focus())
    await key('End')
    expect(here()).toBe('List more files')
    await key('Enter')
    expect(onMore).toHaveBeenCalledOnce()
    expect(onPick).not.toHaveBeenCalled()
  })

  it('takes List more files for no path: Left and Up from it, and the arrows still at the end once the last page is listed', async () => {
    const files = listOf([entry('src/a.ts'), entry('src/b.ts')])
    top = 'src/a.ts'
    await draw(files, { paged: true })
    await act(async () => list().focus())
    await key('End')
    await key('ArrowLeft')
    await key('ArrowRight')
    expect(here()).toBe('List more files')
    await key('ArrowUp')
    expect(here()).toBe('b.ts')
    await key('End')
    await key('Enter')
    expect(onMore).toHaveBeenCalledOnce()
    // A page with another to come: still on it, to ask again.
    await act(async () => files.append([entry('src/c.ts')]))
    expect(here()).toBe('List more files')
    // The last: its row is gone.
    await act(async () => files.append([entry('z.ts')]))
    await draw(files)
    expect(row('List more files')).toBeUndefined()
    expect(here()).toBe('z.ts')
    await key('ArrowUp')
    expect(here()).toBe('c.ts')
  })

  it('counts a file as its patch does: nothing before it, or from before a Refresh', async () => {
    let lines = 7
    const files = listOf([entry('new.ts', { change: 'added', additions: 0, deletions: 0, uncounted: true }), entry('old.ts')], async (_from, chunk) => chunk.map(() => ({ patch: '@@ -0,0 +1 @@\n+a', additions: lines })))
    const stat = (name: string) => row(name)!.querySelector('.diffs-file__stat')?.textContent
    await draw(files)
    expect([stat('new.ts'), stat('old.ts')]).toEqual([undefined, '+4 −1'])
    await act(async () => files.toggle(0, true))
    expect(stat('new.ts')).toBe('+7 −0')
    lines = 9
    await act(async () => files.set([{ ...files.files[0]! }, entry('old.ts', { additions: 5 })], 'two'))
    expect([stat('new.ts'), stat('old.ts')]).toEqual([undefined, '+5 −1'])
    await act(async () => files.toggle(0, true))
    expect(stat('new.ts')).toBe('+9 −0')
  })

  it('is worked from the keyboard: rows, folders, a file picked', async () => {
    await draw(listOf([entry('src/a.ts'), entry('src/b.ts'), entry('z.ts')]))
    await act(async () => list().focus())
    expect(here()).toBe('src')
    await key('ArrowRight')
    await key('ArrowDown')
    expect(here()).toBe('b.ts')
    await key('Enter')
    expect(onPick).toHaveBeenLastCalledWith('src/b.ts')
    await key('ArrowLeft')
    expect(here()).toBe('src')
    await key('ArrowLeft')
    expect(row('b.ts')).toBeUndefined()
    await key('ArrowDown')
    expect(here()).toBe('z.ts')
    // Beside the diffs, it stays: Escape hands them the keyboard.
    await key('Escape')
    expect(document.activeElement).toBe(diffs.current)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('takes the keyboard as a picker, and gives it back: Escape to what opened it, a file picked to the diffs', async () => {
    const files = listOf([entry('a.ts'), entry('b.ts')])
    opener.focus()
    await draw(files, { picker: true })
    expect(document.activeElement).toBe(list())
    await key('Escape')
    expect(document.activeElement).toBe(opener)
    expect(onClose).toHaveBeenCalledOnce()
    await act(async () => list().focus())
    await act(async () => row('b.ts')!.click())
    expect(onPick).toHaveBeenCalledWith('b.ts')
    expect(document.activeElement).toBe(diffs.current)
    expect(onClose).toHaveBeenCalledTimes(2)
    // Clicked elsewhere, it closes, the keyboard where the click put it; but not on Folders, which closes it itself.
    onClose.mockClear()
    const clicked = (el: HTMLElement) => act(async () => { el.focus(); el.click() })
    const gone = () => act(async () => root.render(null))
    await draw(files, { picker: true })
    await act(async () => opener.click())
    expect(onClose).not.toHaveBeenCalled()
    await clicked(document.querySelector('textarea')!)
    expect(onClose).toHaveBeenCalledOnce()
    await gone()
    expect(document.activeElement).toBe(document.querySelector('textarea'))
    // Over the diffs, which it covers: theirs.
    await draw(files, { picker: true })
    const away = document.querySelector<HTMLElement>('.diffs-folders__away')!
    expect(away.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))).toBe(false)
    await act(async () => away.click())
    await gone()
    expect(document.activeElement).toBe(diffs.current)
    // Gone while it has the keyboard (the pane made wider): the diffs have it.
    await draw(files)
    await act(async () => list().focus())
    await gone()
    expect(document.activeElement).toBe(diffs.current)
  })
})
