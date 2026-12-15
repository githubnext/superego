// A project's page, Project pages turned on (experimental, off until then): its row opens it (the row lit, the title bar
// its name), Pin a pane pins Changes to it, the pin opens it beside the project's thread, and back comes to the page
// again. Left as found: unpinned, the pane closed, Project pages off again (a row opening its conversation).
import { projectPages } from '../harness.mjs'
import { openRow, sidebarOpen } from './common.mjs'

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
  const artifacts = extensions.find((e) => e.name === 'artifacts')
  if (artifacts?.state !== 'set up') t.fail(`Artifacts not enabled: ${JSON.stringify(artifacts)}`)
  await exerciseArtifacts(t)
  for (const name of ['project-pages', 'cards']) {
    const entry = extensions.find((e) => e.name === name)
    if (included ? entry?.state !== 'off' : entry) t.fail(`${name}: expected ${included ? 'off' : 'absent'}, got ${JSON.stringify(entry)}`)
  }
  if (included) await exercisePage(t, home, page)
  await t.run(`document.querySelector('.app__sidebar .psb-row[data-project="${home.id}"]').click()`)
  await t.until(`!${page} && Boolean(document.querySelector('.app__titlebar .thread__title, .app__main .thread-draft'))`, 'off: its row opening its conversation')
  await t.check(`!document.querySelector('.on-deck, .project-pin--add')`, 'no deck or pins')
}

// Publish and reopen before enabling any experimental pages, even in a source build.
async function exerciseArtifacts(t) {
  const { id: thread } = await t.call('thread.start', { title: 'Release review', model: 'replay/replay' })
  await t.call('file.write', { thread, path: 'checklist.md', content: '# Release checklist\n\n- Check the changelog\n- Verify the build\n' })
  await t.call('thread.send', { thread, text: 'Publish the release checklist' })
  await openRow(t, 'Release review')
  const chip = `[...document.querySelectorAll('.header__chip--menu')].find(el => el.textContent === 'Artifacts 1')`
  await t.until(`Boolean(${chip})`, 'published artifact in the header')
  const history = await t.call('thread.history', { thread, before: Number.MAX_SAFE_INTEGER })
  if (!history.entries.some(e => e.kind === 'pi.system' && e.model?.[0]?.sections?.artifacts?.includes('publish_artifact'))) t.fail('missing Artifacts prompt')
  try {
    await t.call('settings.set', { key: 'extensions.artifacts', value: false })
    await t.until(`!${chip}`, 'Artifacts opted out')
  } finally {
    await t.call('settings.set', { key: 'extensions.artifacts', value: true })
  }
  await t.until(`Boolean(${chip})`, 'published artifact back in the header')
  await t.run(`${chip}.click()`)
  await t.until(`Boolean(document.querySelector('[role="menuitem"] [title="checklist.md"]'))`, 'checklist in Artifacts')
  await t.shot('artifacts-menu')
  await t.click('[role="menuitem"] [title="checklist.md"]')
  await t.until(`document.querySelector('.file-editor')?.textContent.includes('Check the changelog')`, 'published file beside the thread')
  await t.shot('artifacts-open')
  await t.call('thread.archive', { thread })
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
