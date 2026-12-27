// The window's drag region (run by `test/look.sh <dir> titlebar-drag`): the empty room of the title bar moves the
// window, its controls don't. A long thread scrolled to its end (what's scrolled out of sight above the thread still has
// its box up there), alone, with a pane beside it scrolled too, the sidebar collapsed, focus mode on, at a narrow
// window's width and zoomed to a phone's (the bar of its own). At each, checks points of the bar's empty room are drag and every
// control on it is no-drag, then a screenshot of the window's top with the region painted (green: drag, red: no-drag),
// and of the whole window as it is (window-<name>-<light|dark>.png).
// Into $SUPEREGO_SHOWCASE_OUT.
//
// The region is worked out as Electron builds it (shell/browser/native_window.cc, from what Blink sends): every
// element drawn as a box (not inline, not hidden) whose computed app-region isn't `none` gives its box, whole, clipped
// by nothing (a scroller's content out of sight above it included), in document order, drag added and no-drag taken
// away, the last one at a point winning.
import { capture, openApp } from './harness.mjs'
import { writeFileSync } from 'node:fs'
import { threads } from './showcase/threads.mjs'

const OUT = process.env.SUPEREGO_SHOWCASE_OUT

/** In the page: `window.__region(x, y)`, 'drag', 'no-drag' or 'none', as the window has it now. */
const REGION = `(() => {
  window.__region = (x, y) => {
    let at = 'none'
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.id === 'drag-region') continue
        const style = getComputedStyle(el)
        const mode = style.getPropertyValue('-webkit-app-region')
        if ((mode === 'drag' || mode === 'no-drag') && style.visibility === 'visible' && style.display !== 'inline') {
          const r = el.getBoundingClientRect()
          if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) at = mode
        }
        if (el.shadowRoot) walk(el.shadowRoot)
      }
    }
    walk(document)
    return at
  }
})()`

/**
 * In the page: what's wrong with the region now, `bar` the bar's selector: points of its empty room that aren't drag
 * (beside the title, between it and the bar's end, above each pane, the gutter under the bar), and its controls that
 * aren't no-drag.
 */
const CHECK = (bar) => `(() => {
  const bar = document.querySelector(${JSON.stringify(bar)})
  const b = bar.getBoundingClientRect()
  const y = Math.round(b.top + b.height / 2)
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[data-out]') }
  const name = (el) => (el.getAttribute('aria-label') || el.title || el.textContent || el.className).trim().replace(/\\s+/g, ' ').slice(0, 40)
  // On a phone's layout, the tabs under its bar (the strip, down to the cards) are the bar's too.
  const controls = [...bar.querySelectorAll('button, a, input, select, textarea, [role="button"], [role="combobox"], [role="tab"], .thread__title, .strip__map'), ...document.querySelectorAll('.strip--narrow [role="tab"]')].filter(shown)
  const covered = (x, y) => controls.some((el) => { const r = el.getBoundingClientRect(); return x >= r.left - 2 && x < r.right + 2 && y >= r.top - 2 && y < r.bottom + 2 })
  const problems = []
  const empty = []
  // Every few px along the bar's middle and near its top, where nothing's drawn.
  for (let x = Math.round(b.left) + 4; x < b.right - 4; x += 6) for (const at of [y, Math.round(b.top) + 3]) if (!covered(x, at)) empty.push([x, at, 'the bar'])
  // The gutter between the bar and the sheets under it (in the window: a phone's next card runs off its edge), where no
  // control is (a phone's tabs).
  for (const sheet of document.querySelectorAll('.panes > .panes__column')) {
    const r = sheet.getBoundingClientRect()
    const x = Math.round(Math.max(r.left, 0) + (Math.min(r.right, innerWidth) - Math.max(r.left, 0)) / 2)
    const at = Math.round((b.bottom + r.top) / 2)
    if (r.top - b.bottom >= 2 && r.right > r.left && r.left < innerWidth && !covered(x, at)) empty.push([x, at, 'the gutter over a column'])
  }
  const gaps = new Set()
  for (const [x, at, where] of empty) {
    // The window's own buttons (macOS's traffic lights) are the system's, over the bar's start.
    if (x < 76 && at < b.top + 40 && !document.querySelector('.app.is-narrow')) continue
    const mode = __region(x, at)
    if (mode !== 'drag') gaps.add(where + ' at ' + x + ',' + at + ': ' + mode)
  }
  problems.push(...[...gaps].slice(0, 8))
  if (gaps.size > 8) problems.push('…and ' + (gaps.size - 8) + ' more points not drag')
  for (const el of controls) {
    const r = el.getBoundingClientRect()
    const mode = __region(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2))
    if (mode !== 'no-drag') problems.push('control ' + name(el) + ': ' + mode)
  }
  return { problems, points: empty.length, controls: controls.length }
})()`

