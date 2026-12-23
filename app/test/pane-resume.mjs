// Panes coming back where they were left, on any device (run by `test/look.sh <dir> pane-resume`): a thread with an
// editor on a long file and Changes (the file changed all through) beside it, on the desktop; the user scrolls the
// editor to line 120 and Changes to the file's eighth hunk, and works in the editor. Reloaded, the desktop is back at line 120. Then a phone (the web build, paired
// by Web access) opens the thread: it lands on the editor at line 120, and Changes at the same line (checked: the lap at
// its top is the desktop's), a swipe apart; its
// swipe to Changes doesn't move the desktop. Last, the file changes under it (three lines in above): the phone,
// reloaded, comes back at the same text (line 123) and says so. Screenshots into $SUPEREGO_SHOWCASE_OUT: desktop,
// desktop-reloaded, phone-editor, phone-changes and phone-moved, light and dark (the desktop's) or the phone's.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, threadRow } from './harness.mjs'
import { openPhone } from './phone.mjs'
import { threads } from './showcase/threads.mjs'

const LINES = 220
/** A long file of laps: committed plain; then every 15th lap golden (a diff of many hunks), `shift` lines in above. */
const laps = ({ shift = 0, golden = false } = {}) => [
  ...Array.from({ length: shift }, (_, i) => `// added ${i + 1}`),
  ...Array.from({ length: LINES }, (_, i) => golden && (i + 1) % 15 === 0 ? `export const lap${i + 1} = ${(i + 1) * 12} // golden lap ${i + 1}` : `export const lap${i + 1} = ${(i + 1) * 3} // hamster lap ${i + 1}`),
].join('\n') + '\n'

