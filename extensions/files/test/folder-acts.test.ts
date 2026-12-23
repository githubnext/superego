// @vitest-environment happy-dom
// A folder pane read and revealed in (pane-acts): a read is the tree as shown (by path, the folders open, the one
// selected); a reveal opens the folders on the way to a file, selects and marks it, says what the agent showed (Back
// puts the tree back), opens nothing; a path outside the pane's folder or not on disk is refused, saying why, and said
// in the pane. And the kind against the conformance fixtures.
import { afterEach, expect, it } from 'vitest'
import { askPane, checkPaneKind, fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import files from '../src/ui.tsx'
import { about, ENTRIES, FOLDER, type FolderEntries } from '../src/shared.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const thread = testThread({ id: 't1', cwd: '/home/me/dev/app' })
const disk: Record<string, FolderEntries['entries']> = {
  src: [{ name: 'panes', folder: true }, { name: 'main.ts', folder: false }],
  'src/panes': [{ name: 'deep', folder: true }, { name: 'folder.tsx', folder: false }],
  'src/panes/deep': [{ name: 'acts.ts', folder: false }],
  // Long names: more than a read holds, in characters before rows.
  wide: Array.from({ length: 150 }, (_, i) => ({ name: `${String(i).padStart(3, '0')}-${'a-very-long-generated-module-name-'.repeat(4)}.ts`, folder: false })),
}
const machine = () => fakeMachine({
  threads: [thread],
  methods: {
    [ENTRIES]: ({ path }: { path: string }) => { const entries = disk[path]; if (!entries) throw new Error(`${path} isn't there`); return { entries } },
    'pane.open': () => { throw new Error('a reveal opens nothing') },
  },
})
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

it('reads the tree as shown, reveals a file deep in it (marked, nothing opened), and puts it back', async () => {
  ui = await mountUi({ extensions: [files], machines: [machine()] })
  const pane = await ui.render({ thread: 't1', pane: { kind: FOLDER, params: { path: 'src' } } })
  await ui.until(() => pane.text().includes('main.ts'))
  const ask = (act: string, args?: Record<string, string>) => askPane(ui!, { thread: 't1', pane: 'pane-1', act, ...(args ? { args } : {}) })

  expect(await ask('read')).toMatchObject({ ok: true, text: [
    'Pane pane-1 (folder): src/, as a tree: 2 rows, 0 folders open.',
    'Selected: nothing.',
    'On screen: none (the pane is out of sight).',
    'Rows, as shown, by path in the working folder (a folder ends in /):',
    'src/panes/',
    'src/main.ts',
  ].join('\n') })

  expect(await ask('reveal', { path: 'src/panes/deep/acts.ts' })).toMatchObject({
    ok: true, text: "Showing src/panes/deep/acts.ts in pane pane-1's tree, selected and marked, 2 folders on the way opened (src/panes/, src/panes/deep/); nothing opened, the keyboard stays where it was.",
  })
  expect($('.files-tree__row.is-marked.is-current')?.dataset.path).toBe('src/panes/deep/acts.ts')
  expect($('.pane-moved')?.textContent).toContain('Shown by the agent: src/panes/deep/acts.ts')
  const read = await ask('read')
  expect(read?.ok && read.text).toContain('Selected: src/panes/deep/acts.ts.')
  expect(read?.ok && read.text).toContain('src/panes/ (open)\n  src/panes/deep/ (open)\n    src/panes/deep/acts.ts (selected, marked)\n  src/panes/folder.tsx\nsrc/main.ts')

  // Back: the tree as it was.
  $('.pane-moved__back')!.click()
  await ui.until(() => !$('.files-tree__row[data-path="src/panes/deep"]') && !$('.pane-moved'), 'the tree put back')
  expect($('.is-marked')).toBeNull()

  // A folder: opened too.
  expect(await ask('reveal', { path: 'src/panes/' })).toMatchObject({ ok: true, text: expect.stringContaining('Showing src/panes/ in pane') })
  await ui.until(() => Boolean($('.files-tree__row[data-path="src/panes/folder.tsx"]')), 'its files')
  // The user's click in the pane takes it over: mark and note gone.
  $('.files-tree__row[data-path="src/main.ts"]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  await ui.until(() => !$('.pane-moved') && !$('.is-marked'), 'left to the user')
})

it('reads a tree too long to tell in full by its first rows, saying how many more', async () => {
  ui = await mountUi({ extensions: [files], machines: [machine()] })
  const pane = await ui.render({ thread: 't1', pane: { kind: FOLDER, params: { path: 'wide' } } })
  await ui.until(() => pane.text().includes('149-'))
  const read = await askPane(ui, { thread: 't1', pane: 'pane-1', act: 'read' })
  const text = read?.ok ? read.text : ''
  expect(text.length).toBeLessThanOrEqual(12_000)
  expect(text).toContain('wide/000-')
  expect(text).toMatch(/\n… and \d+ more rows\.$/)
})

it('refuses a path outside its folder or not there, saying why, in the pane too', async () => {
  ui = await mountUi({ extensions: [files], machines: [machine()] })
  const pane = await ui.render({ thread: 't1', pane: { kind: FOLDER, params: { path: 'src' } } })
  await ui.until(() => pane.text().includes('main.ts'))
  const reveal = (path: string) => askPane(ui!, { thread: 't1', pane: 'pane-1', act: 'reveal', args: { path } })
  expect(await reveal('docs/a.md')).toMatchObject({ ok: false, refused: 'invalid', message: "Pane pane-1 shows src/ only: docs/a.md isn't in it." })
  expect(await reveal('src/../../etc/passwd')).toMatchObject({ ok: false, refused: 'invalid', message: "src/../../etc/passwd isn't a path in the working folder: give it from there (src/a.ts)." })
  expect(await reveal('src')).toMatchObject({ ok: false, refused: 'invalid', message: 'src is the folder pane pane-1 shows: name a file or folder in it.' })
  expect(await reveal('src/panes/gone.ts')).toEqual({ ok: false, refused: 'invalid', message: "There's no gone.ts in src/panes/." })
  expect(await reveal('src/nowhere/x.ts')).toEqual({ ok: false, refused: 'invalid', message: "Couldn't read src/nowhere/: src/nowhere isn't there" })
  await ui.until(() => Boolean($('.pane-moved.is-error')?.textContent?.includes("The agent couldn't show that here")), 'said in the pane')
})

it('conforms: declares what it does, and does it', async () => {
  disk[''] = [{ name: 'src', folder: true }]
  ui = await mountUi({ extensions: [files], machines: [machine()] })
  await ui.render({ thread: 't1', pane: { kind: FOLDER, params: { path: '' } } })
  expect(await checkPaneKind(ui, { about, kind: FOLDER, thread: 't1', pane: 'pane-1', args: { reveal: { path: 'src/panes/folder.tsx' } } })).toEqual([])
})
