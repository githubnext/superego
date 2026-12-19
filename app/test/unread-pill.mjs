// A phone's pill for what's unread elsewhere (run by `test/look.sh <dir> unread-pill`): a thread shown at a phone's
// width with three others answered and not seen, the pill over its composer counting them, with the thread's
// suggestions under it and without; then tapped, the next unread shown (a headless window marks nothing seen, so the counts stay). Light and dark, into $SUPEREGO_SHOWCASE_OUT as
// unread-pill-suggestions-, unread-pill- and unread-pill-tapped-<light|dark>.png.
import { openApp } from './harness.mjs'

// The echo model: what's sent comes back, and a "What next? [...]" comes back as suggestions.
process.env.SUPEREGO_MODEL = 'faux'

await openApp({ name: 'unread-pill', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  const state = (id) => `window.superego.call('local', 'thread.list', {}).then((list) => list.find((s) => s.id === '${id}')?.status.state)`
  const start = async (title, text) => {
    const id = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: ${JSON.stringify(title)} }).then((t) => t.id)`)
    await run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(text)} })`)
    await until(`${state(id)}.then((s) => s === 'done')`, `${title} answered`)
    return id
  }
  const open = (title) => until(`(() => { const li = [...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.textContent.includes(${JSON.stringify(title)})); li?.click(); return Boolean(li) && document.querySelector('.thread__title')?.textContent === ${JSON.stringify(title)} })()`, `${title} shown`)

  for (const title of ['Name the hamsters', 'Retry the save sync with backoff', 'Count the wheel’s laps']) await start(title, `Go: ${title}.`)
  await start('Beta players lose seeds', 'What next? ["Run the tests", "Fix the beta saves", "Write a test for a save left overnight"]')
  await start('Plain answer', 'Read the save loader and say what it does with leftAt.')

  const emulation = t.contents().debugger
  if (!emulation.isAttached()) emulation.attach()
  const phone = async (name) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
      await t.shot(`${name}-${theme}`)
    }
  }
  const pill = `document.querySelector('.dock .unread-next__pill')`

  await open('Beta players lose seeds')
  await until(`document.querySelectorAll('.suggestions__item').length === 3`, 'its suggestions')
  await emulation.sendCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 2, mobile: true })
  await until(`innerWidth === 390 && Boolean(document.querySelector('.app.is-narrow'))`, 'a phone’s width')
  // The other four answered and not seen (the one opened first in the sidebar, Plain answer, among them).
  await until(`${pill}?.textContent === '4 unread'`, 'the pill, counting four')
  await phone('unread-pill-suggestions')
  await emulation.sendCommand('Emulation.clearDeviceMetricsOverride')

  await open('Plain answer')
  await emulation.sendCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 2, mobile: true })
  await until(`innerWidth === 390 && /^\\d unread$/.test(${pill}?.textContent ?? '') && !document.querySelector('.suggestions__item')`, 'the pill alone')
  await phone('unread-pill')

  // Tapped: the next unread, as ⌘. goes.
  const before = await run(`document.querySelector('.app__mobiletitle-text')?.textContent`)
  await run(`${pill}.click()`)
  await until(`(() => { const now = document.querySelector('.app__mobiletitle-text')?.textContent; return Boolean(now) && now !== ${JSON.stringify(before)} })()`, 'the next unread shown')
  await phone('unread-pill-tapped')
})
