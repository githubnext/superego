// @vitest-environment happy-dom
// A file pane saves as you type (auto-save, the default); with auto-save off, its edits wait in the pane, its tab says
// so and Save (⌘S) writes them, closing it asks first, a change on disk meanwhile asks which to keep, and turning
// auto-save on saves what waits.
import { afterEach, expect, it } from 'vitest'
import { EditorView } from '@codemirror/view'
import { FILE_AUTOSAVE } from '../src/shared/app-settings.ts'
import { fakeMachine, mountUi, testThread, type TestMachine, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  localStorage.clear()
})

/** A machine with `notes.md` open in pane e1 of thread t1 (and another thread, t2): what's written to it, and telling the pane it changed on disk. */
function machineWithFile(editor = false) {
  let onDisk = 'Hello\n'
  let tell: ((method: string, params: unknown) => void) | undefined
  const base = fakeMachine({
    threads: [
      testThread({ id: 't1', title: 'one', cwd: '/work', panes: [{ id: 'e1', kind: 'editor', params: { path: 'notes.md' } }] }),
      testThread({ id: 't2', title: 'two', cwd: '/work' }),
    ],
    methods: {
      'file.read': () => ({ content: onDisk }),
      'file.watch': () => ({ sub: 'w1', content: onDisk, editor }),
      'file.saveEditor': ({ content }: { content: string }) => { onDisk = content; return true },
      'file.write': ({ content }: { content: string }) => { onDisk = content; return null },
      'pane.close': () => null,
      'pane.focus': () => null,
      // The thread's conversation, never coming: only its pane is looked at.
      'thread.watch': () => new Promise(() => {}),
      'image.read': () => { throw new Error('no image here') },
    },
  })
  const machine: TestMachine = { ...base, listen(listener) { tell = listener; return base.listen(listener) } }
  return {
    machine,
    editorSaves: () => base.calls.filter((c) => c.method === 'file.saveEditor').map((c) => c.params),
    writes: () => base.calls.filter((c) => c.method === 'action.run' && c.params.id === 'file.write').map((c) => c.params.params.content as string),
    closes: () => base.calls.filter((c) => c.method === 'action.run' && c.params.id === 'pane.close').length,
    /** Someone else changes the file. */
    change(content: string) { onDisk = content; tell!('file.changed', { sub: 'w1', content }) },
  }
}

const open = async (file: ReturnType<typeof machineWithFile>, autoSave = true) => {
  ui = await mountUi({ window: true, machines: [file.machine], select: { thread: 't1' } })
  if (!autoSave) await ui.dispatch('app.settings.set', { key: FILE_AUTOSAVE, value: false }, { machine: 'app' })
  await ui.until(() => Boolean($('[data-column="e1"] .cm-content')?.textContent?.includes('Hello')), 'the file in its pane')
  return ui
}

