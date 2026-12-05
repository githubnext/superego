// Screenshots of pinned threads (run by `test/look.sh <dir> pins`): threads in two projects, two of them pinned above
// the projects (one from a line's right-click, one from the title bar's pin), a pin after each where it's listed too,
// in light and dark; the line's menu; a project pinned from its row's right-click, first among the projects. Into
// $SUPEREGO_SHOWCASE_OUT.
import { openApp, threadRow as row } from './harness.mjs'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

await openApp({ name: 'pins', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 600)
  const farm = process.env.SUPEREGO_SHOWCASE_PROJECT
  const site = join(process.env.SUPEREGO_HOME, 'site')
  mkdirSync(site, { recursive: true })
  const make = (path, name, icon) => t.call('action.run', { id: 'project.create', params: { path, name, icon } })
  const projects = { farm: await make(farm, 'Hamster Farm', '🐹'), site: await make(site, 'Site', '🌱') }
  for (const [cwd, title] of [[farm, 'Import a beta save'], [site, 'Fix the pricing page'], [farm, 'Balance the shop prices'], [site, 'Write the launch post'], [farm, 'Tidy the sprite sheet']]) {
    await t.call('thread.start', { cwd, title, noProfile: true })
  }
  await until(`Boolean(${row('Tidy the sprite sheet')}) && Boolean(${row('Write the launch post')})`, 'the threads listed under their projects')
  // Pinned from a line's menu (a real right-click, as Chromium sends it), and from the title bar.
  await run(`${row('Balance the shop prices')}.setAttribute('data-shot', '')`)
  await t.mouse('[data-shot]', { button: 'right' })
  await until(`Boolean([...document.querySelectorAll('.superego-menu__item')].find((i) => i.textContent === 'Pin'))`, 'the line menu')
  await t.shot('pins-menu')
  await t.click('.superego-menu__item', 'Pin')
  await until(`document.querySelectorAll('.psb-pinned .psb-pin-row').length === 1 && !document.querySelector('.superego-menu')`, 'pinned, the menu closed')
  await run(`document.querySelector('[data-shot]')?.removeAttribute('data-shot')`)
  await run(`${row('Write the launch post')}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Write the launch post'`, 'the thread shown')
  await t.click('.app__titlebar .thread__pin')
  await until(`document.querySelectorAll('.psb-pinned .psb-pin-row').length === 2`, 'two pinned')
  // Each where it's listed too, a pin after its title.
  await until(`document.querySelectorAll('.psb-project .psb-other .psb-pin').length === 2`, 'a pin after each under its project')
  await t.both('pins')
  await t.shot('pins-sidebar', `document.querySelector('.app__sidebar')`)

  // A project pinned from its row's right-click: first among the projects, a pin after its name.
  const projectRow = (id) => `.psb-row[data-project="${id}"]`
  await t.mouse(projectRow(projects.farm.id), { button: 'right' })
  await until(`Boolean([...document.querySelectorAll('.superego-menu__item')].find((i) => i.textContent === 'Pin project'))`, "the project's menu")
  await t.shot('pins-project-menu')
  await t.click('.superego-menu__item', 'Pin project')
  await until(`Boolean(document.querySelector('${projectRow(projects.farm.id)} .psb-pin')) && document.querySelector('.psb-list .psb-row')?.dataset.project === ${JSON.stringify(projects.farm.id)}`, 'Hamster Farm pinned, first')
  await t.both('pins-project')
  console.log(`pins: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
