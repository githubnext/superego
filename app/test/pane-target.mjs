// The composer's target (run by `test/look.sh <dir> pane-target`): lines selected in an editor beside the thread, its
// chip in the composer as "why this?" is typed, the message sent with it (the chip under it, the selection in what the
// agent was given, printed); lines selected in Changes by their numbers (a click, then a shift-click); a selection whose
// pane then closed, Changes' the target again; that taken off, the closed one's, marked stale; and that taken off. Light and dark, into $SUPEREGO_SHOWCASE_OUT. On the way it checks
// what only the app can: the selection reaches the daemon with the message, and nothing of it before.
import { openApp, threadRow } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

await openApp({ name: 'pane-target', timeout: 240_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1300, 820)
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
  const both = (name) => t.both(`pane-target-${name}`, `document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
  const userMessages = () => t.call('thread.watch', { thread: id }).then(({ value }) => value.entries.flatMap((e) => e.model ?? []).filter((m) => m.role === 'user'))

  // An editor beside the thread, lines 3–5 of its file selected there (the page's own selection, as a drag leaves it).
  await t.call('pane.open', { thread: id, kind: 'editor', params: { path: 'src/wheel.mjs' } })
  await until(`document.querySelectorAll('.file-editor .cm-line').length > 8`, 'the editor')
  await run(`(() => {
    const content = document.querySelector('.file-editor .cm-content')
    const lines = [...content.querySelectorAll('.cm-line')]
    content.focus()
    const range = document.createRange()
    range.setStart(lines[2], 0)
    range.setEnd(lines[4], lines[4].childNodes.length)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
  })()`)
  await until(`document.querySelector('.composer-target')?.textContent.includes('wheel.mjs:3–5')`, 'the chip for lines 3–5')
  const before = (await userMessages()).length
  await t.type('.dock textarea', 'why this?')
  await t.settled()
  await both('selected')
  await t.hover('.composer-target')
  await until(`Boolean(document.querySelector('.composer-item__card .composer-target__where'))`, "the chip's card")
  await both('selected-card')
  await run(`document.querySelector('.dock textarea').focus()`)

  // Sent: the chip off the composer and under the message; the selection with it, pinned, and the panes open.
  await t.type('.dock textarea', 'why this?', { enter: true })
  await until(async () => (await userMessages()).length > before, 'the message sent')
  await until(`[...document.querySelectorAll('.transcript .msg .attachment--chip')].some((c) => c.textContent.includes('wheel.mjs:3–5'))`, 'the chip under the message')
  await until(`!document.querySelector('.composer-target')`, 'the chip off the composer')
  const sent = (await userMessages()).at(-1)
  const blocks = sent.content.map((b) => b.text)
  if (!blocks[0].startsWith('why this?') || !blocks.some((b) => b.startsWith('<panes_open>')) || !blocks.some((b) => b.startsWith('<selection ') && b.includes('lines=3-5'))) throw new Error(`The message went without its view: ${JSON.stringify(blocks)}`)
  console.log(`pane-target: what the agent was given with "why this?":\n${blocks.join('\n·····\n')}`)
  await until(settled, 'the answer')
  await both('sent')

  // Changes beside it: lines selected by their numbers, a click then a shift-click.
  const diff = await t.call('pane.open', { thread: id, kind: 'diff' })
  await t.call('pane.focus', { thread: id, pane: diff.id })
  const scrollLeft = () => run(`document.querySelector('.panes').scrollLeft`)
  await until(async () => { const was = await scrollLeft(); await t.settled(); await t.settled(); return was === await scrollLeft() }, 'the row at rest')
  const numbers = `(() => {
    const roots = [...document.querySelectorAll('.git-changes diffs-container')].map((h) => h.shadowRoot).filter(Boolean)
    return roots.flatMap((root) => [...root.querySelectorAll('[data-line-type="change-addition"] [data-column-number], [data-line-type="change-addition"][data-column-number]')])
  })()`
  await until(`${numbers}.length >= 2`, 'added lines in Changes')
  const at = async (index) => run(`(() => { const r = ${numbers}[${index}].getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
  const press = (point, modifiers = []) => { for (const type of ['mouseDown', 'mouseUp']) t.contents().sendInputEvent({ type, button: 'left', clickCount: 1, modifiers, ...point }) }
  // Two added lines one after the other: the second hunk's comment.
  press(await at(1))
  press(await at(2), ['shift'])
  await until(`document.querySelector('.composer-target svg') && document.querySelector('.composer-target')?.textContent.includes('wheel.mjs:')`, 'the chip for lines in Changes')
  await t.type('.dock textarea', 'why this?')
  await both('diff')
  await t.call('pane.focus', { thread: id })

  // Lines selected in the editor again, then its pane closed: the chip stays, stale.
  const [editor] = await run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${id}').panes.map((p) => p.id))`)
  await run(`(() => {
    const content = document.querySelector('.file-editor .cm-content')
    const lines = [...content.querySelectorAll('.cm-line')]
    content.focus()
    const range = document.createRange()
    range.setStart(lines[6], 0)
    range.setEnd(lines[7], lines[7].childNodes.length)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
  })()`)
  await until(`document.querySelector('.composer-target')?.textContent.includes('wheel.mjs:7–8')`, 'the chip for lines 7–8')
  await t.call('pane.close', { thread: id, pane: editor })
  // Its pane closed: the lines still selected in Changes are the target again, as Changes shows them.
  await until(`document.querySelector('.composer-target:not(.is-stale)') && !document.querySelector('.composer-target').textContent.includes('7–8')`, 'the chip back on Changes')
  await t.type('.dock textarea', 'why this?')
  await both('fallback')

  // Those taken off: the closed editor's, stale, as nothing else holds.
  await t.click('.composer-target .attachment__remove')
  await until(`document.querySelector('.composer-target.is-stale')?.textContent.includes('Stale')`, 'the chip stale')
  await both('stale')

  // Taken off: gone, and the message would go without it.
  await t.click('.composer-target .attachment__remove')
  await until(`!document.querySelector('.composer-target')`, 'the chip taken off')
  await both('removed')
})
