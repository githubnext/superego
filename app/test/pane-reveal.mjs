// What the agent shows in panes already open (run by `test/look.sh <dir> pane-reveal`): an editor and Changes beside a
// thread, then the agent's reveal in each, as its pane_act does it (from the thread, by the `pane.act` action): the
// test file shown in the editor already open, lines marked, and a hunk of Changes, marked, each with what the agent
// showed (Back, ×); no pane opened, the keyboard where it was. Light and dark, before and after, into
// $SUPEREGO_SHOWCASE_OUT. On the way it checks what only the app can: the reveal answered by the pane that draws it,
// refused while the user's edits aren't saved.
import { openApp, threadRow } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

await openApp({ name: 'pane-reveal', timeout: 240_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1800, 860)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)} })`)
  await run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(threads[0].prompt)} })`)
  const settled = `window.superego.call('local', 'thread.list', {}).then((l) => ['done', 'error'].includes(l.find((t) => t.id === '${id}')?.status.state))`
  await until(settled, 'an answer')
  await run(`window.superego.call('local', 'thread.seen', { thread: '${id}' })`)
  const title = await run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${id}').title)`)
  await until(`Boolean(${threadRow(title)})`, 'the thread listed')
  await run(`${threadRow(title)}.click()`)
  await until(`document.querySelectorAll('.transcript .msg').length >= 2`, 'thread shown')
  await t.emulateFocus()
  await t.call('app.settings.set', { key: 'app.panes.layout', value: 'scroll' }, 'app')
  const both = (name) => t.both(`pane-reveal-${name}`, `document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)

  // The editor on the wheel, and Changes (the agent's fix: two hunks in src/wheel.mjs), beside the thread.
  const editor = await t.call('pane.open', { thread: id, kind: 'editor', params: { path: 'src/wheel.mjs' } })
  const diff = await t.call('pane.open', { thread: id, kind: 'diff' })
  // Room for both beside the thread.
  await t.call('pane.resize', { thread: id, width: 0.25 })
  await t.call('pane.resize', { thread: id, pane: editor.id, width: 0.28 })
  await t.call('pane.resize', { thread: id, pane: diff.id, width: 0.28 })
  await until(`document.querySelectorAll('[data-column="${editor.id}"] .cm-line').length > 8`, 'the editor')
  await until(`[...document.querySelectorAll('.git-changes diffs-container')].some((h) => h.shadowRoot?.querySelector('[data-line-type="change-addition"]'))`, 'the diff')
  await run(`document.querySelector('.dock textarea').focus()`)
  const panesNow = () => run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${id}').panes.map((p) => p.id))`)
  const before = await panesNow()
  await both('before')

  // As the agent's pane_act: from its thread (relay.as, as its shell's calls go), so it's the agent's.
  const act = (pane, act, args) => run(`window.superego.call('local', 'relay.as', { caller: { from: '${id}' }, method: 'action.run', params: { id: 'pane.act', params: { thread: '${id}', pane: '${pane}', act: '${act}', args: ${JSON.stringify(args)} } } })`)
  const read = await act(editor.id, 'read', {})
  console.log(`pane-reveal: the editor read:\n${read.text}`)
  const test = await act(editor.id, 'reveal', { path: 'test/wheel.test.mjs', line: 7, to: 9 })
  console.log(`pane-reveal: ${test.text}`)
  const hunk = await act(diff.id, 'reveal', { path: 'src/wheel.mjs', hunk: 2 })
  console.log(`pane-reveal: ${hunk.text}`)
  await until(`document.querySelector('[data-column="${editor.id}"] .pane-moved')?.textContent.includes('test/wheel.test.mjs')`, "the editor's note")
  await until(`document.querySelectorAll('[data-column="${editor.id}"] .cm-revealed').length === 3`, 'the test lines marked')
  await until(`document.querySelector('[data-column="${diff.id}"] .pane-moved')?.textContent.includes('hunk 2')`, "Changes' note")
  const after = await panesNow()
  if (JSON.stringify(after) !== JSON.stringify(before)) throw new Error(`A reveal opened or closed a pane: ${JSON.stringify(before)} → ${JSON.stringify(after)}`)
  if (!(await run(`Boolean(document.activeElement?.closest('.dock'))`))) throw new Error('A reveal took the keyboard from the composer')
  if (await run(`Boolean(document.querySelector('.composer-target'))`)) throw new Error("A reveal made a target of the composer's")
  await t.settled()
  await both('after')

  // The user's edits not saved: refused, said in the pane.
  await run(`(() => { const content = document.querySelector('[data-column="${editor.id}"] .cm-content'); content.focus() })()`)
  await t.contents().insertText('// note ')
  await until(`document.querySelector('[data-column="${editor.id}"] .cm-content').textContent.includes('// note')`, 'the edit typed')
  await run(`document.querySelector('.dock textarea').focus()`)
  const refused = await act(editor.id, 'reveal', { line: 1 }).then(() => undefined, (error) => error.message)
  if (!/not saved yet/.test(refused ?? '')) throw new Error(`An editor with unsaved edits was moved: ${refused}`)
  console.log(`pane-reveal: refused: ${refused}`)
})
