// A project's page, Project pages turned on (experimental, off until then): its row opens it (the row lit, the title bar
// its name), Pin a pane pins Changes to it, the pin opens it beside the project's thread, and back comes to the page
// again. Left as found: unpinned, the pane closed, Project pages off again (a row opening its conversation).
import { experiment, projectPages } from '../harness.mjs'
import { sidebarOpen } from './common.mjs'

export default async function project(t) {
  await t.leaveSettings()
  if (!await t.run(sidebarOpen)) {
    t.key('/')
    await t.until(sidebarOpen, 'the sidebar open')
  }
  // Home, made a project by the threads area.
  const [home] = await t.call('action.run', { id: 'project.list', params: {} })
  if (!home) t.fail('no project to open')
  const page = `document.querySelector('.project-page[data-project="${home.id}"]')`
  const included = process.env.SUPEREGO_EXPERIMENTS === '1'
  const { extensions } = await t.call('extension.inspect', {})
  const schedules = extensions.find((e) => e.name === 'schedules-page')
  if (schedules?.state !== 'set up') t.fail(`Schedules page not enabled: ${JSON.stringify(schedules)}`)
  const row = `document.querySelector('.psb-destination[data-destination="schedules-page"]')`
  await t.until(`Boolean(${row})`, 'Schedules in the sidebar')
  // The full smoke has a second machine. Any connected machine can supply the window-wide row.
  const machines = await t.run(`window.superego.machines().then(list => list.filter(m => m.state === 'connected').map(m => m.id))`)
  const setPage = (value) => Promise.all(machines.map(id => t.call('settings.set', { key: 'extensions.schedules-page', value }, id)))
  try {
    await setPage(false)
    await t.until(`!${row}`, 'Schedules page opted out')
  } finally {
    await setPage(true)
  }
  await t.until(`Boolean(${row})`, 'Schedules page back on')
  for (const name of ['project-pages', 'artifacts', 'cards']) {
    const entry = extensions.find((e) => e.name === name)
    if (included ? entry?.state !== 'off' : entry) t.fail(`${name}: expected ${included ? 'off' : 'absent'}, got ${JSON.stringify(entry)}`)
  }
  if (included) {
    await experiment(t, 'artifacts', true)
    await exercisePage(t, home, page)
    await experiment(t, 'artifacts', false)
  }
  await t.run(`document.querySelector('.app__sidebar .psb-row[data-project="${home.id}"]').click()`)
  await t.until(`!${page} && Boolean(document.querySelector('.app__titlebar .thread__title, .app__main .thread-draft'))`, 'off: its row opening its conversation')
  await t.check(`!document.querySelector('.on-deck, .project-pin--add')`, 'no deck or pins')
}

async function exercisePage(t, home, page) {
  await projectPages(t)
  await t.run(`document.querySelector('.app__sidebar .psb-row[data-project="${home.id}"]').click()`)
  await t.until(`Boolean(${page}) && document.querySelector('.app__sidebar .psb-row[data-project="${home.id}"]')?.classList.contains('is-selected')`, "the project's page, its row lit")
  await t.check(`document.querySelector('.app__titlebar .titlebar__title')?.textContent === ${JSON.stringify(home.name)}`, "the title bar naming the project")
  await t.until(`document.querySelectorAll('.project-section[aria-label="Threads"] .project-row').length > 0`, 'its threads')

  await t.run(`document.querySelector('.project-pin--add').click()`)
  await t.until(`Boolean(document.querySelector('.project-pin-menu [data-kind="diff"]'))`, 'Pin a pane offering Changes')
  await t.run(`document.querySelector('.project-pin-menu [data-kind="diff"]').click()`)
  await t.until(`Boolean(document.querySelector('.project-pin[data-kind="diff"]'))`, 'Changes pinned')
  await t.run(`document.querySelector('.project-pin[data-kind="diff"]').click()`)
  await t.until(`!${page} && [...document.querySelectorAll('.app__main .panes__label-text')].some((l) => l.textContent === 'Changes')`, 'Changes opened beside its thread')

  t.key('[')
  await t.until(`Boolean(${page})`, 'back on the page')

  const [after] = (await t.call('action.run', { id: 'project.list', params: {} })).filter((p) => p.id === home.id)
  for (const pin of after?.pins ?? []) await t.call('action.run', { id: 'project.unpin', params: { id: home.id, pin: pin.id } })
  await t.until(`!document.querySelector('.project-pin[data-pin]')`, 'unpinned')
  t.key(']')
  await t.until(`Boolean(document.querySelector('.app__main .panes__close'))`, 'forward to the thread')
  await t.run(`[...document.querySelectorAll('.app__main .panes__close')].find((b) => b.getAttribute('aria-label') === 'Close Changes')?.click()`)
  await t.until(`![...document.querySelectorAll('.app__main .panes__label-text')].some((l) => l.textContent === 'Changes')`, 'Changes closed')

  await projectPages(t, false)
}
