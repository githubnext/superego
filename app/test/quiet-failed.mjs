// Quiet detail on a turn whose commands failed (run by `test/look.sh <dir> quiet-failed`): the failed calls folded with
// the rest of the work, counted on the fold's line, only the answer outside; then the fold opened. Light and dark.
// Screenshots into $SUPEREGO_SHOWCASE_OUT.
import { openApp, threadRow } from './harness.mjs'

await openApp({ name: 'quiet-failed', timeout: 240_000, size: [1000, 640] }, async (t) => {
  const { run, until } = t
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  await run(`window.superego.call('app', 'app.settings.set', { key: 'app.thread.detail', value: 'quiet' })`)
  const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: 'Negative time away' })`)
  await run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: 'Does anything guard a negative time away?' })`)
  await until(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((s) => s.id === '${id}')?.status.state === 'done')`, 'the answer')
  await until(`Boolean(${threadRow('Negative time away')})`, 'the thread listed')
  await run(`${threadRow('Negative time away')}.click()`)
  await until(`Boolean(document.querySelector('.transcript .msg__text'))`, 'the answer shown')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await run(`document.querySelectorAll('.transcript__batch > details').forEach((d) => { d.open = false })`)
    await t.settled()
    await t.shot(`quiet-failed-${theme}`)
  }
  await t.theme('light')
  await run(`document.querySelectorAll('.transcript__batch > details').forEach((d) => { d.open = true })`)
  await t.settled()
  await t.shot('quiet-failed-open')
})
