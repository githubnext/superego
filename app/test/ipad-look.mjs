// iPad layout directions, for choosing between (run by `test/look.sh <dir> ipad-look`): the web build in a browser window
// made an iPad's (a finger, its status bar's and home indicator's safe areas, 2×), paired by Web access to this home,
// on a thread with two editors beside it. Each direction is today's build with its widths moved: its
// media queries rewritten as the page loads (`matchMedia` and the stylesheets' @media rules) and a little CSS of its
// own. Each at every iPad size, into $SUPEREGO_SHOWCASE_OUT as <direction>-<size>.png. Dark, as the user's.
import { BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { openApp } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

const SIZES = {
  'mini-portrait': [744, 1133], 'mini-landscape': [1133, 744],
  'air11-portrait': [820, 1180], 'air11-landscape': [1180, 820],
  'pro11-portrait': [834, 1194], 'pro11-landscape': [1194, 834],
  'pro13-portrait': [1024, 1366], 'pro13-landscape': [1366, 1024],
  'split-half': [507, 1194],
}
// Cards wider than a phone's: text at its size, the drawer as wide as the sidebar would be rather than 86%.
const CARDS = '@media (min-width: 601px) { :root { --superego-text-device: 1 } .app__drawer > .app__sidebar { width: 380px !important } }'
const NARROW = '(max-width: 599px)'
const TIGHT = '(min-width: 600px) and (max-width: 760px)'

// What each direction changes: `media`, whole queries the scripts ask for, as they are → as the direction has them;
// `css`, pieces of the stylesheets' @media queries; `style`, CSS of its own; `stack`, the widths where a thread's
// panes share one column.
const DIRECTIONS = {
  today: {},
  // A: cards in portrait (up to the 13"), desktop in landscape.
  a: {
    media: { [NARROW]: `${NARROW}, (orientation: portrait) and (max-width: 1100px)` },
    css: [['(max-width: 599px)', ['(max-width: 599px)', '(orientation: portrait) and (max-width: 1100px)']]],
    style: CARDS,
  },
  // B: the desktop layout, the sidebar collapsed to its rail below 1200, opened over the thread.
  b: {
    media: { [TIGHT]: '(min-width: 600px) and (max-width: 1199px)' },
    style: `@media (min-width: 600px) and (max-width: 1199px) {
      .app.has-sidebar:not(.is-collapsed) .app__sidebar { position: absolute; z-index: 20; inset: 0 auto 0 0; background: var(--superego-bg); box-shadow: 0 0 0 1px var(--superego-border), 0 12px 48px rgb(0 0 0 / .35); }
      .app.has-sidebar:not(.is-collapsed) .app__body { position: relative; }
    }`,
  },
  // C: cards below 900; 900–1199 the rail and the thread with its panes in one column; desktop from 1200.
  c: {
    media: { [NARROW]: '(max-width: 899px)', [TIGHT]: '(min-width: 900px) and (max-width: 1199px)' },
    css: [['(max-width: 599px)', ['(max-width: 899px)']], ['(min-width: 600px)', ['(min-width: 900px)']]],
    style: CARDS,
    stack: [900, 1199],
  },
  // D: C's widths, the middle band's sidebar hidden rather than a rail (its button would open it over the thread, as
  // B's), the thread and its pane column sharing the whole width.
  d: {
    media: { [NARROW]: '(max-width: 899px)' },
    css: [['(max-width: 599px)', ['(max-width: 899px)']], ['(min-width: 600px)', ['(min-width: 900px)']]],
    style: `${CARDS}
    @media (min-width: 900px) and (max-width: 1199px) {
      .app__body > .app__sidebar, .app__body > .app__edge { display: none; }
    }`,
    stack: [900, 1199],
  },
}

/** The script that makes the page a direction's, before its own. */
const rewrite = ({ media = {}, css = [], style = '' }) => `(() => {
  const MEDIA = ${JSON.stringify(media)}, CSS = ${JSON.stringify(css)}, STYLE = ${JSON.stringify(style)}
  const own = window.matchMedia.bind(window)
  window.matchMedia = (query) => own(MEDIA[query] ?? query)
  // Each query of a list, with a piece swapped, becomes a query per replacement.
  const swap = (text) => text.split(/,(?![^(]*\\))/).flatMap((query) => {
    for (const [from, to] of CSS) if (query.includes(from)) return to.map((each) => query.replace(from, each))
    return [query]
  }).join(', ')
  const done = new WeakSet()
  const walk = (rules) => { for (const rule of rules) {
    if (rule instanceof CSSMediaRule) { const next = swap(rule.media.mediaText); if (next !== rule.media.mediaText) rule.media.mediaText = next }
    if (rule.cssRules) walk(rule.cssRules)
  } }
  const all = () => { for (const sheet of document.styleSheets) { if (done.has(sheet)) continue; try { walk(sheet.cssRules); done.add(sheet) } catch (error) { if (error.name !== 'InvalidAccessError' && error.name !== 'SecurityError') throw error } } }
  new MutationObserver(all).observe(document, { childList: true, subtree: true })
  addEventListener('load', all)
  setInterval(all, 200)
  if (STYLE) document.addEventListener('DOMContentLoaded', () => { const el = document.createElement('style'); el.textContent = STYLE; document.head.append(el) })
})()`

await openApp({ name: 'ipad-look', timeout: 900_000 }, async (t) => {
  const { run, until } = t
  const step = (what) => console.log(`ipad-look: ${what}`)
  await until(`Boolean(document.querySelector('.app__empty'))`, 'the window')
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  const state = (id) => `window.superego.call('local', 'thread.list', {}).then((list) => list.find((s) => s.id === '${id}')?.status.state)`
  const turnOn = async (id, text) => {
    await run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(text)} })`)
    await until(`${state(id)}.then((s) => s === 'done' || s === 'error')`, `answer in ${id}`)
  }
  const ids = []
  for (const thread of threads.slice(0, 2)) {
    const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)} })`)
    ids.push(id)
    await turnOn(id, thread.prompt)
    for (const text of thread.followUps) await turnOn(id, text)
  }
  for (const title of ['Name the hamsters', 'Retry the save sync with backoff', 'Check every hamster’s laps against the wheel’s own lap counter']) {
    await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: ${JSON.stringify(title)} })`)
  }
  const id = ids[0]
  for (const each of ids) await run(`window.superego.call('local', 'thread.seen', { thread: '${each}' })`)
  await run(`window.superego.call('local', 'pane.open', { thread: '${id}', kind: 'editor', params: { path: 'src/wheel.mjs' } })`)
  await run(`window.superego.call('local', 'pane.open', { thread: '${id}', kind: 'editor', params: { path: 'test/wheel.test.mjs' } })`)
  const layout = (value) => t.call('action.run', { id: 'pane.setLayout', params: { thread: id, layout: value } })
  await layout('scroll')
  const title = await run(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((t) => t.id === '${id}').title)`)

  // The iPad: a browser window on this home's web access, paired.
  const port = 20000 + Math.floor(Math.random() * 20000)
  await run(`window.superego.call('local', 'settings.set', { key: 'web.port', value: ${port} })`)
  await run(`window.superego.call('local', 'settings.set', { key: 'web.access', value: 'local' })`)
  const { link } = await until(`window.superego.call('local', 'web.pair', {}).catch(() => undefined)`, 'a pairing link')
  const ipad = new BrowserWindow({ show: false, width: 834, height: 1194, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
  const p = t.on(() => ipad.webContents, 'ipad')
  await ipad.loadURL('about:blank')
  const cdp = ipad.webContents.debugger
  cdp.attach()
  const metrics = ([width, height]) => Promise.all([
    cdp.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, screenWidth: width, screenHeight: height, deviceScaleFactor: 2, mobile: true }),
    cdp.sendCommand('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom: 20, left: 0, right: 0 } }),
  ])
  await metrics(SIZES['pro11-portrait'])
  await cdp.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await cdp.sendCommand('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' })
  await cdp.sendCommand('Page.enable')
  await ipad.loadURL(link)
  await p.until(`window.superego?.web === true && Boolean(document.querySelector('.app'))`, 'the iPad’s page')
  await t.theme('dark', [p])
  // The thread picked from the sidebar, wide: the window keeps it across reloads.
  await p.until(`[...document.querySelectorAll('.app__sidebar .superego-list-item')].some((row) => row.textContent.includes(${JSON.stringify(title.slice(0, 12))}))`, 'the thread’s row')
  await p.run(`[...document.querySelectorAll('.app__sidebar .superego-list-item')].find((row) => row.textContent.includes(${JSON.stringify(title.slice(0, 12))})).click()`)
  await p.until(`document.querySelectorAll('.transcript .msg').length >= 2`, 'the thread')
  const origin = new URL(ipad.webContents.getURL()).origin

  // The status bar, drawn in where the system draws it.
  const chrome = `(() => {
    if (document.getElementById('ipad-chrome')) return
    const bar = document.createElement('div')
    bar.id = 'ipad-chrome'
    bar.style.cssText = 'position: fixed; inset: 0 0 auto; height: 24px; z-index: 2147483647; pointer-events: none; color: CanvasText; font: 600 13px -apple-system, system-ui, sans-serif'
    bar.innerHTML = '<span style="position: absolute; top: 5px; left: 22px">9:41 Mon 28 Dec</span><span style="position: absolute; top: 6px; right: 22px; width: 25px; height: 12px; border-radius: 4px; border: 1px solid currentColor; opacity: .9"><i style="position: absolute; inset: 1.5px 5px 1.5px 1.5px; border-radius: 2px; background: currentColor"></i></span>'
      + '<span style="position: fixed; bottom: 7px; left: 50%; width: 300px; height: 5px; margin-left: -150px; border-radius: 3px; background: currentColor"></span>'
    document.body.append(bar)
  })()`
  // Panes in sight loaded (a while at most: one out of sight may wait to be shown).
  const loaded = async () => {
    for (let i = 0; i < 32; i++) {
      const loading = await p.run(`[...document.querySelectorAll('.app__main *')].some((el) => !el.children.length && el.textContent.trim().startsWith('Loading') && el.getBoundingClientRect().right > 0 && el.getBoundingClientRect().left < innerWidth)`)
      if (!loading) return
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  const shot = async (name) => {
    await loaded()
    await p.run(chrome)
    await p.settled()
    let data
    for (const params of [{}, { captureBeyondViewport: true }, {}, { captureBeyondViewport: true }]) {
      data = await Promise.race([cdp.sendCommand('Page.captureScreenshot', { format: 'png', ...params }).then((r) => r.data), new Promise((resolve) => setTimeout(resolve, 3000))])
      if (data) break
    }
    if (!data) t.fail(`${name}: no frame to take`)
    writeFileSync(`${process.env.SUPEREGO_SHOWCASE_OUT}/${name}.png`, Buffer.from(data, 'base64'))
    step(name)
  }

  // The page made a direction's from its next load.
  let script
  const use = async (direction) => {
    if (script) await cdp.sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier: script })
    script = (await cdp.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: rewrite(direction) })).identifier
  }
  for (const [name, direction] of Object.entries(DIRECTIONS)) {
    await use(direction)
    for (const [size, wh] of Object.entries(SIZES)) {
      const stacked = direction.stack && wh[0] >= direction.stack[0] && wh[0] <= direction.stack[1]
      await layout(stacked ? 'stack' : 'scroll')
      await metrics(wh)
      await ipad.loadURL(`${origin}/`)
      await p.until(`window.superego?.web === true && document.querySelectorAll('.transcript .msg').length >= 2 && innerWidth === ${wh[0]}`, `${name} at ${size}`)
      await p.run(`document.querySelector('.thread__scroll')?.scrollTo(0, 1e6)`)
      await shot(`${name}-${size}`)
    }
  }
  // B's sidebar opened over the thread, at the 11" in portrait; then C's cards with the editor's tab picked, and its drawer.
  await metrics(SIZES['pro11-portrait'])
  await layout('scroll')
  await use(DIRECTIONS.b)
  await ipad.loadURL(`${origin}/`)
  await p.until(`document.querySelectorAll('.transcript .msg').length >= 2 && Boolean(document.querySelector('.app.is-collapsed'))`, 'b, collapsed')
  await p.run(`document.querySelector('.app__sidebar-button').click()`)
  await p.until(`!document.querySelector('.app.is-collapsed')`, 'b, the sidebar opened')
  await shot('b-pro11-portrait-open')
  await use(DIRECTIONS.c)
  await ipad.loadURL(`${origin}/`)
  await p.until(`Boolean(document.querySelector('.app.is-narrow')) && document.querySelectorAll('.transcript .msg').length >= 2`, 'cards')
  await p.run(`[...document.querySelectorAll('.app__main button, .app__main [role="tab"]')].find((el) => el.textContent.trim().startsWith('wheel.mjs')).click()`)
  await p.settled()
  await new Promise((resolve) => setTimeout(resolve, 800))
  await shot('c-pro11-portrait-pane')
  await p.run(`document.querySelector('.app__mobilebar button').click()`)
  await p.settled()
  await shot('c-pro11-portrait-drawer')
})
