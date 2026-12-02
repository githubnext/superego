// Screenshots of the default profile (run by `test/look.sh <dir> default-profile`): Settings → This computer →
// Profiles with yours picked; New thread starting on it; a folder's heading's right-click making it a project, then
// picking the project's own; New thread there; light and dark. Into $SUPEREGO_SHOWCASE_OUT.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp } from './harness.mjs'

const home = process.env.SUPEREGO_HOME
const project = process.env.SUPEREGO_SHOWCASE_PROJECT
for (const [name, description] of [['lead', 'Hands work to threads of its own'], ['scout', 'Reads and reports, changes nothing']]) {
  mkdirSync(join(home, 'profiles', name), { recursive: true })
  writeFileSync(join(home, 'profiles', name, 'profile.ts'), `export default { description: ${JSON.stringify(description)} }\n`)
}

await openApp({ name: 'default-profile', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 720)
  const call = (method, params) => run(`window.superego.call('local', ${JSON.stringify(method)}, ${JSON.stringify(params)})`)
  await call('settings.set', { key: 'profile.default', value: 'lead' })
  await call('thread.start', { cwd: project, title: 'Reconcile March', noProfile: true })
  const site = join(home, 'site')
  mkdirSync(site, { recursive: true })
  await call('thread.start', { cwd: site, title: 'Fix the pricing page', noProfile: true })
  await until(`document.querySelectorAll('.threads-project').length >= 2`, 'the projects listed')

  // Settings → This computer → Profiles: yours picked.
  await t.click('.app__settings')
  await until(`[...document.querySelectorAll('.settings__nav button')].some((b) => b.textContent.trim() === 'This computer')`, 'Settings')
  await t.click('.settings__nav button', 'This computer')
  await until(`[...document.querySelectorAll('.settings-section h2')].some((h) => h.textContent === 'Profiles') && !!document.querySelector('.profile-row')`, 'Profiles')
  await t.both('settings-profiles', `[...document.querySelectorAll('.settings-section h2')].find((h) => h.textContent === 'Profiles').closest('.settings-section').scrollIntoView({ block: 'start' })`)
  t.key('Escape', [])
  await until(`!document.querySelector('.settings__nav')`, 'Settings closed').catch(() => t.click('.app__rail [aria-label="Threads"]'))
  await until(`document.querySelectorAll('.threads-project').length >= 2`, 'the sidebar again')

  // New thread in the site: on yours.
  const head = (name) => `[...document.querySelectorAll('.threads-project__head')].find((h) => h.querySelector('.threads-project__name')?.firstChild?.textContent === ${JSON.stringify(name)})`
  await run(`${head('site')}.querySelector('.threads__new').click()`)
  const profile = `document.querySelector('.new-thread [aria-label="Profile"]')`
  await until(`${profile}?.selectedOptions[0]?.textContent === 'Default · lead (yours)'`, 'New thread on your default')
  await t.both('new-thread-yours')
  t.key('Escape', [])
  await until(`!document.querySelector('.new-thread')`, 'New thread closed')

  // The ledger's heading's right-click: scout picked for it.
  const menu = () => run(`(() => { const h = ${head('ledger')}; const r = h.getBoundingClientRect()
    h.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.left + 60, clientY: r.top + r.height / 2 })) })()`)
  // A folder in no project offers to make it one: a default profile is a project's.
  await menu()
  await until(`[...document.querySelectorAll('[role=menuitem]')].some((i) => i.textContent === 'Make it a project…')`, 'the folder menu')
  await t.both('project-menu-folder')
  await t.click('[role=menuitem]', 'Make it a project…')
  await until(`!!document.querySelector('.new-project')`, 'New project on the folder')
  await t.click('.new-project button', 'Create')
  await until(`!document.querySelector('.new-project') && !document.querySelector('[role=menuitem]')`, 'the project made')
  await menu()
  await until(`[...document.querySelectorAll('[role=menuitemradio]')].some((i) => i.textContent.includes('scout'))`, 'the project menu')
  await t.both('project-menu')
  await t.click('[role=menuitemradio]', 'scout (yours)')
  await until(`[...document.querySelectorAll('[role=menuitemradio][aria-checked=true]')].some((i) => i.textContent.includes('scout'))`, 'scout picked')
  await t.both('project-menu-picked')
  t.key('Escape', [])
  await until(`!document.querySelector('[role=menuitemradio]')`, 'the menu closed')

  // New thread in the ledger: on its own.
  await run(`${head('ledger')}.querySelector('.threads__new').click()`)
  await until(`${profile}?.selectedOptions[0]?.textContent === 'Default · scout (yours)'`, 'New thread on the project\'s default')
  await t.both('new-thread-project')
  t.key('Escape', [])
  console.log(`default-profile: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
