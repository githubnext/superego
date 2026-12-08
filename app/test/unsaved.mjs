// A file pane with auto-save off (run by `test/look.sh <dir> unsaved`): edits typed and not yet saved (the tab's dot,
// Save in its header), and closing it asking Save, Don't save or Cancel; light and dark, into $SUPEREGO_SHOWCASE_OUT.
// Checks on the way that nothing's written until ⌘S.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, threadRow } from './harness.mjs'

await openApp({ name: 'unsaved', timeout: 240_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1400, 760)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  mkdirSync(join(project, 'notes'), { recursive: true })
  const file = join(project, 'notes', 'march.md')
  const before = '# March\n\nThe hamsters moved into the new barn.\n'
  writeFileSync(file, before)
  const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: 'Hamster Farm' })`)
  await until(`Boolean(${threadRow('Hamster Farm')})`, 'listed')
  await run(`${threadRow('Hamster Farm')}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Hamster Farm'`, 'shown')
  await t.emulateFocus()
  await run(`window.superego.call('app', 'app.settings.set', { key: 'app.files.autoSave', value: false })`)
  await run(`window.superego.call('local', 'pane.open', { thread: '${id}', kind: 'editor', params: { path: 'notes/march.md' } })`)
  await until(`document.querySelector('[data-column] .file-editor .cm-content')?.textContent.includes('new barn')`, 'the file open')
  await until(`document.querySelector('[data-column] .file-editor__save')?.disabled === true`, 'Save, off with nothing to save')
  const pane = `document.querySelector('.file-editor').closest('[data-column]')`
  // Typed at the end of the text.
  await run(`(() => { const el = document.querySelector('[data-column] .file-editor .cm-content'); el.focus(); const s = getSelection(); s.selectAllChildren(el); s.collapseToEnd() })()`)
  t.text('Three new litters this week.')
  await until(`document.querySelector('[data-column] .file-editor__save')?.disabled === false && Boolean(document.querySelector('[data-column] .panes__label .tab-unsaved'))`, 'unsaved: Save on, the tab dotted')
  await new Promise((r) => setTimeout(r, 1000))
  if (readFileSync(file, 'utf8') !== before) t.fail('written with auto-save off, before Save')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`unsaved-pane-${theme}`, pane)
    await t.click('[data-column] .panes__close')
    await until(`Boolean(document.querySelector('.unsaved-files'))`, 'asked before closing')
    await t.shot(`unsaved-close-${theme}`)
    await t.click('.unsaved-files button', 'Cancel')
    await until(`!document.querySelector('.unsaved-files') && Boolean(document.querySelector('[data-column] .file-editor'))`, 'kept open')
  }
  if (readFileSync(file, 'utf8') !== before) t.fail('written by Cancel')
  // ⌘S saves it.
  await run(`document.querySelector('[data-column] .file-editor .cm-content').focus()`)
  t.key('s')
  await until(`document.querySelector('[data-column] .file-editor__save')?.disabled === true && !document.querySelector('[data-column] .tab-unsaved')`, 'saved by ⌘S')
  if (!readFileSync(file, 'utf8').includes('Three new litters')) t.fail('⌘S didn\'t write the file')
})
