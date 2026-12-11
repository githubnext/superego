// Screenshots of Lead's settings (run by `test/look.sh <dir> lead-settings`): Settings → Agents & Profiles with its
// Lanes section (the machine's: Lanes at once, Lanes may run on), and a project's Project settings… with its own (Lanes
// run as, picked from the project's profiles, and Stalled after); light and dark. Into $SUPEREGO_SHOWCASE_OUT.
import { openApp } from './harness.mjs'

const project = process.env.SUPEREGO_SHOWCASE_PROJECT

await openApp({ name: 'lead-settings', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 760)
  const call = (method, params) => run(`window.superego.call('local', ${JSON.stringify(method)}, ${JSON.stringify(params)})`)
  await call('project.create', { path: project, name: 'Hamster Farm' })
  // A thread on Lead there: its daemon half set up, so its project settings are declared.
  await call('thread.start', { cwd: project, title: 'Plan the shop', profile: 'lead' })

  // Settings → Agents & Profiles: the Lanes section.
  await t.click('.app__settings')
  await until(`[...document.querySelectorAll('.settings__nav button')].some((b) => b.textContent.trim() === 'Agents & Profiles')`, 'Settings')
  await t.click('.settings__nav button', 'Agents & Profiles')
  const lanes = `[...document.querySelectorAll('.settings-section h2')].find((h) => h.textContent === 'Lanes')?.closest('.settings-section')`
  await until(`Boolean(${lanes})`, 'the Lanes section')
  await t.both('settings-lanes', `${lanes}.scrollIntoView({ block: 'center' })`)
  t.key('Escape', [])
  await until(`!document.querySelector('.settings__nav')`, 'Settings closed')

  // The project's row's right-click → Project settings…: Lanes run as and Stalled after.
  const farm = `document.querySelector('.psb-project .psb-row')`
  await until(`Boolean(${farm})`, 'the project in the sidebar')
  await run(`(() => { const h = ${farm}; const r = h.getBoundingClientRect()
    h.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.left + 60, clientY: r.top + r.height / 2 })) })()`)
  await until(`[...document.querySelectorAll('[role=menuitem]')].some((i) => i.textContent === 'Project settings…')`, 'the project menu')
  await t.click('[role=menuitem]', 'Project settings…')
  const runAs = `document.querySelector('.superego-dialog [aria-label="Lanes run as"]')`
  await until(`${runAs}?.selectedOptions[0]?.textContent === "The folder's default" && Boolean(document.querySelector('.superego-dialog [data-key="leadStalledAfter"]'))`, 'Lanes run as and Stalled after')
  await t.both('project-settings-lead')
  console.log(`lead-settings: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
