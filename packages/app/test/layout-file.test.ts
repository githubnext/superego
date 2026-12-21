// The layout as text: layout.json read and checked, applied as it's saved, the last good layout kept through a mistake,
// and changes made in the window written back, with the views listed at its head.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemorySettingsStore, SettingsRegistry } from '@superegotools/settings'
import { bodyOf, LayoutFile, layoutHead, withComments } from '../src/main/layout-file.ts'
import { LAYOUT_SETTING } from '../src/shared/app-settings.ts'
import { parseLayout, type LayoutView } from '../src/shared/layout.ts'

// Each time the file is put in place (written to a file beside it, then renamed over it).
const renames = vi.hoisted(() => ({ count: 0 }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, rename: (...args: Parameters<typeof fs.rename>) => { renames.count++; return fs.rename(...args) } }
})

const views: LayoutView[] = [
  { id: 'threads.details', title: 'Thread details', fits: ['beside', 'pane'] },
  { id: 'clock.time', title: 'Clock', fits: ['titlebar', 'header'], default: 'titlebar', narrow: 'header' },
]

describe('reading a layout', () => {
  it('reads JSON under a head of comments, and nothing as no changes', () => {
    expect(parseLayout(`${layoutHead(views)}{ "place": { "threads.details": "beside" } }`, views)).toEqual({ layout: { place: { 'threads.details': 'beside' } } })
    expect(parseLayout('// just comments\n', views)).toEqual({ layout: {} })
  })

  it('says what is wrong: bad JSON, not a layout, an unknown place, a place a view does not fit', () => {
    expect(parseLayout('{ "place": ', views)).toMatchObject({ problem: expect.stringMatching(/^Not JSON/) })
    expect(parseLayout('{ "rail": [] }', views)).toMatchObject({ problem: expect.stringMatching(/^Not a layout/) })
    expect(parseLayout('{ "order": { "dock": [] } }', views)).toEqual({ problem: 'no place "dock"' })
    expect(parseLayout('{ "narrow": { "place": { "clock.time": "beside" } } }', views)).toEqual({ problem: `clock.time doesn't fit "beside" (only titlebar, header)` })
    // The places gone with the rail aren't a problem: dropped.
    expect(parseLayout('{ "place": { "clock.time": "rail" }, "order": { "drawer": ["clock.time"] } }', views)).toEqual({ layout: {} })
    // Not knowing the views yet, any id goes.
    expect(parseLayout('{ "place": { "nope.view": "beside" } }')).toEqual({ layout: { place: { 'nope.view': 'beside' } } })
  })

  it('applies a view that is not there now, noting it, so it is placed again when it is back', () => {
    expect(parseLayout('{ "place": { "nope.view": "beside" }, "order": { "pane": ["gone.too", "threads.details"] } }', views))
      .toEqual({ layout: { place: { 'nope.view': 'beside' }, order: { pane: ['gone.too', 'threads.details'] } }, missing: ['nope.view', 'gone.too'] })
  })

  it('keeps the comments typed in the body, by the line they were above', () => {
    const body = '// mine\n{\n  "place": {\n    // the details beside\n    "threads.details": "beside"\n  }\n}\n// the end\n'
    expect(withComments(body, { place: { 'threads.details': 'pane', 'clock.time': null } }))
      .toBe('// mine\n{\n  "place": {\n    // the details beside\n    "threads.details": "pane",\n    "clock.time": null\n  }\n}\n// the end\n')
    expect(bodyOf(`${layoutHead(views)}\n// mine\n{}`)).toBe('// mine\n{}')
  })

  it('lists the views and the places each fits at the head', () => {
    const head = layoutHead(views)
    expect(head).toContain('//   clock.time       titlebar, header; titlebar, on a phone header  (Clock)')
    expect(head).toContain('//   threads.details  beside, pane; none  (Thread details)')
    expect(head.split('\n').filter(Boolean).every((line) => line.startsWith('//'))).toBe(true)
  })
})