await openApp({ name: 'pane-resume', timeout: 360_000 }, async (t) => {
  const { run, until } = t
  const step = (what) => console.log(`pane-resume: ${what}`)
  await t.resize(1700, 860)
  // The desktop's window, whatever the phone's opening does to the order of windows.
  t.pin()
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)} })`)
  await run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(threads[0].prompt)} })`)
  await until(`window.superego.call('local', 'thread.list', {}).then((l) => ['done', 'error'].includes(l.find((t) => t.id === '${id}')?.status.state))`, 'an answer')
  await run(`window.superego.call('local', 'thread.seen', { thread: '${id}' })`)
  const title = await run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${id}').title)`)
  // Committed, then changed all through: Changes has a long diff to be left part way down.
  writeFileSync(join(project, 'src/laps.mjs'), laps())
  execFileSync('git', ['add', 'src/laps.mjs'], { cwd: project })
  execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-qm', 'laps'], { cwd: project })
  writeFileSync(join(project, 'src/laps.mjs'), laps({ golden: true }))
  await until(`Boolean(${threadRow(title)})`, 'the thread listed')
  await run(`${threadRow(title)}.click()`)
  await until(`document.querySelectorAll('.transcript .msg').length >= 2`, 'thread shown')
  await t.emulateFocus()
  await t.call('app.settings.set', { key: 'app.panes.layout', value: 'scroll' }, 'app')
  const editor = await t.call('pane.open', { thread: id, kind: 'editor', params: { path: 'src/laps.mjs' } })
  const diff = await t.call('pane.open', { thread: id, kind: 'diff' })
  await t.call('pane.resize', { thread: id, width: 0.26 })
  await t.call('pane.resize', { thread: id, pane: editor.id, width: 0.34 })
  await t.call('pane.resize', { thread: id, pane: diff.id, width: 0.34 })
  const E = `[data-column="${editor.id}"]`
  const D = `[data-column="${diff.id}"]`
  await until(`document.querySelectorAll('${E} .cm-line').length > 8`, 'the editor')
  await until(`[...document.querySelectorAll('${D} diffs-container')].some((h) => h.shadowRoot?.querySelector('[data-line-type="change-addition"]'))`, 'the diff')

  /** The line at the top of an editor, by its gutter, in a page. */
  const topLine = (pane) => `(() => {
    const scroller = document.querySelector('[data-column="${pane}"] .file-editor__scroll')
    const top = scroller.getBoundingClientRect().top + 2
    const at = [...scroller.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].find((g) => g.getBoundingClientRect().bottom > top && /^\\d+$/.test(g.textContent))
    return at && Number(at.textContent)
  })()`
  /** The user scrolls an editor so line `n` is at its top: their wheel, then the scroll (twice: the editor measures as it goes). */
  const userToLine = (pane, n) => `(() => {
    const el = document.querySelector('[data-column="${pane}"] .file-editor__scroll')
    const gutter = [...el.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].find((g) => g.textContent === String(${n}))
    el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 120 }))
    if (gutter) el.scrollTop += gutter.getBoundingClientRect().top - el.getBoundingClientRect().top
    else el.scrollTop = (${n} - 1) * document.querySelector('[data-column="${pane}"] .cm-line').getBoundingClientRect().height
    el.dispatchEvent(new Event('scroll'))
  })()`
  /** The user scrolls `selector`'s scroller to `to` (px): their wheel, then the scroll. */
  const userScroll = (selector, to) => `(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 120 }))
    el.scrollTop = ${to}
    el.dispatchEvent(new Event('scroll'))
  })()`
  /** The lap at the top of Changes (its first row of a lap below the file's sticky header), in a page. */
  const diffTopLap = (pane) => `(() => {
    const scroller = document.querySelector('[data-column="${pane}"] .diffs')
    const top = scroller.getBoundingClientRect().top + 48
    const rows = [...scroller.querySelectorAll('diffs-container')].flatMap((h) => [...(h.shadowRoot?.querySelectorAll('[data-line-type]') ?? [])])
    const laps = rows.map((r) => ({ box: r.getBoundingClientRect(), n: Number(/lap(\\d+)\\b/.exec(r.textContent)?.[1]) }))
      .filter((l) => l.n && l.box.height > 0 && l.box.bottom > top).sort((a, b) => a.box.top - b.box.top)
    return laps[0]?.n
  })()`
  const kept = () => run(`window.superego.call('local', 'pane.resume', { thread: '${id}' })`)

  step('the desktop: the editor scrolled to line 120, Changes to a hunk part way down, the user in the editor')
  await run(userToLine(editor.id, 120))
  await new Promise((resolve) => setTimeout(resolve, 300))
  await run(userToLine(editor.id, 120))
  await until(`${topLine(editor.id)} === 120`, 'the editor at line 120')
  // Changes: its second hunk at the top, as the user scrolls there (the list's own scroll to it, then theirs).
  await run(`window.superego.call('local', 'relay.as', { caller: { from: '${id}' }, method: 'action.run', params: { id: 'pane.act', params: { thread: '${id}', pane: '${diff.id}', act: 'reveal', args: { path: 'src/laps.mjs', hunk: 8 } } } })`)
  await until(`Boolean(document.querySelector('${D} .pane-moved'))`, "Changes' hunk shown")
  await run(`document.querySelector('${D} .pane-moved__close').click()`)
  const diffTop = await run(`document.querySelector('${D} .diffs').scrollTop`)
  await run(userScroll(`${D} .diffs`, `${diffTop} + 40`))
  // Working in the editor (a press in it: its focus, the thread's too), its caret left where it was.
  await run(`document.querySelector('${E} .file-editor__scroll').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`)
  await until(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${id}').pane === '${editor.id}')`, 'the editor focused')
  await until(`window.superego.call('local', 'pane.resume', { thread: '${id}' }).then((k) => k['${editor.id}']?.anchor.line === 120 && k['${diff.id}']?.anchor.path === 'src/laps.mjs')`, 'both places kept', 10_000)
  const places = await kept()
  const diffLeft = await run(`document.querySelector('${D} .diffs').scrollTop`)
  const deskLap = await run(diffTopLap(diff.id))
  if (!deskLap) throw new Error("No lap at the top of the desktop's Changes")
  console.log(`pane-resume: the desktop's Changes at lap ${deskLap}`)
  console.log(`pane-resume: kept ${JSON.stringify(places)}`)
  await t.settled()
  await t.both('pane-resume-desktop')

  step('reloaded')
  await t.contents().reload()
  await until(`document.querySelectorAll('${E} .cm-line').length > 8`, 'the editor, reloaded', 60_000)
  await until(`${topLine(editor.id)} === 120`, 'the editor back at line 120')
  await until(`Math.abs(document.querySelector('${D} .diffs').scrollTop - ${diffLeft}) < 40`, 'Changes back where it was')
  await t.emulateFocus()
  await t.settled()
  await t.both('pane-resume-desktop-reloaded')
  const desk = async () => run(`({ top: ${topLine(editor.id)}, editor: document.querySelector('${E} .file-editor__scroll').scrollTop, diff: document.querySelector('${D} .diffs').scrollTop, row: document.querySelector('.panes').scrollLeft, active: document.querySelector('.panes__tab.is-active')?.closest('[data-column]')?.dataset.column })`)
  const before = await desk()

  step('the phone')
  const { p, shot } = await openPhone(t, { step })
  // The thread, as the drawer picks it.
  await p.run(`document.querySelector('.app__mobilebar button').click()`)
  await p.until(`Boolean(${threadRow(title)})`, 'the thread in the drawer')
  await p.run(`${threadRow(title)}.click()`)
  await p.until(`document.querySelectorAll('${E} .cm-line').length > 8`, "the phone's editor")
  // Where the user last was (the editor), at line 120.
  await p.until(`${topLine(editor.id)} === 120`, "the phone's editor at line 120")
  await p.until(`(() => { const c = document.querySelector('${E}'); const r = c.getBoundingClientRect(); return Math.abs(r.left) < 4 })()`, 'the editor on screen')
  await shot('pane-resume-phone-editor')
  // A swipe to Changes: at the same hunk.
  await p.run(`[...document.querySelectorAll('.strip__tab')].find((tab) => tab.dataset.pane === '${diff.id}').click()`)
  await p.until(`(() => { const c = document.querySelector('${D}'); const r = c.getBoundingClientRect(); return Math.abs(r.left) < 4 })()`, 'Changes on screen')
  await p.until(`[...document.querySelectorAll('${D} diffs-container')].some((h) => h.shadowRoot?.querySelector('[data-line-type="change-addition"]'))`, "the phone's diff")
  // At the desktop's line (a line or two either way: the phone's header and rows are its own size), and staying there.
  const atDesk = `Math.abs((${diffTopLap(diff.id)} ?? 0) - ${deskLap}) <= 2`
  await p.until(atDesk, `the phone's Changes at lap ${deskLap}, as the desktop's`, 10_000)
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  const phoneLap = await p.run(diffTopLap(diff.id))
  if (Math.abs((phoneLap ?? 0) - deskLap) > 2) throw new Error(`The phone's Changes moved off the desktop's place: lap ${phoneLap}, not ${deskLap}`)
  console.log(`pane-resume: the phone's Changes at lap ${phoneLap}`)
  await shot('pane-resume-phone-changes')
  // The desktop, in use, hasn't moved.
  const after = await desk()
  if (JSON.stringify(after) !== JSON.stringify(before)) throw new Error(`The desktop moved as the phone swiped: ${JSON.stringify(before)} → ${JSON.stringify(after)}`)
  console.log(`pane-resume: the desktop stayed ${JSON.stringify(after)}`)

  step('the file changed under it: the phone back at its text')
  await p.run(`[...document.querySelectorAll('.strip__tab')].find((tab) => tab.dataset.pane === '${editor.id}').click()`)
  writeFileSync(join(project, 'src/laps.mjs'), laps({ golden: true, shift: 3 }))
  await p.run('location.reload()')
  await p.until(`document.querySelectorAll('${E} .cm-line').length > 8`, "the phone's editor, reloaded", 60_000)
  await p.until(`document.querySelector('${E} .pane-moved')?.textContent.includes('back at line 123 (it was 120)')`, 'said where it came back')
  await p.until(`${topLine(editor.id)} === 123`, 'the phone at line 123')
  await shot('pane-resume-phone-moved')
})
