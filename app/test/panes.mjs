// Screenshots of a thread with three panes in each layout (run by `test/look.sh <dir> panes`): scrolled (the thread kept
// in view, and not), then stacked
// from the strip's switch, a pane brought to the front by ⌃Tab and one opened from outside the window, then scrolled again
// by its shortcut; a pane's tab mid-drag; a pane maximized in each, and restored (Esc, a double click, another pane opening). Checks on the way where
// the thread and one or two panes open in windows 1280 to 2560 wide (and the mat past them), that a stack never passes
// the window's edge, that the last pane's handle is clear of it and drags the pane wider, and that typing in the prompt
// leaves the row scrolled beside the thread kept in view. Changes in a worktree thread, highlighted, from each base, its lines
// wrapped (Wrap lines); then on a huge diff (10,000 files, a 20,000-line file) and 2,000 long lines wrapped, their numbers
// in changes-numbers.json. Light and dark, into $SUPEREGO_SHOWCASE_OUT.
import { execFileSync } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, threadRow } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

/** The shortcuts' ⌘, as the app reads `mod`: Ctrl off a Mac. */
const MOD = process.platform === 'darwin' ? 'metaKey' : 'ctrlKey'

await openApp({ name: 'panes', timeout: 420_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1300, 820)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)} })`)
  await run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(threads[0].prompt)} })`)
  await until(`window.superego.call('local', 'thread.list', {}).then((l) => ['done', 'error'].includes(l.find((t) => t.id === '${id}')?.status.state))`, 'an answer')
  await run(`window.superego.call('local', 'thread.seen', { thread: '${id}' })`)
  const title = await run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${id}').title)`)
  await until(`Boolean(${threadRow(title)})`, 'the thread listed')
  await run(`${threadRow(title)}.click()`)
  await until(`document.querySelectorAll('.transcript .msg').length >= 2`, 'thread shown')
  await t.emulateFocus()

  const both = async (name) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await t.shot(`panes-${name}-${theme}`)
    }
  }
  const paneIds = () => run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${id}').panes.map((p) => p.id))`)
  const open = async (kind, params, ready) => {
    await run(`window.superego.call('local', 'pane.open', { thread: '${id}', kind: '${kind}', params: ${JSON.stringify(params)} })`)
    await until(ready, kind)
    await t.settled()
  }
  const key = (init) => run(`window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...${JSON.stringify(init)} }))`)
  const shownPanes = () => run(`[...document.querySelectorAll('.panes > [data-column]:not([data-column="thread"])')].filter((c) => getComputedStyle(c).visibility !== 'hidden').map((c) => c.dataset.column)`)

  // Beside its panes the thread and each pane open at half the room, no wider than 760 nor narrower than 640 (the thread
  // giving a pane its least beside it, kept in view, and a pane no wider than shows beside it); nothing fills what they
  // leave: past the last, the mat, where it's room for one. Checked, logged and shown (light) in windows 1280 to 2560
  // wide, the sidebar shown, with one pane and with two.
  const columnWidths = () => run(`(() => { const p = document.querySelector('.panes'), s = getComputedStyle(p)
    return { row: p.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight), columns: [...p.querySelectorAll(':scope > [data-column]')].map((c) => c.offsetWidth),
      mat: document.querySelector('.pane-mat')?.offsetWidth ?? 0, matOffers: !!document.querySelector('.pane-mat__on'), scrolls: p.scrollWidth > p.clientWidth } })()`)
  // As pane-layout.ts has them for the row such a window leaves (its width less the sidebar's 232 and the row's inset,
  // 8): [thread, ...panes], and the mat past them.
  const expected = {
    one: { 1280: [[624, 380], 0], 1440: [[640, 524], 0], 1600: [[662, 662], 0], 1920: [[760, 760], 136], 2560: [[760, 760], 776] },
    two: { 1280: [[624, 380, 380], 0], 1440: [[640, 524, 524], 0], 1600: [[662, 662, 662], 0], 1920: [[760, 760, 760], 0], 2560: [[760, 760, 760], 0] },
  }
  const opened = async (name) => {
    for (const width of [1280, 1440, 1600, 1920, 2560]) {
      await t.resize(width, 900)
      await t.settled()
      const [columns, mat] = expected[name][width]
      await until(`(() => { const p = document.querySelector('.panes'), cs = [...p.querySelectorAll(':scope > [data-column]')].map((c) => c.offsetWidth)
        return JSON.stringify(cs) === ${JSON.stringify(JSON.stringify(columns))} && (document.querySelector('.pane-mat')?.offsetWidth ?? 0) === ${mat} })()`,
        `${name} at ${width}: ${columns.join(' / ')}, the mat ${mat}`).catch(async (e) => t.fail(`${e.message}: ${JSON.stringify(await columnWidths())}`))
      const at = await columnWidths()
      console.log(`panes: ${name} at ${width} wide:`, JSON.stringify(at))
      if (at.matOffers) t.fail(`${name} at ${width}: the mat past the panes offers nothing`)
      if (width >= 1920 || width === 1440) {
        await t.theme('light')
        await t.shot(`panes-${name}-${width}-light`)
      }
    }
    await t.resize(1300, 820)
  }
  await open('diff', {}, `!!document.querySelector('.diffs-file, .pane-empty')`)
  await opened('one')
  await open('editor', { path: 'README.md' }, `!!document.querySelector('.file-editor .cm-content')`)
  await opened('two')
  await open('folder', { path: '' }, `!!document.querySelector('.files-tree__row')`)
  const [diff, editor, folder] = await paneIds()
  if (!folder) t.fail('three panes')
  // Scrolled: the editor focused, the row past the window's edge.
  await run(`window.superego.call('local', 'pane.focus', { thread: '${id}', pane: '${editor}' })`)
  await until(`(() => { const p = document.querySelector('.panes'); return p.scrollWidth > p.clientWidth })()`, 'scrolled: the row past the window')
  if (!await run(`!!document.querySelector('.panes--keep')`)) t.fail('scrolled: the thread kept in view by default')
  await t.settled()
  await both('scroll')
  // The last pane focused, its handle in view clear of the window's edge; dragged out, it grows and the row scrolls on.
  await run(`window.superego.call('local', 'pane.focus', { thread: '${id}', pane: '${folder}' })`)
  const handle = `[...document.querySelectorAll('.panes > .panes__gap')].at(-1)`
  // Scrolled to the last pane: its handle in view, clear of the window's edge.
  await until(`(() => { const p = document.querySelector('.panes').getBoundingClientRect(), h = ${handle}.getBoundingClientRect(); return p.right - h.right >= 16 })()`, "the last handle clear of the window's edge")
  await t.settled()
  await both('scroll-end')
  const lastWidth = () => run(`document.querySelector('[data-column="${folder}"]').offsetWidth`)
  // Wide enough that it can grow and still show whole beside the thread kept in view (760 beside it, 836 in view).
  await t.resize(1920, 820)
  await t.settled()
  const before = await lastWidth()
  if (before !== 760) t.fail(`the last pane starts at ${before}, not 760`)
  const dragLast = (by) => run(`(() => { const h = ${handle}; const r = h.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2
    h.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x, clientY: y }))
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: x + ${by}, clientY: y }))
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: x + ${by}, clientY: y })) })()`)
  await dragLast(80)
  await until(`document.querySelector('[data-column="${folder}"]').offsetWidth >= ${before} + 70`, 'the last pane dragged wider')
  // Dragged back to about where it starts: it snaps to that again.
  await dragLast(-75)
  await until(`document.querySelector('[data-column="${folder}"]').offsetWidth === ${before}`, 'the last pane dragged back: where it starts again')
  await dragLast(80)
  await until(`document.querySelector('[data-column="${folder}"]').offsetWidth >= ${before} + 70`, 'the last pane dragged wider again')
  await run(`${handle}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
  await until(`document.querySelector('[data-column="${folder}"]').offsetWidth === ${before}`, 'the last pane put back')
  await t.settled()
  // One long drag of the last handle out to the window's edge and held there: the row scrolls on as the pane grows, the
  // handle under the pointer all the way, every frame (no jitter, no long frames). Then back the same way, let go near
  // where it starts: it does again, and the row eases back to its end.
  const longDrag = (to, stop, fills = -1) => run(`(async () => {
    const p = document.querySelector('.panes'), col = document.querySelector('[data-column="${folder}"]'), h = ${handle}
    const frame = () => new Promise(requestAnimationFrame)
    const at = () => { const r = h.getBoundingClientRect(); return r.left + r.width / 2 }
    const y = h.getBoundingClientRect().top + 100
    const send = (type, x) => (type === 'pointerdown' ? h : window).dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerType: 'mouse', clientX: x, clientY: y }))
    const long = []
    const observer = new PerformanceObserver((list) => long.push(...list.getEntries().map((e) => Math.round(e.duration))))
    observer.observe({ type: 'long-animation-frame' })
    let x = at(), frames = 0, off = 0, gap = 0, last = performance.now(), still = 0, was = col.offsetWidth
    const start = { width: was, scroll: p.scrollLeft }
    send('pointerdown', x)
    // Along to where it's going, 6px a frame; there, held until ${stop}.
    while (frames < 900) {
      const next = ${to} > x ? Math.min(${to}, x + 6) : Math.max(${to}, x - 6)
      if (next !== x) { x = next; send('pointermove', x) }
      await frame(); await frame(); frames++
      const now = performance.now(); gap = Math.max(gap, now - last); last = now
      // Under the pointer while it grows or shrinks: not once it's as wide as it goes (the pointer past it), nor where
      // it snaps to where it starts (\`fills\`, within SNAP of the pointer).
      if (col.offsetWidth !== was && !(${stop}) && col.offsetWidth !== ${fills}) off = Math.max(off, Math.abs(at() - x))
      still = col.offsetWidth === was ? still + 1 : 0
      was = col.offsetWidth
      if (${stop} || still > 20) break
    }
    const end = { width: col.offsetWidth, handle: Math.round(at()), x, scroll: p.scrollLeft }
    send('pointerup', x)
    observer.disconnect()
    return { start, end, frames, off: Math.round(off * 10) / 10, gap: Math.round(gap), long, edge: p.getBoundingClientRect().right }
  })()`)
  // The thread narrower (as if dragged), so a pane in view beside it has the room to grow a long way.
  await t.resize(1920, 1000)
  await run(`window.superego.call('local', 'pane.resize', { thread: '${id}', width: 0.2 })`)
  await until(`document.querySelector('[data-column="thread"]').offsetWidth === 384`, 'the thread at 0.2 of the window')
  await t.settled()
  const atEnd = `(() => { const p = document.querySelector('.panes'), h = ${handle}.getBoundingClientRect(); return Math.abs(p.scrollLeft - (p.scrollWidth - p.clientWidth)) < 1 && document.querySelector('.panes__tail').offsetWidth === 20 && p.getBoundingClientRect().right - h.right >= 16 })()`
  await until(atEnd, 'the row at its end, the last handle in view')
  // Out to the window's edge and held there, until it's as wide as it goes: what's in view beside the thread.
  const edge = await run(`document.querySelector('.panes').getBoundingClientRect().right - 2`)
  // What's in view beside the thread, less its handle and the room past it.
  const widest = await run(`Math.round(document.querySelector('.panes').getBoundingClientRect().right - document.querySelector('.panes__gap--thread').getBoundingClientRect().right - 8 - 20)`)
  const out = await longDrag(edge, `col.offsetWidth >= ${widest}`)
  console.log('panes: one long drag out:', JSON.stringify(out), 'widest', widest)
  if (out.end.width !== widest || widest < out.start.width + 300) t.fail(`one long drag: the last pane ${out.start.width} → ${out.end.width}, not ${widest}`)
  if (out.off > 2) t.fail(`one long drag: the handle ${out.off}px from the pointer at worst`)
  if (out.end.scroll <= out.start.scroll + 150) t.fail(`one long drag: the row scrolled only ${out.start.scroll} → ${out.end.scroll}`)
  if (out.long.some((ms) => ms > 100)) t.fail(`one long drag: long frames ${out.long}`)
  await until(`document.querySelector('[data-column="${folder}"]').offsetWidth === ${out.end.width}`, 'one long drag: the width it was let go at, kept')
  await t.settled()
  if (await lastWidth() !== out.end.width) t.fail(`one long drag: kept ${await lastWidth()}, not ${out.end.width}`)
  await both('scroll-end-dragged')
  // Back, to within a few px of where it starts: the handle under the pointer, room opening past the end.
  const back = await longDrag(out.end.handle - (out.end.width - out.start.width) - 6, 'false', out.start.width)
  console.log('panes: one long drag back:', JSON.stringify(back))
  if (back.off > 2) t.fail(`dragged back: the handle ${back.off}px from the pointer at worst`)
  if (back.long.some((ms) => ms > 100)) t.fail(`dragged back: long frames ${back.long}`)
  await until(`document.querySelector('[data-column="${folder}"]').offsetWidth === ${out.start.width}`, 'dragged back: where it starts again')
  await until(atEnd, 'dragged back: the row eased back to its end')
  await run(`window.superego.call('local', 'pane.resize', { thread: '${id}' })`)
  await t.resize(1300, 820)
  // Kept in view: the thread still at the start with the last pane focused, the pane whole beside it, the first pane
  // scrolled under it (away, on the strip), the thread's tab not.
  const rect = (column) => `document.querySelector('[data-column="${column}"]').getBoundingClientRect()`
  // The row's box less its padding (wide, the room at its start and foot): where its columns go.
  const inner = `(() => { const p = document.querySelector('.panes'), r = p.getBoundingClientRect(), s = getComputedStyle(p)
    return { start: parseFloat(s.paddingLeft), left: r.left + parseFloat(s.paddingLeft), right: r.right - parseFloat(s.paddingRight), top: r.top + parseFloat(s.paddingTop), bottom: r.bottom - parseFloat(s.paddingBottom) } })()`
  const beside = (pane) => `(() => { const row = ${inner}, t = ${rect('thread')}, p = ${rect(pane)}; return Math.abs(t.left - row.left) < 1 && p.left >= t.right - 1 && p.right <= row.right + 1 })()`
  await until(beside(folder), 'kept: the thread in view, the last pane whole beside it')
  if (!await run(`document.querySelector('.strip__tab:not([data-pane])').matches('.is-shown, .is-focused') && document.querySelector('.strip__tab[data-pane="${diff}"]').matches('.is-away')`)) t.fail('kept: the strip shows the thread in view, the first pane away')
  // ⌘⌥← to the pane before, and ⌃Tab back: each whole beside the thread.
  await run(`document.querySelector('.strip__tab[data-pane="${folder}"]').click()`)
  await until(`document.activeElement?.closest('[data-column]')?.dataset.column === '${folder}'`, 'kept: the last pane focused from its tab')
  await key({ key: 'ArrowLeft', code: 'ArrowLeft', [MOD]: true, altKey: true })
  await until(`document.activeElement?.closest('[data-column]')?.dataset.column === '${editor}'`, 'kept: ⌘⌥← focus')
  await until(beside(editor), 'kept: ⌘⌥← shows the pane before beside the thread')
  await key({ key: 'Tab', code: 'Tab', ctrlKey: true })
  await until(beside(folder), 'kept: ⌃Tab shows the next beside the thread')
  // Turned off from the strip's pin: the row scrolls as one again, the thread off to the left; back on, it's in view.
  await run(`document.querySelector('.strip__keep').click()`)
  await until(`!document.querySelector('.panes--keep')`, 'the thread let scroll')
  await until(`${rect('thread')}.right <= document.querySelector('.panes').getBoundingClientRect().left + 1`, 'not kept: the thread scrolled off with the last pane focused')
  // Its smooth scroll done: at the row's end.
  await until(`(() => { const p = document.querySelector('.panes'); return Math.abs(p.scrollLeft - (p.scrollWidth - p.clientWidth)) < 1 })()`, 'not kept: the row at its end')
  await t.settled()
  await both('scroll-end-unkept')
  // Maximized and restored, not kept: the row scrolled as it was.
  const unkeptScroll = await run(`document.querySelector('.panes').scrollLeft`)
  await key({ key: 'Enter', code: 'Enter', [MOD]: true, shiftKey: true })
  await until(`document.querySelector('.panes > .is-maximized')?.dataset.column === '${folder}'`, 'not kept: maximized')
  await key({ key: 'Enter', code: 'Enter', [MOD]: true, shiftKey: true })
  await until(`!document.querySelector('.panes.has-maximized')`, 'not kept: restored')
  const unkeptNow = await run(`(() => { const p = document.querySelector('.panes'); return [p.scrollLeft, p.scrollWidth, p.clientWidth, [...p.children].map((c) => c.className.split(' ')[0] + ':' + c.offsetWidth).join(' ')] })()`)
  if (unkeptNow[0] !== unkeptScroll) t.fail(`not kept, restored: the row scrolled as it was (${unkeptScroll}), not ${JSON.stringify(unkeptNow)}`)
  await run(`document.querySelector('.strip__keep').click()`)
  await until(`!!document.querySelector('.panes--keep')`, 'the thread kept again')
  await until(beside(folder), 'kept again: the thread in view')
  await t.settled()
  await both('scroll-end-kept')
  // Kept in view, the thread's prompt clicked into and typed in (its caret moved, the browser bringing it into view):
  // the row stays as it was, the last pane beside the thread.
  const keptScroll = await run(`document.querySelector('.panes').scrollLeft`)
  if (!(keptScroll > 0)) t.fail('kept: the row scrolled to the last pane')
  await t.mouse('.panes__column--thread .composer textarea')
  await until(`document.activeElement?.matches('.panes__column--thread .composer textarea')`, 'kept: the prompt has the keyboard')
  await t.text('hello')
  t.key('Left', [])
  t.key('Home', [])
  await t.text('x')
  await t.settled()
  const typedScroll = await run(`document.querySelector('.panes').scrollLeft`)
  if (typedScroll !== keptScroll) t.fail(`kept: typing in the prompt scrolled the row from ${keptScroll} to ${typedScroll}`)
  if (!await run(beside(folder))) t.fail('kept: typing in the prompt left the last pane beside the thread')
  await t.type('.panes__column--thread .composer textarea', '')
  // On a phone, each column the screen's width as ever: nothing kept.
  // (The window goes no narrower than 600: zoomed, its page is a phone's 375.)
  await t.resize(600, 820)
  await t.zoom(1.6)
  await until(`!!document.querySelector('.panes--narrow') && !document.querySelector('.panes--keep')`, 'narrow: nothing kept')
  await t.zoom(1)
  await t.resize(1300, 820)
  await until(`!!document.querySelector('.panes--keep')`, 'wide again: the thread kept')
  await run(`window.superego.call('local', 'pane.focus', { thread: '${id}', pane: '${editor}' })`)
  await t.settled()
  // Back from Settings, the row as it was left: scrolled by hand past the focused editor (under the thread), not brought
  // back to it; the editor still the focused pane (the prompt doesn't take the keyboard from it).
  await run(`(() => { const p = document.querySelector('.panes'); p.scrollLeft = p.scrollWidth })()`)
  await t.settled()
  const leftAt = await run(`document.querySelector('.panes').scrollLeft`)
  await run(`document.querySelector('.app__settings').click()`)
  await until(`!!document.querySelector('.settings__nav') && !document.querySelector('.panes')`, 'Settings')
  await key({ key: 'Escape', code: 'Escape' })
  await until(`!!document.querySelector('.panes [data-column]:not([data-column="thread"])')`, 'back from Settings')
  await t.settled()
  if (await run(`document.querySelector('.panes').scrollLeft`) !== leftAt) t.fail('back from Settings: the row scrolled as it was left')
  if (await run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${id}').pane)`) !== editor) t.fail('back from Settings: the editor still focused')
  // Its tab brings it back into view.
  await run(`document.querySelector('.strip__tab[data-pane="${editor}"]').click()`)
  await t.settled()

  // A pane's tab mid-drag along the strip: it follows the pointer, lifted, the one it passed slid aside. Esc puts it back.
  await run(`(() => { const tab = document.querySelector('.strip__tab[data-pane="${editor}"]'); const r = tab.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2
    const to = document.querySelector('.strip__tab[data-pane="${folder}"]').getBoundingClientRect()
    tab.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse', clientX: x, clientY: y }))
    window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', clientX: x + 6, clientY: y }))
    window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', clientX: to.left + to.width / 2 + 6, clientY: y })) })()`)
  const tabsNow = () => run(`[...document.querySelectorAll('.strip__tab')].map((el) => [el.dataset.pane, el.hasAttribute('data-out'), el.hasAttribute('data-dragged'), el.style.transform].join(' ')).join(' | ')`)
  await until(`!!document.querySelector('.strip [data-dragged]') && !!document.querySelector('.strip__tab[data-pane="${folder}"]').style.transform`, 'a tab mid-drag, the next slid aside').catch(async (e) => { t.fail(`${e.message}: ${await tabsNow()}`) })
  await t.settled()
  await both('strip-drag')
  await run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`)
  await until(`!document.querySelector('.strip [data-dragged]')`, 'Esc ended the drag')
  await run(`window.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'mouse' }))`)
  if (JSON.stringify(await paneIds()) !== JSON.stringify([diff, editor, folder])) t.fail(`Esc mid-drag: nothing moved, not ${await paneIds()}`)

  // Maximized from its tab's button: over the whole of the thread's area, the rest kept under it as they were (the
  // row's scroll too). An Esc the editor has no use for restores it.
  const maximized = () => run(`document.querySelector('.panes.has-maximized > .is-maximized')?.dataset.column ?? null`)
  const rowScroll = await run(`document.querySelector('.panes').scrollLeft`)
  await run(`document.querySelector('[data-column="${editor}"] .panes__maximize').click()`)
  await until(`document.querySelector('.panes > .is-maximized')?.dataset.column === '${editor}'`, 'maximized from its button')
  await t.settled()
  // The whole of the row inside its padding (the room around the columns): on the right as on the left.
  const covers = await run(`(() => { const s = ${inner}, c = document.querySelector('[data-column="${editor}"]').getBoundingClientRect(); return [c.left - s.left, c.top - s.top, c.bottom - s.bottom, s.right - s.start - c.right].every((d) => Math.abs(d) < 1) })()`)
  if (!covers) t.fail('maximized: the pane should cover the thread and the rest')
  if (JSON.stringify(await shownPanes()) !== JSON.stringify([editor])) t.fail(`maximized: only it shown, not ${await shownPanes()}`)
  if (!await run(`document.querySelector('[data-column="thread"]').inert`)) t.fail('maximized: the thread under it is out of reach')
  if (await run(`document.querySelector('[data-column="${editor}"] .panes__maximize').getAttribute('aria-label')`) !== 'Restore README.md') t.fail('maximized: its button restores')
  await both('scroll-maximized')
  await run(`document.querySelector('[data-column="${editor}"] .cm-content').focus()`)
  await run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`)
  await until(`!document.querySelector('.panes.has-maximized')`, 'Esc restored it')
  if (await run(`document.querySelector('.panes').scrollLeft`) !== rowScroll) t.fail('restored: the row scrolled as it was')
  if (JSON.stringify(await shownPanes()) !== JSON.stringify([diff, editor, folder])) t.fail(`restored: every pane shown, not ${await shownPanes()}`)

  // Stacked, from the strip's switch: the focused pane in front, and nothing past the window's edge.
  await run(`document.querySelector('.strip__layout [aria-label="Stack panes"]').click()`)
  await until(`!!document.querySelector('.panes--stack')`, 'stacked')
  await t.settled()
  const fits = () => run(`(() => { const p = document.querySelector('.panes'); return p.scrollWidth <= p.clientWidth })()`)
  if (!await fits()) t.fail('stacked: the row passes the window')
  if (JSON.stringify(await shownPanes()) !== JSON.stringify([editor])) t.fail(`stacked: the focused pane in front, not ${await shownPanes()}`)
  await both('stack')

  // A tab in the strip brings its pane to the front, with the focus; ⌃Tab the next; ⌘⌥← the one before.
  const tab = (pane) => run(`[...document.querySelectorAll('.strip__tab')][${JSON.stringify([undefined, diff, editor, folder])}.indexOf(${JSON.stringify(pane)})].click()`)
  const inFront = async (pane, label) => {
    await until(`document.activeElement?.closest('[data-column]')?.dataset.column === '${pane}'`, `${label}: focus`)
    await t.settled()
    if (JSON.stringify(await shownPanes()) !== JSON.stringify([pane])) t.fail(`${label}: ${pane} in front, not ${await shownPanes()}`)
  }
  await tab(diff)
  await inFront(diff, 'strip')
  await key({ key: 'Tab', code: 'Tab', ctrlKey: true })
  await inFront(editor, '⌃Tab')
  await key({ key: 'Tab', code: 'Tab', ctrlKey: true })
  await inFront(folder, '⌃Tab again')
  await key({ key: 'ArrowLeft', code: 'ArrowLeft', [MOD]: true, altKey: true })
  await inFront(editor, '⌘⌥←')
  await tab(diff)
  await inFront(diff, 'strip again')
  await both('stack-changes')
  // Maximized by its shortcut, from the pane with the focus; its title's double click restores it; maximized again,
  // a pane opening restores it.
  await key({ key: 'Enter', code: 'Enter', [MOD]: true, shiftKey: true })
  await until(`document.querySelector('.panes > .is-maximized')?.dataset.column === '${diff}'`, 'maximized by its shortcut')
  await both('stack-maximized')
  await run(`document.querySelector('[data-column="${diff}"] .panes__label').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
  await until(`!document.querySelector('.panes.has-maximized')`, 'a double click restored it')
  await key({ key: 'Enter', code: 'Enter', [MOD]: true, shiftKey: true })
  await until(`document.querySelector('.panes > .is-maximized')?.dataset.column === '${diff}'`, 'maximized again')
  // Opened from outside the window (the agent's pane_open, another client's): in front, the focus left where it was.
  await run(`window.superego.call('local', 'pane.open', { thread: '${id}', kind: 'editor', params: { path: 'src/wheel.mjs' } })`)
  await until(`document.querySelectorAll('.panes > [data-column]').length === 5`, 'a fourth pane')
  await t.settled()
  const fourth = (await paneIds()).at(-1)
  if (JSON.stringify(await shownPanes()) !== JSON.stringify([fourth])) t.fail(`opened: the new pane in front, not ${await shownPanes()}`)
  if (await maximized()) t.fail('opened: the layout restored')
  if (!await fits()) t.fail('stacked with four: the row passes the window')
  await both('stack-opened')

  // A pane's ···, for a view that goes elsewhere too: always, with Move to and what its buttons do (Maximize, Close).
  // Otherwise only what its header had no room for.
  const items = (menu) => run(`[...document.querySelectorAll('${menu} :is(.superego-menu__item, .superego-menu__label)')].map((i) => i.textContent)`)
  const menuOf = async (pane) => {
    await run(`document.querySelector('[data-column="${pane}"] .panes__tab .view-menu__button').click()`)
    await until(`!!document.querySelector('.pane-menu')`, 'a pane menu')
    return items('.pane-menu')
  }
  const closeMenus = async () => {
    for (let i = 0; i < 3 && await run(`!!document.querySelector('.superego-menu')`); i++) {
      await run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`)
      await t.settled()
    }
    await until(`!document.querySelector('.superego-menu')`, 'menus closed')
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  for (const pane of [diff, editor]) {
    if (await run(`!!document.querySelector('[data-column="${pane}"] .panes__tab .panes__more[data-always]')`)) t.fail(`a pane with nowhere to move: no menu of its own`)
  }
  await open('threads.details', {}, `!!document.querySelector('.panes__column .threads-details')`)
  const details = (await paneIds()).at(-1)
  const shown = await menuOf(details)
  // Their keys as a Mac's keycaps say them, or Ctrl+… elsewhere.
  const keys = process.platform === 'darwin' ? ['⌘⇧↩', '⌘W'] : ['Ctrl+Shift+↩', 'Ctrl+W']
  if (!same(shown, [`Maximize${keys[0]}`, 'Move to', `Close${keys[1]}`])) t.fail(`a view's pane's menu: Maximize, Move to and Close, not ${shown}`)
  await run(`[...document.querySelectorAll('.pane-menu .superego-menu__item')].find((i) => i.textContent === 'Move to').click()`)
  await until(`!!document.querySelector('.view-menu__places [data-place]')`, 'Move to →')
  await both('tab-menu')
  await closeMenus()
  // The menu that opens panes: a right-click on an entry is its view's menu, which takes it out of there.
  await run(`document.querySelector('.thread__panes').click()`)
  await until(`document.querySelectorAll('.superego-menu .superego-menu__item').length > 0`, 'the menu that opens panes')
  const offered = await items('.superego-menu')
  await run(`(() => { const i = document.querySelector('.superego-menu .superego-menu__item'); const r = i.getBoundingClientRect(); i.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.left + 10, clientY: r.top + 5 })) })()`)
  await until(`!!document.querySelector('.view-menu [data-remove]')`, 'an entry\'s own menu')
  if (await run(`document.querySelector('.view-menu [data-remove]').textContent`) !== 'Remove from pane menu') t.fail('an entry\'s menu: Remove from pane menu')
  await both('open-menu-entry')
  await run(`document.querySelector('.view-menu [data-remove]').click()`)
  await until(`![...document.querySelectorAll('.superego-menu .superego-menu__item')].some((i) => i.textContent === ${JSON.stringify(offered[0])})`, `${offered[0]} out of the menu that opens panes`)
  await closeMenus()

  // Its shortcut toggles it back.
  await key({ key: '|', code: 'Backslash', [MOD]: true, shiftKey: true })
  await until(`!document.querySelector('.panes--stack')`, 'scrolled again')

  // Changes in a worktree thread: since main by default, its picker offering the uncommitted and the staged too; the
  // base picked kept in the pane's params.
  const { id: branchId } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, options: { worktrees: true }, title: 'On a branch' })`)
  const cwd = await run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${branchId}').cwd)`)
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=x', '-c', 'user.email=x@x', ...args])
  appendFileSync(join(cwd, 'README.md'), '\nCommitted on the branch.\n')
  writeFileSync(join(cwd, 'src', 'wheel.mjs'), `// Seeds the hamsters earn on their wheels, and the laps they ran while you were away, for a day at most.
export const SEEDS_PER_LAP = { wooden: 1, silver: 2, golden: 4 }

export function seedsFor(hamster, laps) {
  // A wheel the shop sold before the rates knew it (a beta save's "gold") earns as the wheel it became, rather than NaN: the save is fixed the next time it's written.
  const rate = SEEDS_PER_LAP[hamster.wheel === 'gold' ? 'golden' : hamster.wheel]
  return Math.floor(laps * rate)
}
`)
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), Array.from({ length: 40 }, (_, i) => `  pkg-${i}: 1.0.${i}`).join('\n') + '\n')
  git('add', '-A')
  git('commit', '-qm', 'branch work')
  writeFileSync(join(cwd, 'NOTES.md'), 'Staged.\n')
  git('add', 'NOTES.md')
  appendFileSync(join(cwd, 'README.md'), 'Not committed yet.\n')
  await until(`(${threadRow('On a branch')}?.click(), document.querySelector('.thread__title')?.title === 'On a branch')`, 'the branch thread shown')
  await run(`window.superego.call('local', 'pane.open', { thread: '${branchId}', kind: 'diff' })`)
  await until(`document.querySelector('.git-base')?.textContent.startsWith('Since ')`, 'Changes since main')
  // Each file's diff highlighted, the lockfile folded.
  const highlighted = `[...document.querySelectorAll('.git-changes diffs-container')].some((d) => d.shadowRoot?.querySelector('[data-line] span[style]'))`
  await until(`document.querySelectorAll('.diffs-file').length === 4 && ${highlighted}`, 'the changes since main, highlighted', 30_000)
  if (!await run(`[...document.querySelectorAll('.diffs-file')].find((r) => r.textContent.includes('pnpm-lock.yaml'))?.textContent.includes('Lockfile · Show diff')`)) t.fail('the lockfile folded')
  const changesPane = `document.querySelector('.git-changes').closest('[data-column]')`
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await until(highlighted, 'highlighted again')
    await t.shot(`panes-changes-${theme}`)
    await t.shot(`panes-changes-pane-${theme}`, changesPane)
  }
  // Wrap lines, at the end of its header: the long comment wrapped within the pane, its number at its first line.
  const wrapBox = `document.querySelector('.diffs-wrap input')`
  const overflowIs = (what) => `[...document.querySelectorAll('.git-changes diffs-container')].some((d) => d.shadowRoot?.querySelector('pre')?.dataset.overflow === '${what}')`
  await run(`${wrapBox}.click()`)
  await until(`${overflowIs('wrap')} && ${highlighted}`, 'its lines wrapped', 30_000)
  const wrapped = await run(`(() => {
    const root = [...document.querySelectorAll('.git-changes diffs-container')].find((d) => d.shadowRoot?.textContent.includes('the next time it')).shadowRoot
    const line = [...root.querySelectorAll('[data-line]')].find((l) => l.textContent.includes('the next time it'))
    const number = root.querySelector('[data-column-number][data-line-index="' + line.dataset.lineIndex + '"]')
    const r = line.getBoundingClientRect(), n = number.getBoundingClientRect(), d = number.querySelector('[data-line-number-content]').getBoundingClientRect()
    return { height: r.height, right: r.right, paneRight: document.querySelector('.git-changes .diffs').getBoundingClientRect().right, numberHeight: n.height, digitsTop: d.top - r.top }
  })()`)
  if (!(wrapped.height >= 36) || wrapped.right > wrapped.paneRight + 1) t.fail(`panes: a long line not wrapped within the pane: ${JSON.stringify(wrapped)}`)
  if (Math.abs(wrapped.numberHeight - wrapped.height) > 1 || Math.abs(wrapped.digitsTop) > 2) t.fail(`panes: a wrapped line's number not at its first line: ${JSON.stringify(wrapped)}`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await until(highlighted, 'highlighted again')
    await t.shot(`panes-changes-wrapped-${theme}`, changesPane)
  }
  await run(`${wrapBox}.click()`)
  await until(overflowIs('scroll'), 'its lines unwrapped')
  await run(`document.querySelector('.git-base').click()`)
  await until(`document.querySelectorAll('.superego-menu__item').length === 3`, 'the base picker')
  const bases = await items('.superego-menu')
  if (!same(bases.slice(0, 2), ['Uncommitted', 'Staged']) || !bases[2].startsWith('Since ')) t.fail(`bases: Uncommitted, Staged, Since main, not ${bases}`)
  await both('changes-base')
  await run(`[...document.querySelectorAll('.superego-menu__item')].find((i) => i.textContent.startsWith('Staged')).click()`)
  await until(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${branchId}').panes[0].params?.base === 'staged')`, 'staged kept in the pane')
  await until(`!document.querySelector('.superego-menu') && document.querySelector('.git-base')?.textContent === 'Staged' && document.querySelectorAll('.diffs-file').length === 1`, 'the staged changes')
  await both('changes-staged')

  // A huge diff: 10,000 files changed and a 20,000-line file each of whose lines changed, uncommitted. Changes opened
  // on it, scrolled through to its end, then its 20,000-line file shown and scrolled through; the window's long tasks
  // and the daemon's answers to another call (every 50 ms) timed all along (changes-numbers.json).
  // Made before the app started (test/showcase/changes-setup.mjs).
  const huge = join(process.env.SUPEREGO_HOME, 'huge')
  const { id: hugeId } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(huge)}, title: 'Every icon, regenerated' })`)
  await until(`(${threadRow('Every icon, regenerated')}?.click(), document.querySelector('.thread__title')?.title === 'Every icon, regenerated')`, 'the huge thread shown')
  await run(`(() => {
    window.__long = []; new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__long.push(e.duration) }).observe({ type: 'longtask', buffered: false })
    window.__pings = { worst: 0, count: 0, on: true }
    window.__pings.slow = []
    const ping = () => { if (!window.__pings.on) return; const at = performance.now(); window.superego.call('local', 'thread.list', {}).then(() => { const ms = performance.now() - at; if (ms > 250) window.__pings.slow.push([Math.round(at - (window.__opened ?? at)), Math.round(ms)]); window.__pings.worst = Math.max(window.__pings.worst, ms); window.__pings.count++; setTimeout(ping, 50) }) }
    ping()
  })()`)
  const hugeOpened = Date.now()
  await run(`window.__opened = performance.now()`)
  await run(`window.superego.call('local', 'pane.open', { thread: '${hugeId}', kind: 'diff' })`)
  await until(`document.querySelectorAll('.diffs-file').length > 5`, 'its files listed', 180_000)
  const firstRows = Date.now() - hugeOpened
  console.log('panes: answers slower than 250 ms ([since Changes opened, ms]):', await run(`JSON.stringify(window.__pings.slow)`))
  await until(`[...document.querySelectorAll('.git-changes diffs-container')].some((d) => d.shadowRoot?.querySelector('[data-line]'))`, 'the first diffs drawn', 30_000)
  const firstDiffs = Date.now() - hugeOpened
  const hugePane = `document.querySelector('.git-changes').closest('[data-column]')`
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`panes-changes-huge-${theme}`, hugePane)
  }
  // Scrolled to its end a screen a frame.
  const scrolled = Date.now()
  await run(`new Promise((done) => {
    const box = document.querySelector('.git-changes .diffs')
    let frames = 0, last = performance.now(), worst = 0
    const step = () => {
      const now = performance.now(); worst = Math.max(worst, now - last); last = now; frames++
      box.scrollTop += box.clientHeight
      if (box.scrollTop + box.clientHeight >= box.scrollHeight - 2 || frames > 20000) { window.__scroll = { frames, worst }; done() } else requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })`)
  const scrollMs = Date.now() - scrolled
  const scroll = JSON.parse(await run(`JSON.stringify(window.__scroll)`))
  await until(`[...document.querySelectorAll('.diffs-file')].some((r) => r.textContent.includes('icon-09999.ts'))`, 'its last file')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`panes-changes-huge-end-${theme}`, hugePane)
  }
  // Its 20,000-line file, folded as large until asked for: shown, and scrolled through.
  const hugeRow = `[...document.querySelectorAll('.diffs-file')].find((r) => r.querySelector('.diffs-file__path')?.title === 'src/huge.ts')`
  await run(`document.querySelector('.git-changes .diffs').scrollTop = 0`)
  await until(`${hugeRow}?.textContent.includes('Large diff · Show diff')`, 'the huge file folded', 30_000)
  const asked = Date.now()
  await run(`${hugeRow}.querySelector('.diffs-file__show').click()`)
  await until(`[...document.querySelectorAll('.git-changes diffs-container')].some((d) => d.shadowRoot?.textContent.includes('value19'))`, 'the huge file drawn', 60_000)
  const hugeMs = Date.now() - asked
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`panes-changes-huge-file-${theme}`, hugePane)
  }
  await run(`new Promise((done) => {
    const box = document.querySelector('.git-changes .diffs')
    let frames = 0, last = performance.now(), worst = 0
    const step = () => {
      const now = performance.now(); worst = Math.max(worst, now - last); last = now; frames++
      box.scrollTop += box.clientHeight
      if (frames >= 300) { window.__hugeScroll = { frames, worst }; done() } else requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })`)
  const hugeScroll = JSON.parse(await run(`JSON.stringify(window.__hugeScroll)`))
  // Listed again (as Refresh and the thread's moving on do), git's reads of the files now warm.
  const warmList = await run(`(async () => { const at = performance.now(); await window.superego.call('local', 'git.diff', { thread: '${hugeId}' }); return Math.round(performance.now() - at) })()`)
  await run(`window.__pings.on = false`)
  const long = JSON.parse(await run(`JSON.stringify(window.__long)`))
  const pings = JSON.parse(await run(`JSON.stringify(window.__pings)`))
  // Long lines wrapped: 2,000 lines of some 300 characters, each changed (made by changes-setup.mjs), with Wrap lines
  // on: shown, and scrolled through a screen a frame, the window's long tasks counted; every line drawn in its own room
  // (none overlapping the next, the list's rows as tall as their wrapped lines), down to the last.
  const longRepo = join(process.env.SUPEREGO_HOME, 'long')
  const { id: longId } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(longRepo)}, title: 'Statement notes' })`)
  await until(`(${threadRow('Statement notes')}?.click(), document.querySelector('.thread__title')?.title === 'Statement notes')`, 'the long thread shown')
  await run(`window.superego.call('local', 'pane.open', { thread: '${longId}', kind: 'diff' })`)
  const longRow = `[...document.querySelectorAll('.diffs-file')].find((r) => r.querySelector('.diffs-file__path')?.title === 'src/notes.ts')`
  await until(`${longRow}?.textContent.includes('Large diff · Show diff')`, 'the long file folded', 30_000)
  await run(`${wrapBox}.click()`)
  await until(`${wrapBox}.checked`, 'Wrap lines on')
  await run(`window.__long = []`)
  const longAsked = Date.now()
  await run(`${longRow}.querySelector('.diffs-file__show').click()`)
  await until(`[...document.querySelectorAll('.git-changes diffs-container')].some((d) => d.shadowRoot?.querySelector('pre')?.dataset.overflow === 'wrap' && d.shadowRoot.textContent.includes('note1 '))`, 'the long file drawn, wrapped', 60_000)
  const longShownMs = Date.now() - longAsked
  const noOverlap = `(() => {
    const bad = []
    for (const d of document.querySelectorAll('.git-changes diffs-container')) {
      const rows = [...(d.shadowRoot?.querySelectorAll('[data-content] > *') ?? [])].map((e) => e.getBoundingClientRect()).filter((r) => r.height > 0)
      for (let i = 1; i < rows.length; i++) if (rows[i].top < rows[i - 1].bottom - 1) bad.push([i, rows[i - 1].bottom, rows[i].top])
      for (const l of d.shadowRoot?.querySelectorAll('[data-line]') ?? []) if (l.scrollWidth > l.clientWidth + 1) bad.push(['wider than its row', l.dataset.line])
    }
    return bad.length ? JSON.stringify(bad.slice(0, 5)) : true
  })()`
  const overlapped = async (where) => { const got = await run(noOverlap); if (got !== true) t.fail(`panes: wrapped lines overlapping ${where}: ${got}`) }
  await overlapped('as first drawn')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`panes-changes-long-wrapped-${theme}`, hugePane)
  }
  await run(`new Promise((done) => {
    const box = document.querySelector('.git-changes .diffs')
    let frames = 0, last = performance.now(), worst = 0
    const step = () => {
      const now = performance.now(); worst = Math.max(worst, now - last); last = now; frames++
      box.scrollTop += box.clientHeight
      if (box.scrollTop + box.clientHeight >= box.scrollHeight - 2 || frames > 5000) { window.__wrapScroll = { frames, worst }; done() } else requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })`)
  const wrapScroll = JSON.parse(await run(`JSON.stringify(window.__wrapScroll)`))
  await until(`[...document.querySelectorAll('.git-changes diffs-container')].some((d) => d.shadowRoot?.textContent.includes('note1999 '))`, 'the last long line drawn', 30_000)
  await overlapped('at the end')
  // Halfway back up, in one jump: still each line in its own room.
  await run(`(() => { const box = document.querySelector('.git-changes .diffs'); box.scrollTop = box.scrollHeight / 2 })()`)
  await until(`[...document.querySelectorAll('.git-changes diffs-container')].some((d) => d.shadowRoot?.querySelector('[data-line]'))`, 'lines drawn halfway')
  await overlapped('halfway')
  const wrapLong = JSON.parse(await run(`JSON.stringify(window.__long)`))
  await run(`${wrapBox}.click()`)
  await until(`!${wrapBox}.checked`, 'Wrap lines off')
  const numbers = {
    wrappedLongLines: {
      lines: 4_000, shownMs: longShownMs, scrollFrames: wrapScroll.frames, worstScrollFrameMs: Math.round(wrapScroll.worst),
      longTasks: wrapLong.length, longestTaskMs: Math.round(Math.max(0, ...wrapLong)),
    },
    files: 10_001, hugeFileLines: 20_000,
    firstRowsMs: firstRows, firstDiffsMs: firstDiffs, listedAgainMs: warmList, scrollToEndMs: scrollMs, scrollFrames: scroll.frames, worstScrollFrameMs: Math.round(scroll.worst),
    hugeFileShownMs: hugeMs, hugeScrollFrames: hugeScroll.frames, worstHugeScrollFrameMs: Math.round(hugeScroll.worst),
    longTasks: long.length, longestTaskMs: Math.round(Math.max(0, ...long)), longTaskMs: Math.round(long.reduce((a, b) => a + b, 0)),
    daemonPings: pings.count, slowestDaemonAnswerMs: Math.round(pings.worst),
  }
  console.log('panes: Changes on 10,000 files and a 20,000-line one:', JSON.stringify(numbers))
  writeFileSync(join(process.env.SUPEREGO_SHOWCASE_OUT, 'changes-numbers.json'), JSON.stringify(numbers, null, 2) + '\n')
})