/** In the page: the region over the window's top `height` px, painted, on a canvas laid over it. */
const PAINT = (height) => `(() => {
  document.getElementById('drag-region')?.remove()
  const canvas = document.createElement('canvas')
  canvas.id = 'drag-region'
  canvas.width = innerWidth
  canvas.height = ${height}
  canvas.style.cssText = 'position: fixed; z-index: 100000; top: 0; left: 0; pointer-events: none'
  const g = canvas.getContext('2d')
  const cell = 2
  for (let y = 0; y < ${height}; y += cell) for (let x = 0; x < innerWidth; x += cell) {
    const mode = __region(x + 1, y + 1)
    if (mode === 'none') continue
    g.fillStyle = mode === 'drag' ? 'rgb(0 170 60 / .32)' : 'rgb(230 30 30 / .42)'
    g.fillRect(x, y, cell, cell)
  }
  document.body.append(canvas)
})()`

await openApp({ name: 'titlebar-drag', timeout: 300_000 }, async (t) => {
  const { run, until, win } = t
  await t.resize(1400, 800)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: 'Review the seed shop' })`)
  await run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(threads[0].prompt)} })`)
  await until(`window.superego.call('local', 'thread.list', {}).then((list) => ['done', 'error'].includes(list.find((s) => s.id === '${id}')?.status.state))`, 'answer')
  await until(`([...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.textContent.includes('Review the seed shop'))?.click(), !!document.querySelector('.titlebar__title'))`, 'thread shown')
  await t.settled()
  await run(REGION)
  // A long thread, scrolled to its end: what's above runs far up past the title bar, out of sight.
  const scrolled = async () => {
    await run(`(() => {
      const column = document.querySelector('.thread__column')
      if (column && !column.querySelector('.drag-test-length')) column.prepend(Object.assign(document.createElement('div'), { className: 'drag-test-length', style: 'height: 4000px' }))
      for (const s of document.querySelectorAll('.thread__scroll, .panes__column [class*="scroll"]')) s.scrollTop = s.scrollHeight
    })()`)
    await t.settled()
  }
  const check = async (name, { bar = '.app__titlebar', height = 90 } = {}) => {
    await scrolled()
    await until(`document.querySelector('.thread__scroll')?.scrollTop > 1000`, `${name}: the thread scrolled down`)
    const { problems, points, controls } = await run(CHECK(bar))
    console.log(`${name}: ${points} empty points, ${controls} controls${problems.length ? `\n  ${problems.join('\n  ')}` : ''}`)
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await run(PAINT(height))
      await t.settled()
      const zoom = win().webContents.getZoomFactor()
      writeFileSync(`${OUT}/drag-${name}-${theme}.png`, (await capture(win().webContents, { x: 0, y: 0, width: Math.floor(await run('innerWidth') * zoom), height: Math.round(height * zoom) })).toPNG())
      await run(`document.getElementById('drag-region').remove()`)
      writeFileSync(`${OUT}/window-${name}-${theme}.png`, (await capture(win().webContents)).toPNG())
    }
    if (problems.length) t.fail(`${name}: ${problems.join('; ')}`)
  }

  await check('thread')
  await t.call('pane.open', { thread: id, kind: 'diff' })
  await until(`document.querySelectorAll('.panes > .panes__column').length > 1`, 'a pane beside the thread')
  await check('pane')
  await t.mouse('.app__sidebar-button')
  await until(`Boolean(document.querySelector('.app__sidebar .psb-col'))`, 'the sidebar collapsed')
  await check('collapsed')
  await t.mouse('.app__sidebar-button')
  await until(`Boolean(document.querySelector('.app__sidebar .psb'))`, 'the sidebar open again')
  await run(`document.querySelector('.psb__head .focus-button').click()`)
  await until(`document.querySelector('.psb__head .focus-button')?.getAttribute('aria-pressed') === 'true' || document.querySelector('.psb__head .focus-button.is-on')`, 'focus mode on')
  await check('focus-mode')
  await run(`document.querySelector('.psb__head .focus-button').click()`)
  await t.resize(1000, 700)
  await check('narrow')
  // The window's narrowest (600) zoomed in: a phone's layout, its bar of its own.
  await t.resize(600, 800)
  await t.zoom(1.5)
  await until(`Boolean(document.querySelector('.app.is-narrow .app__mobilebar'))`, 'the phone layout')
  await check('phone', { bar: '.app__mobilebar', height: 110 })
})
