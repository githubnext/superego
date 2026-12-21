// A lead's board as its work ends (run by `test/look.sh <dir> lead-close`): the plan whole once its final wave landed
// (`lead-close-done`), folded to its line under Now (`lead-close-folded`), the board the lead opened closed by
// board_clear with a receipt in the thread (`lead-close-receipt`), and the receipt's Board opening it again: the Now
// line alone, the last plan's line under it (`lead-close-empty`); light and dark, into $SUPEREGO_SHOWCASE_OUT. The
// turns are test/showcase/lead-close.mjs's.
import { openApp } from './harness.mjs'
import { CLEAR, REQUEST, TITLE } from './showcase/lead-close.mjs'

const project = process.env.SUPEREGO_SHOWCASE_PROJECT

await openApp({ name: 'lead-close', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1400, 860)
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  const lead = await t.call('thread.start', { cwd: project, title: TITLE, profile: 'lead' })
  const settled = `window.superego.call('local', 'thread.list', {}).then((l) => l.find((x) => x.id === ${JSON.stringify(lead.id)})?.status.state !== 'working')`
  await t.call('thread.send', { thread: lead.id, text: REQUEST })
  await until(settled, 'the lead planned', 60_000)
  await run(`document.querySelector('.psb-row[data-project]').click()`)
  await until(`Boolean(document.querySelector('.lead-board .lead-board__programme'))`, 'the board the lead opened, whole', 30_000)
  await run(`document.activeElement?.blur()`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-close-done-${theme}`)
  }
  await until(`Boolean(document.querySelector('.lead-board__strip.is-open'))`, 'folded to its line', 30_000)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-close-folded-${theme}`)
  }
  await t.call('thread.send', { thread: lead.id, text: CLEAR })
  await until(`!document.querySelector('.lead-board') && Boolean(document.querySelector('.lead-receipt'))`, 'the board closed, its receipt in the thread', 30_000)
  await run(`(() => { const s = document.querySelector('.thread__scroll'); s.scrollTop = s.scrollHeight })()`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-close-receipt-${theme}`)
  }
  await run(`document.querySelector('.lead-receipt a').click()`)
  await until(`Boolean(document.querySelector('.lead-board .lead-board__strip:not(.is-open)'))`, 'the board opened again: Now and the last plan', 30_000)
  await run(`document.activeElement?.blur()`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-close-empty-${theme}`)
  }
  console.log(`lead-close: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
