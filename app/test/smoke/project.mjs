// A project's window-wide extras: Schedules' sidebar row, on and opted out; Artifacts published and reopened; and a
// project's row opening its conversation.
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
  await t.run(`document.querySelector('.app__sidebar .psb-row[data-project="${home.id}"]').click()`)
  await t.until(`!${page} && Boolean(document.querySelector('.app__titlebar .thread__title, .app__main .thread-draft'))`, 'its row opening its conversation')
  await t.check(`!document.querySelector('.project-pin--add')`, 'no pins')
}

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
