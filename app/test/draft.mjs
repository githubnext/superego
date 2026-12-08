// A draft (run by `test/look.sh <dir> draft`): a project's empty conversation, "Message Hamster Farm…" in its box, its
// machine, model and thinking as chips beside Attach (no profile: the project's conversation runs on its own) and the
// openers under its composer (`suggestions.opening`, stubbed on its way to the machine: no model is asked); the
// machine's menu open (workbox, a machine of make-believe, has a folder of the project too), then the model's; light
// and dark; then the sidebar collapsed, the project's group open and lit beside the draft's sheet. The folder under its
// heading shown as ~/hamster-farm, not the scene's temporary one. Shots into $SUPEREGO_SHOWCASE_OUT: `draft`,
// `draft-machines`, `draft-models`, `draft-collapsed`.
import { app, ipcMain } from 'electron'
import { openApp } from './harness.mjs'

// workbox: offline until Hamster Farm is made (its projects name Hamster Farm's id), then connected, with a folder of it.
const workbox = {
  id: 'workbox', label: 'workbox', state: 'disconnected', features: ['projects'], extensions: [], colour: 4,
  machine: { id: 'workbox-id', hostname: 'mikker-workbox' },
}
const WORKBOX = { projects: [] }
const withWorkbox = (list) => [...list.filter((machine) => machine.id !== 'workbox'), workbox]
app.on('web-contents-created', (_event, contents) => {
  const send = contents.send.bind(contents)
  contents.send = (channel, message, ...rest) => {
    if (channel === 'superego:event' && message?.method === '$machines') message = { ...message, params: withWorkbox(message.params) }
    return send(channel, message, ...rest)
  }
})

// How the project's conversation might open, as the suggestions extension's quick side call would say it.
const OPENERS = ['Review the breeding branch before it merges', 'Plan the itch.io launch', 'Triage the three open bug reports']
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, run) => handle(channel, channel === 'superego:machines'
  ? async (...args) => withWorkbox(await run(...args))
  : channel === 'superego:call'
    ? async (event, machine, method, params) => {
      if (machine === 'workbox') {
        const value = method === 'threads.watch' ? [] : method === 'value.watch' && params?.key === 'projects' && params.scope === undefined ? WORKBOX.projects : null
        return { ok: true, result: method.endsWith('.watch') ? { sub: `workbox-${method}-${params?.key ?? ''}-${params?.scope ?? ''}`, value } : null }
      }
      return method === 'suggestions.opening' ? { ok: true, result: { prompts: OPENERS } } : run(event, machine, method, params)
    }
    : run)

await openApp({ name: 'draft', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1280, 800)
  // The window's buttons drawn in (`draft` is on the site: ../site/shots.sh).
  await t.lights()
  const farm = process.env.SUPEREGO_SHOWCASE_PROJECT
  const project = await t.call('action.run', { id: 'project.create', params: { path: farm, name: 'Hamster Farm', icon: '🐹' } })
  WORKBOX.projects = [{ ...project, paths: ['/home/me/hamster-farm'], settings: {} }]
  workbox.state = 'connected'
  t.contents().send('superego:event', { machine: 'app', method: '$machines', params: await run(`window.superego.machines()`) })
  await until(`Boolean(document.querySelector('.psb [data-project="${project.id}"]'))`, 'its row')
  await run(`document.querySelector('.psb [data-project="${project.id}"]').click()`)
  await until(`document.querySelector('.thread-draft__title')?.textContent === 'Hamster Farm'`, 'its conversation')
  await until(`Boolean(document.querySelector('.thread-draft [aria-label="Machine"]')) && document.querySelector('.thread-draft [aria-label="Model"]')?.textContent !== 'Loading…'`, 'its chips')
  await until(`document.querySelectorAll('.thread-draft .suggestions__item').length === ${OPENERS.length}`, 'its openers')
  const said = await run(`({ placeholder: document.querySelector('.thread-draft textarea').placeholder, profile: Boolean(document.querySelector('.thread-draft [aria-label="Profile"]')) })`)
  if (said.placeholder !== 'Message Hamster Farm…' || said.profile) throw new Error(`draft: the project's conversation should say "Message Hamster Farm…" with no profile chip, not ${JSON.stringify(said)}`)
  // Its folder as a user's would read, in place of the scene's temporary one (the same text again: React leaves it be).
  await run(`document.querySelector('.thread-draft__where').textContent = '~/hamster-farm'`)
  await run(`document.activeElement?.blur()`)
  await t.both('draft')
  for (const [menu, chip, open] of [['machines', 'Machine', '.machine-menu'], ['models', 'Model', '.model-picker__popover']]) {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await t.mouse(`.thread-draft [aria-label="${chip}"]`)
      await until(`Boolean(document.querySelector('${open}'))`, `the ${menu}`)
      await t.shot(`draft-${menu}-${theme}`)
      t.key('Escape', [])
      await until(`!document.querySelector('${open}')`, `the ${menu} shut`)
    }
  }
  // The sidebar collapsed to its column, the draft open: the project's group raised and lit, the draft a sheet beside
  // the column on the window's ground, as a thread is.
  t.key('/')
  await until(`Boolean(document.querySelector('.app__sidebar .psb-col'))`, 'the sidebar collapsed')
  await t.both('draft-collapsed')
  const lit = await run(`(() => { const group = document.querySelector('.psb-col [data-project="${project.id}"]'); return { open: group?.classList.contains('is-open'), idle: group?.classList.contains('is-idle'), current: group?.querySelector('.psb-col__project')?.getAttribute('aria-current') } })()`)
  if (!lit.open || lit.idle || lit.current !== 'true') throw new Error(`draft: its project's group should be open and lit, not ${JSON.stringify(lit)}`)
})
