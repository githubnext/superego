// Screenshots of projects in the window (run by `test/look.sh <dir> projects`): the Threads headings with each kind of
// icon (an image, an emoji, a named icon, a plain folder's), New project from a folder's Make it a project, its icon
// typed and its image picked; light and dark. Into $SUPEREGO_SHOWCASE_OUT.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp } from './harness.mjs'

const home = process.env.SUPEREGO_HOME
const ledger = process.env.SUPEREGO_SHOWCASE_PROJECT
const folder = (name) => { const path = join(home, name); mkdirSync(path, { recursive: true }); return path }
// The ledger's image: a coin, as a repository might commit one.
const coin = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#e8b339"/><circle cx="16" cy="16" r="10" fill="none" stroke="#b07d12" stroke-width="2"/><text x="16" y="21" font-family="Helvetica" font-size="13" font-weight="700" text-anchor="middle" fill="#7a5508">L</text></svg>`

await openApp({ name: 'projects', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 720)
  const action = (id, params) => t.call('action.run', { id, params })
  const site = folder('site')
  const api = folder('api')
  const notes = folder('notes')
  await action('project.create', { path: ledger, name: 'Ledger', image: { name: 'coin.svg', data: Buffer.from(coin).toString('base64') } })
  await action('project.create', { path: site, name: 'Site', icon: '🌱' })
  await action('project.create', { path: api, name: 'API', icon: 'rocket-launch' })
  for (const [cwd, title] of [[notes, 'Tidy the meeting notes'], [api, 'Rate-limit the webhooks'], [site, 'Fix the pricing page'], [ledger, 'Reconcile March']]) {
    await t.call('thread.start', { cwd, title, noProfile: true })
  }
  await until(`document.querySelectorAll('.threads-project').length === 4`, 'the four listed')
  await until(`!!document.querySelector('.threads-project__icon img') && [...document.querySelectorAll('.threads-project__icon svg')].length >= 2`, 'the icons drawn')

  // The headings, each with its icon; the plain folder's a folder.
  await t.both('projects-headings', null)

  // A plain folder's heading: Make it a project… opens New project on it.
  const head = (name) => `[...document.querySelectorAll('.threads-project__head')].find((h) => h.querySelector('.threads-project__name')?.firstChild?.textContent === ${JSON.stringify(name)})`
  await run(`(() => { const h = ${head('notes')}; const r = h.getBoundingClientRect()
    h.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.left + 60, clientY: r.top + r.height / 2 })) })()`)
  await until(`[...document.querySelectorAll('[role=menuitem]')].some((i) => i.textContent === 'Make it a project…')`, 'the folder menu')
  await t.click('[role=menuitem]', 'Make it a project…')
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
  await until(`!document.querySelector('.new-project') && !!${head('Meeting notes')}`, 'the project made')
  await t.both('projects-headings-after', null)
  // Headings alone, cropped.
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`projects-sidebar-crop-${theme}`, `document.querySelector('.app__sidebar')`)
  }
  console.log(`projects: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
