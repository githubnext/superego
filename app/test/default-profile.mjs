// Screenshots of the default profile (run by `test/look.sh <dir> default-profile`): Settings → Agents & Profiles
// with yours picked; New thread starting on it; a folder used made a project from the sidebar, then its row's
// right-click and Project settings… picking the project's own default profile; New thread there; light and dark. Into
// $SUPEREGO_SHOWCASE_OUT.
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
  await call('thread.start', { cwd: project, title: 'Balance the shop prices', noProfile: true })
  const site = join(home, 'site')
  mkdirSync(site, { recursive: true })
  await call('thread.start', { cwd: site, title: 'Fix the pricing page', noProfile: true })
  // Folders used, not projects yet: the sidebar offers to make each one.
  const folder = (name) => `[...document.querySelectorAll('.psb-folder')].find((f) => f.querySelector('.psb-folder__name')?.textContent === ${JSON.stringify(name)})`
  await until(`Boolean(${folder('hamster-farm')}) && Boolean(${folder('site')})`, 'the folders used')

  // Settings → Agents & Profiles: yours picked.
  await t.click('.app__settings')
  await until(`[...document.querySelectorAll('.settings__nav button')].some((b) => b.textContent.trim() === 'Agents & Profiles')`, 'Settings')
  await t.click('.settings__nav button', 'Agents & Profiles')
  await until(`[...document.querySelectorAll('.settings-section h2')].some((h) => h.textContent === 'Profiles') && !!document.querySelector('.profile-row')`, 'Profiles')
  await t.both('settings-profiles', `[...document.querySelectorAll('.settings-section h2')].find((h) => h.textContent === 'Profiles').closest('.settings-section').scrollIntoView({ block: 'start' })`)
  t.key('Escape', [])
  await until(`!document.querySelector('.settings__nav')`, 'Settings closed')

  // New thread (⌘N): on yours.
  const profile = `document.querySelector('.new-thread [aria-label="Profile"]')`
  t.key('n')
  await until(`Boolean(document.querySelector('.new-thread__disclosure'))`, 'New thread')
  await run(`document.querySelector('.new-thread__advanced:not([data-open]) .new-thread__disclosure')?.click()`)
  await until(`${profile}?.selectedOptions[0]?.textContent === 'Default · lead (yours)'`, 'New thread on your default')
  await t.both('new-thread-yours')
  t.key('Escape', [])
  await until(`!document.querySelector('.new-thread')`, 'New thread closed')

  // Hamster Farm's folder made a project, from the sidebar: a default profile is a project's.
  await t.both('project-folders', `document.activeElement?.blur()`)
  await run(`${folder('hamster-farm')}.click()`)
  await until(`!!document.querySelector('.new-project')`, 'New project on the folder')
  await t.click('.new-project button', 'Create')
  await until(`!document.querySelector('.new-project') && Boolean(document.querySelector('.psb-project .psb-row'))`, 'the project made')
  const farm = `document.querySelector('.psb-project .psb-row')`
  // Its row's right-click: Project settings…, its default profile first; scout picked for it.
  const menu = () => run(`(() => { const h = ${farm}; const r = h.getBoundingClientRect()
    h.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.left + 60, clientY: r.top + r.height / 2 })) })()`)
  await menu()
  await until(`[...document.querySelectorAll('[role=menuitem]')].some((i) => i.textContent === 'Project settings…')`, 'the project menu')
  await t.both('project-menu')
  await t.click('[role=menuitem]', 'Project settings…')
  const pick = `document.querySelector('.superego-dialog [aria-label="Default profile"]')`
  await until(`${pick}?.selectedOptions[0]?.textContent === 'Your default (lead)'`, 'its default profile, unpicked')
  await t.both('project-settings')
  await run(`(() => { const s = ${pick}; s.value = 'scout'; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await until(`${pick}?.selectedOptions[0]?.textContent === 'scout (yours)'`, 'scout picked')
  await t.both('project-settings-picked')
  t.key('Escape', [])
  await until(`!document.querySelector('.superego-dialog')`, 'Project settings closed')

  // New thread (⌘N) from a thread in Hamster Farm: on its own.
  const balance = `[...document.querySelectorAll('.psb-project .psb-other')].find((li) => li.querySelector('.psb-other__title')?.textContent === 'Balance the shop prices')`
  await until(`Boolean(${balance})`, "Hamster Farm's thread")
  await run(`${balance}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Balance the shop prices'`, "Hamster Farm's thread shown")
  t.key('n')
  await until(`Boolean(document.querySelector('.new-thread__disclosure'))`, 'New thread')
  await run(`document.querySelector('.new-thread__advanced:not([data-open]) .new-thread__disclosure')?.click()`)
  await until(`${profile}?.selectedOptions[0]?.textContent === 'Default · scout (yours)'`, 'New thread on the project\'s default')
  await t.both('new-thread-project')
  t.key('Escape', [])
  console.log(`default-profile: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
