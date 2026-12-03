// A draft (run by `test/look.sh <dir> draft`): a project's empty lead conversation, its machine, profile, model and
// thinking as chips beside Attach and the openers under its composer (`suggestions.opening`, stubbed on its way to the
// machine: no model is asked); the machine's menu open (workbox, a machine of make-believe, has a folder of the project
// too), then the profile's, then the model's; light and dark. Shots into $SUPEREGO_SHOWCASE_OUT: `draft`,
// `draft-machines`, `draft-profiles`, `draft-models`.
import { app, ipcMain } from 'electron'
import { openApp } from './harness.mjs'

// workbox: offline until Ledger is made (its projects name Ledger's id), then connected, with a folder of it.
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

// How the lead conversation might open, as the suggestions extension's quick side call would say it.
const OPENERS = ['Review the reconciliation branch before it merges', 'Plan the March close', 'Triage the three open tickets']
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
  const ledger = process.env.SUPEREGO_SHOWCASE_PROJECT
  const project = await t.call('action.run', { id: 'project.create', params: { path: ledger, name: 'Ledger', icon: '🧾' } })
  WORKBOX.projects = [{ ...project, paths: ['/home/me/ledger'], settings: {} }]
  workbox.state = 'connected'
  t.contents().send('superego:event', { machine: 'app', method: '$machines', params: await run(`window.superego.machines()`) })
  await until(`document.querySelector('.app__sidebar')?.dataset.sidebar === 'projects-sidebar.list'`, 'the Projects sidebar')
  await until(`Boolean(document.querySelector('.psb [data-project="${project.id}"]'))`, 'its row')
  await run(`document.querySelector('.psb [data-project="${project.id}"]').click()`)
  await until(`document.querySelector('.thread-draft__title')?.textContent === 'Lead Ledger'`, 'the lead conversation')
  await until(`Boolean(document.querySelector('.thread-draft [aria-label="Machine"]')) && Boolean(document.querySelector('.thread-draft [aria-label="Profile"]')) && document.querySelector('.thread-draft [aria-label="Model"]')?.textContent !== 'Loading…'`, 'its chips')
  await until(`document.querySelectorAll('.thread-draft .suggestions__item').length === ${OPENERS.length}`, 'its openers')
  await run(`document.activeElement?.blur()`)
  await t.both('draft')
  for (const [menu, chip, open] of [['machines', 'Machine', '.machine-menu'], ['profiles', 'Profile', '.profile-menu'], ['models', 'Model', '.model-picker__popover']]) {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await t.mouse(`.thread-draft [aria-label="${chip}"]`)
      await until(`Boolean(document.querySelector('${open}'))`, `the ${menu}`)
      await t.shot(`draft-${menu}-${theme}`)
      t.key('Escape', [])
      await until(`!document.querySelector('${open}')`, `the ${menu} shut`)
    }
  }
})