/** Type at the end of the pane's text, as a person would. */
const type = async (text: string) => {
  const view = EditorView.findFromDOM($('[data-column="e1"] .cm-editor')!)!
  view.focus()
  view.dispatch({ changes: { from: view.state.doc.length, insert: text }, userEvent: 'input.type' })
  await ui!.settle()
}
const text = () => EditorView.findFromDOM($('[data-column="e1"] .cm-editor')!)!.state.doc.toString()
const saveButton = () => $('[data-column="e1"] .file-editor__save') as HTMLButtonElement | null
const dot = () => $('[data-column="e1"] .panes__label .tab-unsaved')
/** A button of the question asked. */
const answer = async (label: string) => {
  const button = [...document.querySelectorAll<HTMLButtonElement>('.unsaved-files button')].find((b) => b.textContent === label)
  if (!button) throw new Error(`No ${label} in the question`)
  button.click()
  await ui!.settle()
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

it('passes the live editor watch and each exact prior buffer to the local writer', async () => {
  const file = machineWithFile(true)
  await open(file, false)
  for (const text of ['more', '!']) {
    await type(text)
    await ui!.key('mod+s')
    await ui!.until(() => !dot() && saveButton()?.disabled === true, 'clean again')
  }
  const save = { thread: 't1', path: 'notes.md', sub: 'w1' }
  expect(file.editorSaves()).toEqual([
    { ...save, before: 'Hello\n', content: 'Hello\nmore' },
    { ...save, before: 'Hello\nmore', content: 'Hello\nmore!' },
  ])
  expect(file.writes()).toEqual([])
})

it('saves as you type, with auto-save on: no Save button, no dot', async () => {
  const file = machineWithFile()
  await open(file)
  await type('more')
  await ui!.until(() => file.writes().length > 0, 'the file written')
  expect(file.writes()).toEqual(['Hello\nmore'])
  expect(saveButton()).toBeNull()
  expect(dot()).toBeNull()
})

it('keeps edits in the pane with auto-save off until Save or ⌘S, its tab dotted meanwhile', async () => {
  const file = machineWithFile()
  await open(file, false)
  await ui!.until(() => Boolean(saveButton()), 'the Save button')
  expect(saveButton()!.disabled).toBe(true)

  await type('more')
  await wait(800)
  await ui!.settle()
  expect(file.writes()).toEqual([])
  expect(saveButton()!.disabled).toBe(false)
  expect(dot()).not.toBeNull()

  await ui!.key('mod+s')
  await ui!.until(() => file.writes().length === 1, 'saved by ⌘S')
  expect(file.writes()).toEqual(['Hello\nmore'])
  await ui!.until(() => !dot() && saveButton()!.disabled, 'clean again')

  await type('!')
  await ui!.until(() => Boolean(dot()), 'dotted again')
  saveButton()!.click()
  await ui!.until(() => file.writes().length === 2, 'saved by the button')
  expect(file.writes().at(-1)).toBe('Hello\nmore!')
})

it('asks before closing a pane with unsaved edits: Cancel keeps it, Don’t save drops them, Save writes them', async () => {
  const file = machineWithFile()
  await open(file, false)
  await type('more')
  const close = () => ui!.window!.click('Close notes.md')

  await close()
  await ui!.until(() => Boolean($('.unsaved-files')), 'the question')
  expect($('.unsaved-files')!.textContent).toContain('Save changes to “notes.md”?')
  await answer('Cancel')
  await ui!.until(() => !$('.unsaved-files'), 'the question gone')
  expect(file.closes()).toBe(0)
  expect(dot()).not.toBeNull()

  await close()
  await ui!.until(() => Boolean($('.unsaved-files')), 'asked again')
  await answer('Save')
  await ui!.until(() => file.closes() === 1, 'closed')
  expect(file.writes()).toEqual(['Hello\nmore'])

  await type(' again')
  await close()
  await ui!.until(() => Boolean($('.unsaved-files')), 'asked a third time')
  await answer('Don’t save')
  await ui!.until(() => file.closes() === 2, 'closed again')
  expect(file.writes()).toEqual(['Hello\nmore'])
  expect(text()).toBe('Hello\nmore')
})

it('closes a pane without asking when there is nothing to save, and saves first with auto-save on', async () => {
  const file = machineWithFile()
  await open(file)
  await type('more')
  await ui!.window!.click('Close notes.md')
  await ui!.until(() => file.closes() === 1, 'closed')
  expect($('.unsaved-files')).toBeNull()
  expect(file.writes()).toEqual(['Hello\nmore'])
})

it('keeps unsaved edits while another thread is shown, and shows them again', async () => {
  const file = machineWithFile()
  await open(file, false)
  await type('more')
  await ui!.select({ machine: 'local', thread: 't2' })
  await ui!.until(() => !$('[data-column="e1"]'), 'the pane gone with its thread')
  await ui!.select({ machine: 'local', thread: 't1' })
  await ui!.until(() => text() === 'Hello\nmore', 'the edits back')
  expect(dot()).not.toBeNull()
  expect(file.writes()).toEqual([])
})

it('asks which to keep when the file changes on disk under unsaved edits, writing neither meanwhile', async () => {
  const file = machineWithFile()
  await open(file, false)
  await type('mine')
  file.change('Hello\ntheirs')
  await ui!.until(() => Boolean($('.file-editor__conflict')), 'the conflict said')
  expect(text()).toBe('Hello\nmine')
  expect(saveButton()!.disabled).toBe(true)
  await ui!.key('mod+s')
  expect(file.writes()).toEqual([])

  // Keep mine: still to be saved, then saved over theirs.
  await ui!.window!.click('Keep mine')
  await ui!.until(() => !$('.file-editor__conflict') && !saveButton()!.disabled, 'mine kept, unsaved')
  expect(file.writes()).toEqual([])
  saveButton()!.click()
  await ui!.until(() => file.writes().length === 1, 'mine saved')
  expect(file.writes()).toEqual(['Hello\nmine'])

  // Load it: theirs shown, nothing left to save.
  await type('!')
  file.change('Hello\nnewer')
  await ui!.until(() => Boolean($('.file-editor__conflict')), 'asked again')
  await ui!.window!.click('Load it')
  await ui!.until(() => text() === 'Hello\nnewer' && !dot(), 'theirs shown, clean')
  expect(file.writes()).toEqual(['Hello\nmine'])
})

it('saves what waits as auto-save is turned on', async () => {
  const file = machineWithFile()
  await open(file, false)
  await type('more')
  expect(file.writes()).toEqual([])
  await ui!.dispatch('app.settings.set', { key: FILE_AUTOSAVE, value: true }, { machine: 'app' })
  await ui!.until(() => file.writes().length === 1, 'saved as it was turned on')
  expect(file.writes()).toEqual(['Hello\nmore'])
  await ui!.until(() => !saveButton() && !dot(), 'no Save button or dot')
})
