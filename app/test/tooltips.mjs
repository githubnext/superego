// Screenshots of tooltips and the window's chrome (run by `test/look.sh <dir> tooltips`): a thread with an answer, the
// whole window in light and dark (the side quieter than the sheet), then the title bar's Archive pointed at (its label
// and its shortcut's keycaps), the pointer moved on to Pin (shown at once, the group warm), the project pointed at (a
// detail, its path under it) and, the sidebar collapsed, ⚙ at its foot (Settings, its keycaps). Checks each tooltip's words and that the next in a row needs no
// wait. Into $SUPEREGO_SHOWCASE_OUT.
import { Failure, openApp } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

await openApp({ name: 'tooltips', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 640)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  // A project of its folder: the sidebar lists its threads.
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Ledger', icon: '🧾' } })
  const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: 'Import the bank export' })`)
  await run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(threads[0].prompt)} })`)
  await until(`window.superego.call('local', 'thread.list', {}).then((list) => ['done', 'error'].includes(list.find((s) => s.id === '${id}')?.status.state))`, 'answer')
  await run(`window.superego.call('local', 'thread.seen', { thread: '${id}' })`)
  await until(`([...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.textContent.includes('Import the bank'))?.click(), !!document.querySelector('.titlebar__title .thread__archive'))`, 'thread shown')
  await t.settled()
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`window-${theme}`)
    // The side's selected row is raised, a sheet of its own (solid), not a grey wash; its words a notch under the sheet's.
    const side = await run(`(() => {
      const row = getComputedStyle(document.querySelector('.app__sidebar .superego-list-item.is-selected'))
      const title = getComputedStyle(document.querySelector('.titlebar__title'))
      return { row: row.backgroundColor, text: getComputedStyle(document.querySelector('.app__sidebar')).color, sheet: title.color }
    })()`)
    if (!/^(rgb|oklch)\([^/]+\)$/.test(side.row)) throw new Failure(`${theme}: the sidebar's selected row is ${side.row}, not solid`)
    if (side.text === side.sheet) throw new Failure(`${theme}: the sidebar's words (${side.text}) are the sheet's`)
  }
  const tip = `document.querySelector('.superego-tooltip:not([data-ending-style])')`
  const said = (words) => `${tip}?.textContent === ${JSON.stringify(words)}`
  // The title bar and the room under it, where its tooltips show.
  // Shown in full: faded in (a first one), not still starting.
  const shown = (what) => until(`${tip} && !${tip}.hasAttribute('data-starting-style') && getComputedStyle(${tip}).opacity === '1'`, `${what} shown in full`)
  const bar = `({ getBoundingClientRect: () => new DOMRect(0, 0, innerWidth, 110) })`
  // Moved away, so the next tooltip waits as a first one does.
  const away = async () => {
    t.contents().sendInputEvent({ type: 'mouseMove', x: 600, y: 400 })
    await until(`!document.querySelector('.superego-tooltip')`, 'no tooltip')
    await new Promise((resolve) => setTimeout(resolve, 700))
  }
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await away()
    await t.hover('.titlebar__title .thread__archive')
    await until(`${tip}?.querySelector('.superego-keycap') && ${said(process.platform === 'darwin' ? 'Archive⌘⇧E' : 'ArchiveCtrlShiftE')}`, 'Archive, its keycaps')
    await shown('Archive')
    await t.shot(`tooltip-archive-${theme}`, bar)
    // On along the row: Pin's shows without its wait (Archive's took more than half a second).
    const before = Date.now()
    await t.hover('.titlebar__title .thread__pin')
    await until(said('Pin'), 'Pin, at once')
    if (Date.now() - before > 400) throw new Failure(`Pin's tooltip took ${Date.now() - before}ms from Archive's: the group isn't warm`)
    await shown('Pin')
    await t.shot(`tooltip-pin-${theme}`, bar)
    await away()
    // A detail: the project's name and where it is, as soon as it's pointed at.
    await t.hover('.titlebar__project')
    await until(`${tip}?.classList.contains('superego-tooltip--detail') && ${tip}.textContent.includes(${JSON.stringify(project)})`, 'the project, its path')
    await shown('the project')
    await t.shot(`tooltip-project-${theme}`, bar)
    await away()
    t.key('/')
    await until(`Boolean(document.querySelector('.psb-col__settings'))`, 'collapsed')
    await t.hover('.psb-col__settings')
    await until(`${tip}?.textContent.startsWith('Settings') && Boolean(${tip}.querySelector('.superego-keycap'))`, 'Settings, its keycaps')
    await shown('Settings')
    await t.shot(`tooltip-settings-${theme}`)
    t.key('/')
    await until(`Boolean(document.querySelector('.app__sidebar .psb'))`, 'open again')
  }
})
