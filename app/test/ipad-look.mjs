// The iPad's layouts (run by `test/look.sh <dir> ipad-look`): the web build in a browser window made an iPad's (a
// finger, its status bar's and home indicator's safe areas, 2×), paired by Web access to this home, on a thread with
// two editors beside it (its layout Scroll panes), at each iPad size, portrait and landscape, and Split View's ⅔ and
// ½; then the desktop window itself at 1280, 1100 and 743, the widths either side of media.ts's bands. Into
// $SUPEREGO_SHOWCASE_OUT as <size>.png and desktop-<width>.png, plus stacked panes, the sidebar opened on the mini
// and the drawer over the cards in Split View. Dark, as the user's.
import { BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { openApp } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

const SIZES = {
  'mini-portrait': [744, 1133], 'mini-landscape': [1133, 744],
  'ipad-portrait': [768, 1024],
  'air11-portrait': [820, 1180], 'air11-landscape': [1180, 820],
  'pro11-portrait': [834, 1194], 'pro11-landscape': [1194, 834],
  'pro13-portrait': [1024, 1366], 'pro13-landscape': [1366, 1024],
  'split-two-thirds': [790, 834], 'split-half': [507, 834],
}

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
  await metrics(SIZES['pro13-landscape'])
  await cdp.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await cdp.sendCommand('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' })
  await cdp.sendCommand('Page.enable')
  await ipad.loadURL(link)
  await p.until(`window.superego?.web === true && Boolean(document.querySelector('.app'))`, 'the iPad’s page')
  await t.theme('dark', [p])
  // The thread picked from the sidebar, as wide as the whole desktop: the window keeps it across reloads.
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
    const widths = await p.run(`[...document.querySelectorAll('.panes [data-column]')].map(el => el.offsetWidth)`)
    step(`${name}: ${widths.join(', ')}`)
  }

  for (const [size, wh] of Object.entries(SIZES)) {
    await metrics(wh)
    await ipad.loadURL(`${origin}/`)
    await p.until(`window.superego?.web === true && document.querySelectorAll('.transcript .msg').length >= 2 && innerWidth === ${wh[0]}`, `the thread at ${size}`)
    await p.run(`document.querySelector('.thread__scroll')?.scrollTo(0, 1e6)`)
    await shot(size)
  }
  // Split View's narrower half, then the mini at full width.
  await p.run(`document.querySelector('.app__mobilebar button').click()`)
  await p.until(`Boolean(document.querySelector('.app__drawer .psb'))`, 'the drawer')
  await shot('split-half-drawer')
  await metrics(SIZES['mini-portrait'])
  await ipad.loadURL(`${origin}/`)
  await p.until(`Boolean(document.querySelector('.app.is-collapsed .panes:not(.panes--keep):not(.panes--stack)'))`, 'scrolling, tight')
  await p.run(`document.querySelector('.app__sidebar-button').click()`)
  await p.until(`Boolean(document.querySelector('.app__sidebar .psb'))`, 'the sidebar opened, tight')
  await shot('mini-portrait-sidebar')
  await p.run(`document.querySelector('.app__sidebar-button').click()`)
  await layout('stack')
  await p.until(`Boolean(document.querySelector('.app.is-collapsed .panes--stack'))`, 'stacked, tight')
  await shot('mini-portrait-stack')
  await layout('scroll')
  await p.until(`Boolean(document.querySelector('.strip__tab:not([data-pane])[data-movable]'))`, 'scrolling again')
  await metrics(SIZES['mini-landscape'])
  await p.until(`Boolean(document.querySelector('.panes--keep'))`, 'pinned after rotation')
  await metrics(SIZES['mini-portrait'])
  await p.until(`Boolean(document.querySelector('.strip__tab:not([data-pane])[data-movable]'))`, 'scrolling after rotation')
  ipad.destroy()

  // The desktop window: the whole desktop, tight, and cards.
  await t.theme('dark')
  await t.until(`[...document.querySelectorAll('.app__sidebar .superego-list-item')].some((row) => row.textContent.includes(${JSON.stringify(title.slice(0, 12))}))`, 'the thread’s row, desktop')
  await t.run(`[...document.querySelectorAll('.app__sidebar .superego-list-item')].find((row) => row.textContent.includes(${JSON.stringify(title.slice(0, 12))})).click()`)
  await t.until(`document.querySelectorAll('.transcript .msg').length >= 2`, 'the thread, desktop')
  for (const width of [1280, 1100, 743]) {
    await t.resize(width, 760)
    await t.shot(`desktop-${width}`)
    step(`desktop-${width}`)
  }
})
