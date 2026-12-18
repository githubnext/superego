// The window before its app has loaded (run by `test/look.sh <dir> skeleton`): index.html's skeleton as its first frames
// have it (the page without the app's script: its own skeleton.js runs, as it does before anything is drawn), then the
// app drawn at the same size with a thread shown, and the two laid over each other; light and dark, with the sidebar
// at its default width, dragged wider, and collapsed. Screenshots into $SUPEREGO_SHOWCASE_OUT as
// skeleton-, app- and over-<case>-<appearance>.png. How far the app's side, sheet, title and composer land from the
// skeleton's is logged, and fails past 2px.
import { BrowserWindow, nativeTheme } from 'electron'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { capture, openApp, threadRow } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

const [WIDTH, HEIGHT] = [1100, 760]
const built = new URL('../out/renderer/index.html', import.meta.url)
// The page as it is before its module script has run: index.html less the app's scripts (Vite's module and preloads).
const bareFile = new URL('../out/renderer/skeleton-look.html', import.meta.url)
writeFileSync(bareFile, readFileSync(built, 'utf8').replace(/^\s*<(script type="module"|link rel="modulepreload")[^>]*>(<\/script>)?\n/gm, ''))

/** Boxes in a page, by name: `[x, y, width, height]`. */
const boxes = (selectors) => `(() => Object.fromEntries(Object.entries(${JSON.stringify(selectors)}).map(([name, selector]) => {
  const el = document.querySelector(selector)
  const r = el?.getBoundingClientRect()
  return [name, r && r.width ? [r.x, r.y, r.width, r.height].map(Math.round) : null]
})))()`

await openApp({ name: 'skeleton', timeout: 300_000 }, async (t) => {
  const { run, until } = t
  await t.resize(WIDTH, HEIGHT)
  await until(`Boolean(document.querySelector('.app__empty'))`, 'the window')
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  const state = (id) => `window.superego.call('local', 'thread.list', {}).then((list) => list.find((s) => s.id === '${id}')?.status.state)`
  const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)} })`)
  await run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(threads[0].prompt)} })`)
  await until(`${state(id)}.then((s) => s === 'done' || s === 'error')`, 'the answer')
  for (const title of ['Name the hamsters', 'Retry the save sync with backoff']) {
    await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: ${JSON.stringify(title)} })`)
  }
  const title = await run(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((t) => t.id === '${id}').title)`)
  await until(`Boolean(${threadRow(title)})`, 'the thread listed')
  await run(`${threadRow(title)}.click()`)
  await until(`Boolean(document.querySelector('.dock__box'))`, 'the thread shown')
  // The app took the skeleton's place in its root as it drew.
  if (await run(`Boolean(document.querySelector('.skeleton'))`)) t.fail('the skeleton is still there under the app')
  t.pin()

  const window = new URL(t.contents().getURL()).searchParams.get('window')
  const out = process.env.SUPEREGO_SHOWCASE_OUT
  const bare = new BrowserWindow({ show: false, useContentSize: true, width: WIDTH, height: HEIGHT, webPreferences: { partition: 'skeleton' } })
  const page = t.on(() => bare.webContents, 'skeleton')
  const write = (name, image) => { if (out) writeFileSync(`${out}/${name}.png`, image.toPNG()) }
  const setting = (key, value) => run(`window.superego.call('app', 'app.settings.set', { key: '${key}', value: ${JSON.stringify(value)} })`)

  /** The skeleton and the app drawn over it, for `name`, with the sidebar `shown` and at `width` (the setting). */
  async function compare(name, { width, shown = 'open' }) {
    await setting('app.sidebar.width', width)
    // The window's own state, which skeleton.js reads from the app's storage (not this page's partition): given as a
    // seed, as a new window's is.
    const seed = JSON.stringify({ sidebar: JSON.stringify(shown) })
    const collapsed = () => run(`Boolean(document.querySelector('.app.is-collapsed'))`)
    if (await collapsed() !== (shown === 'collapsed')) await run(`document.querySelector('.app__sidebar-button').click()`)
    await until(`Boolean(document.querySelector('.app.is-collapsed')) === ${shown === 'collapsed'}`, `the sidebar ${shown}`)
    await until(`getComputedStyle(document.querySelector('.app__sidebar')).width === '${shown === 'collapsed' ? 52 : width}px'`, `the sidebar at ${width}`)
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      bare.setBackgroundColor(t.win().getBackgroundColor())
      await bare.loadURL(`${bareFile.href}?${new URLSearchParams({ window, sidebar: String(width), seed })}`)
      await page.settled()
      const skeleton = await page.run(boxes({ side: '.skeleton__side', sheet: '.skeleton__sheet', crumb: '.skeleton__crumb', composer: '.skeleton__composer' }))
      const drawn = await run(boxes({ side: '.app__sidebar', sheet: '.panes__column--thread', crumb: '.titlebar__crumb', composer: '.dock__box' }))
      const skeletonShot = await capture(bare.webContents)
      await t.lights()
      await t.settled()
      const appShot = await capture(t.contents())
      write(`skeleton-${name}-${theme}`, skeletonShot)
      write(`app-${name}-${theme}`, appShot)
      // The app at half strength over its skeleton: where they part, it shows twice.
      await bare.loadURL(`data:text/html,${encodeURIComponent(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>body{margin:0}img{position:fixed;inset:0;width:100%}img+img{opacity:.5}</style><img src="${skeletonShot.toDataURL()}"><img src="${appShot.toDataURL()}">`)}`)
      await page.settled()
      write(`over-${name}-${theme}`, await capture(bare.webContents))
      // The crumb's words start past its padding.
      if (drawn.crumb) drawn.crumb[0] += 8
      const shift = Object.fromEntries(Object.keys(drawn).map((part) => [part, skeleton[part] && drawn[part] ? skeleton[part].map((v, i) => drawn[part][i] - v) : `${skeleton[part]} → ${drawn[part]}`]))
      console.log(`${name} ${theme}: app − skeleton [x, y, width, height]:`, JSON.stringify(shift))
      // The side runs up behind the title bar, where the app's sidebar starts under it: how wide. The crumb's words are as
      // long as the title: where it starts.
      for (const part of ['side', 'sheet', 'composer', 'crumb']) {
        const moved = shift[part]
        if (typeof moved === 'string') { if (skeleton[part] || drawn[part]) t.fail(`${name}: the ${part} ${moved}`); continue }
        const off = part === 'crumb' ? [moved[0]] : part === 'side' ? [moved[0], moved[2]] : moved
        if (off.some((v) => Math.abs(v) > 2)) t.fail(`${name} ${theme}: the app's ${part} is ${JSON.stringify(moved)} off the skeleton's`)
      }
    }
  }
  await compare('default', { width: 232 })
  await compare('wide', { width: 320 })
  await compare('collapsed', { width: 232, shown: 'collapsed' })
  await run(`document.querySelector('.app__sidebar-button').click()`)
  // A phone's, as a daemon's Web access serves the page: no window, and the system's light or dark.
  bare.setContentSize(402, 874)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await bare.loadURL(bareFile.href)
    await page.settled()
    write(`skeleton-phone-${theme}`, await capture(bare.webContents))
  }
  nativeTheme.themeSource = 'system'
  bare.destroy()
  rmSync(bareFile)
})
