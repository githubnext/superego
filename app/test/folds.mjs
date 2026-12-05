// Screenshots of the sidebar folded (run by `test/look.sh <dir> folds`): two projects, a thread pinned, a thread's
// offshoots under it; then the offshoots folded under it, a project folded to its row, and Pinned folded, the thread
// shown kept in sight under each fold; in light and dark. Into $SUPEREGO_SHOWCASE_OUT.
import { openApp, threadRow as row } from './harness.mjs'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

await openApp({ name: 'folds', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 600)
  const farm = process.env.SUPEREGO_SHOWCASE_PROJECT
  const site = join(process.env.SUPEREGO_HOME, 'site')
  mkdirSync(site, { recursive: true })
  const make = (path, name, icon) => t.call('action.run', { id: 'project.create', params: { path, name, icon } })
  const projects = { farm: await make(farm, 'Hamster Farm', '🐹'), site: await make(site, 'Site', '🌱') }
  const ids = {}
  for (const [cwd, title, parent] of [
    [site, 'Fix the pricing page'], [site, 'Write the launch post'], [farm, 'Import a beta save'], [farm, 'Balance the shop prices'],
    [farm, 'Price the wheels', 'Balance the shop prices'], [farm, 'Price the food', 'Balance the shop prices'], [farm, 'Tidy the sprite sheet'],
  ]) ids[title] = (await t.call('thread.start', { cwd, title, noProfile: true, ...(parent ? { parent: ids[parent] } : {}) })).id
  await until(`Boolean(${row('Tidy the sprite sheet')}) && Boolean(${row('Price the food')})`, 'the threads listed')
  await run(`${row('Import a beta save')}.setAttribute('data-shot', '')`)
  await t.mouse('[data-shot]', { button: 'right' })
  await until(`Boolean([...document.querySelectorAll('.superego-menu__item')].find((i) => i.textContent === 'Pin'))`, 'the line menu')
  await t.click('.superego-menu__item', 'Pin')
  await until(`document.querySelectorAll('.psb-pinned .psb-pin-row').length === 1 && !document.querySelector('.superego-menu')`, 'pinned')
  await run(`${row('Price the wheels')}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Price the wheels'`, 'the thread shown')
  await t.shot('folds-open', `document.querySelector('.app__sidebar')`)

  // The offshoots of Balance the shop prices folded under it (by its caret), the one shown kept in sight; the Site project
  // folded to its row; then Pinned folded too.
  await run(`${row('Balance the shop prices')}.querySelector('.psb-caret').click()`)
  await until(`!${row('Price the food')} && Boolean(${row('Price the wheels')})`, 'the offshoots folded, the one shown kept')
  await run(`document.querySelector('.psb-row[data-project="${projects.site.id}"] .psb-caret').click()`)
  await until(`!${row('Fix the pricing page')}`, 'the project folded')
  await t.both('folds')
  await t.shot('folds-sidebar', `document.querySelector('.app__sidebar')`)
  await run(`document.querySelector('.psb-pinned__head .psb-caret').click()`)
  await until(`document.querySelectorAll('.psb-pinned .psb-pin-row').length === 0`, 'Pinned folded')
  await t.shot('folds-pinned', `document.querySelector('.app__sidebar')`)
  console.log(`folds: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