describe('the layout file', () => {
  let dir: string
  let settings: SettingsRegistry
  let file: LayoutFile
  const wait = async (check: () => boolean) => {
    for (let i = 0; i < 250 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 20))
    expect(check()).toBe(true)
  }
  const layout = () => JSON.stringify(settings.get('app.layout'))
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'layout-file-'))
    settings = new SettingsRegistry(new MemorySettingsStore({ 'app.layout': { place: { 'clock.button': null } } }))
    settings.register({ id: 'appearance', title: 'Appearance', settings: [LAYOUT_SETTING] })
    file = new LayoutFile(dir, settings)
    await file.start()
    await file.setViews('w1', views)
  })
  afterEach(() => { file.stop(); rmSync(dir, { recursive: true, force: true }) })

  it('is written from the setting when there is none, readable, with the views at its head', () => {
    const text = readFileSync(join(dir, 'layout.json'), 'utf8')
    expect(text).toContain('//   threads.details')
    expect(text).toContain('{\n  "place": {\n    "clock.button": null\n  }\n}\n')
  })

  it('applies a save at once, keeps the last good layout through a mistake, and forgets the note once fixed', async () => {
    writeFileSync(file.path, '{ "place": { "threads.details": "beside" } }')
    await wait(() => layout() === '{"place":{"threads.details":"beside"}}')
    writeFileSync(file.path, '{ "place": { "threads.details": "asid')
    await wait(() => file.problem?.startsWith('Not JSON') ?? false)
    expect(layout()).toBe('{"place":{"threads.details":"beside"}}')
    writeFileSync(file.path, '{ "place": { "threads.details": "header" } }')
    await wait(() => file.problem?.startsWith(`threads.details doesn't fit`) ?? false)
    expect(layout()).toBe('{"place":{"threads.details":"beside"}}')
    // A view no window has now: applied, and noted.
    writeFileSync(file.path, '{ "place": { "threads.detail": "beside" } }')
    await wait(() => layout() === '{"place":{"threads.detail":"beside"}}')
    expect(file.problem).toBeUndefined()
    expect(file.missing).toEqual(['threads.detail'])
    await file.setViews('w2', [{ id: 'threads.detail', title: 'Another window\'s', fits: ['beside'] }])
    expect(file.missing).toBeUndefined()
    writeFileSync(file.path, '{}')
    await wait(() => layout() === '{}')
    expect(file.problem).toBeUndefined()
  })

  it("doesn't write as a window closes, and clears what writes cut off by a quit left", async () => {
    await file.setViews('w1', views)
    const before = renames.count
    file.closed('w1')
    await file.read()
    expect(renames.count).toBe(before)
    file.stop()
    // A quit's write, cut off: a gone app's temporary file, and a running one's (this test's own parent) kept.
    const gone = `${file.path}.999999.tmp`, running = `${file.path}.${process.ppid}.tmp`
    writeFileSync(gone, '')
    writeFileSync(running, '')
    const again = new LayoutFile(dir, settings)
    await again.start()
    again.stop()
    expect(existsSync(gone)).toBe(false)
    expect(existsSync(running)).toBe(true)
  })

  it('writes changes made in the window back', async () => {
    await settings.set('app.layout', { place: { 'threads.details': 'pane' } })
    await wait(() => readFileSync(file.path, 'utf8').includes('"threads.details": "pane"'))
    expect(readFileSync(file.path, 'utf8')).toContain('// Views')
  })

  it('writes a change once, though it hears of it more than once before writing', async () => {
    // Any setting's change is heard: two before the first write runs, and the second mustn't write over a save made
    // since.
    const before = renames.count
    await settings.set('app.layout', { place: { 'threads.details': 'pane' } })
    settings.invalidate()
    await new Promise((resolve) => setImmediate(resolve))
    await file.read()
    expect(readFileSync(file.path, 'utf8')).toContain('"threads.details": "pane"')
    expect(renames.count - before).toBe(1)
  })

  it("keeps the window's change when the file is read as it's written", async () => {
    // A look at the file (as the watcher has every so often) in the middle of writing it.
    const set = settings.set('app.layout', { place: { 'threads.details': 'pane' } })
    await new Promise((resolve) => setImmediate(resolve))
    await Promise.all([set, file.read()])
    expect(layout()).toBe('{"place":{"threads.details":"pane"}}')
    expect(readFileSync(file.path, 'utf8')).toContain('"threads.details": "pane"')
  })

  it("keeps the window's change made as the views change", async () => {
    // The views change (a window lays itself out anew) and, while the file is put right for them, the window moves a
    // view: the file as it was read then is older than that, and mustn't undo it.
    const viewed = file.setViews('w1', [...views, { id: 'files.folder', title: 'Files', fits: ['beside', 'pane'] }])
    await new Promise((resolve) => setImmediate(resolve))
    await Promise.all([viewed, settings.set('app.layout', { place: { 'threads.details': 'pane' } })])
    await wait(() => readFileSync(file.path, 'utf8').includes('"threads.details": "pane"'))
    expect(layout()).toBe('{"place":{"threads.details":"pane"}}')
  })

  it('leaves a file that does not read as typed when the window changes the layout', async () => {
    writeFileSync(file.path, '{ "place": { "threads.details": "asi')
    await wait(() => file.problem?.startsWith('Not JSON') ?? false)
    await settings.set('app.layout', { place: { 'threads.details': 'pane' } })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(readFileSync(file.path, 'utf8')).toBe('{ "place": { "threads.details": "asi')
    expect(file.problem).toMatch(/^Not JSON/)
  })

  it('keeps comments typed in the file when the window changes the layout', async () => {
    writeFileSync(file.path, `${layoutHead(views)}\n// mine\n{ "place": { "clock.time": null } }\n`)
    // Read as saved (what the watcher does once it hears of it): a change from the window before then finds the file
    // saved since, and takes the file's side.
    await file.read()
    await settings.set('app.layout', { place: { 'threads.details': 'pane' } })
    await wait(() => readFileSync(file.path, 'utf8').includes('"threads.details": "pane"'))
    expect(readFileSync(file.path, 'utf8')).toContain('\n\n// mine\n{\n')
  })

  it('keeps what was typed when the views change, putting only the head anew', async () => {
    writeFileSync(file.path, '// mine\n{ "place": { "threads.details": "beside" } }  ')
    await wait(() => layout() === '{"place":{"threads.details":"beside"}}')
    await file.setViews('w1', [...views, { id: 'files.folder', title: 'Files', fits: ['beside', 'pane'] }])
    const text = readFileSync(file.path, 'utf8')
    expect(text).toContain('//   files.folder')
    expect(text.endsWith('{ "place": { "threads.details": "beside" } }  ')).toBe(true)
  })
})
