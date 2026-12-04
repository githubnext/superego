// Screenshots of projects in the window (run by `test/look.sh <dir> projects`): the sidebar before any project, the
// folders used offered to make one of; New project from a folder's Make it a project, its icon named, a name Phosphor
// lacks, an emoji; then the projects' rows with each kind of icon (an image, an emoji, a named icon, none: a folder);
// light and dark. Into $SUPEREGO_SHOWCASE_OUT.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp } from './harness.mjs'

const home = process.env.SUPEREGO_HOME
const ledger = process.env.SUPEREGO_SHOWCASE_PROJECT
const folder = (name) => { const path = join(home, name); mkdirSync(path, { recursive: true }); return path }
// The ledger's image: a coin, as a repository might commit one.
const coin = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#e8b339"/><circle cx="16" cy="16" r="10" fill="none" stroke="#b07d12" stroke-width="2"/><text x="16" y="21" font-family="Helvetica" font-size="13" font-weight="700" text-anchor="middle" fill="#7a5508">L</text></svg>`

await openApp({ name: 'projects', timeout: 180_000 }, async (t) => {
  const { until } = t
  await t.resize(1100, 720)
  const action = (id, params) => t.call('action.run', { id, params })
  const site = folder('site')
  const api = folder('api')
  const notes = folder('notes')
  const tools = folder('tools')
  for (const [cwd, title] of [[tools, 'Sort the scripts'], [notes, 'Tidy the meeting notes'], [api, 'Rate-limit the webhooks'], [site, 'Fix the pricing page'], [ledger, 'Reconcile March']]) {
    await t.call('thread.start', { cwd, title, noProfile: true })
  }
  // Before any project: what one is, and the folders used, each to make one of.
  await until(`document.querySelectorAll('.psb-folder').length === 5`, 'the folders used')
  await t.both('projects-empty', null)

  // A folder's Make it a project opens New project on it.
  const folderRow = (name) => `[...document.querySelectorAll('.psb-folder')].find((li) => li.querySelector('.psb-folder__name')?.textContent === ${JSON.stringify(name)})`
  await t.run(`${folderRow('notes')}.click()`)
  await until(`!!document.querySelector('.new-project')`, 'New project')
  await t.both('new-project')
  await t.type('#new-project-icon', 'notebook')
  await until(`!!document.querySelector('.new-project__tile svg') && !document.querySelector('.new-project__problem')`, 'the icon named')
  await t.both('new-project-icon')
  await t.type('#new-project-icon', 'notebok')
  await until(`document.querySelector('.new-project__problem')?.textContent === 'No icon named notebok'`, 'a name Phosphor lacks')
  await t.both('new-project-unknown')
  await t.type('#new-project-icon', '📓')
  await t.type('.new-project__identity input', 'Meeting notes')
  await t.both('new-project-emoji')
  await t.click('.new-project button', 'Create')
  const rowNamed = (name) => `[...document.querySelectorAll('.psb-row')].find((r) => r.querySelector('.psb-row__title')?.textContent === ${JSON.stringify(name)})`
  await until(`!document.querySelector('.new-project') && !!${rowNamed('Meeting notes')}`, 'the project made')

  // The rest: an image, an emoji, an icon by name, and none (a folder's).
  await action('project.create', { path: ledger, name: 'Ledger', image: { name: 'coin.svg', data: Buffer.from(coin).toString('base64') } })
  await action('project.create', { path: site, name: 'Site', icon: '🌱' })
  await action('project.create', { path: api, name: 'API', icon: 'rocket-launch' })
  await action('project.create', { path: tools, name: 'Tools' })
  await until(`document.querySelectorAll('.psb-project .psb-row').length === 5`, 'the five listed')
  await until(`!!${rowNamed('Ledger')}?.querySelector('img.project-icon') && !!${rowNamed('API')}?.querySelector('svg.project-icon') && !!${rowNamed('Tools')}?.querySelector('svg.project-icon')`, 'the icons drawn')
  // The empty conversation of one shown (Meeting notes, as New project left it) blurred: no focus ring in the shots.
  await t.run(`document.activeElement?.blur()`)
  await t.both('projects-headings', null)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`projects-sidebar-crop-${theme}`, `document.querySelector('.app__sidebar')`)
  }
  console.log(`projects: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
