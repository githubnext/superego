// The @ menu's threads (run by `test/look.sh <dir> mentions`): Superego (a project) with its conversation, titled after
// its plan, and two lanes here; Hamster Farm with a few threads; a thread outside any project; and workbox, a machine of
// make-believe (as projects-sidebar.mjs makes it up), with a lane this computer's conversation started there, a thread
// of Superego's waiting on the user and a project of its own with its conversation. Shots, light and dark, into
// $SUPEREGO_SHOWCASE_OUT: `mention-all` (`@` in a Hamster Farm thread: what needs you and works first, a row for the rest),
// `mention-project` (`@sup`: Superego's conversation first, then its threads), `mention-machine` (`@workb`: workbox's
// threads), `mention-plan` (`@lin`: the conversation by its plan's title), `mention-threads` (`@thread:`: every thread,
// the menu scrolled), `mention-lanes` (`@` in Superego's conversation: its lanes first).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, ipcMain } from 'electron'
import { openApp } from './harness.mjs'

const now = Date.now()
const workbox = {
  id: 'workbox', label: 'workbox', state: 'disconnected', features: ['projects'], extensions: [], colour: 4,
  machine: { id: 'workbox-id', hostname: 'mikker-workbox' },
}
const WORKBOX = { projects: [], threads: [] }
const withWorkbox = (list) => [...list.filter((machine) => machine.id !== 'workbox'), workbox]
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, run) => handle(channel, channel === 'superego:machines'
  ? async (...args) => withWorkbox(await run(...args))
  : channel === 'superego:call'
    ? async (event, machine, method, params) => {
      if (machine !== 'workbox') return run(event, machine, method, params)
      const value = method === 'threads.watch' ? (params?.hidden ? [] : WORKBOX.threads)
        : method === 'value.watch' && params?.key === 'projects' && params.scope === undefined ? WORKBOX.projects : null
      return { ok: true, result: method.endsWith('.watch') ? { sub: `workbox-${method}-${params?.key ?? ''}-${params?.scope ?? ''}`, value } : null }
    }
    : run)
app.on('web-contents-created', (_event, contents) => {
  const send = contents.send.bind(contents)
  contents.send = (channel, message, ...rest) => {
    if (channel === 'superego:event' && message?.method === '$machines') message = { ...message, params: withWorkbox(message.params) }
    return send(channel, message, ...rest)
  }
})
const wbThread = (id, title, root, ago, { project, ...rest } = {}) => ({
  id, title, cwd: root, createdAt: now - 86_400_000, activeAt: now - ago, project: { root, name: root.split('/').at(-1), ...project }, status: { state: 'idle' }, ...rest,
})

await openApp({ name: 'mentions', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  const [width, height] = (process.env.LOOK_SIZE ?? '1100x760').split('x').map(Number)
  await t.resize(width, height)
  const home = process.env.SUPEREGO_HOME
  const farm = process.env.SUPEREGO_SHOWCASE_PROJECT
  const folder = (name) => { const dir = join(home, 'dev', name); mkdirSync(dir, { recursive: true }); return dir }
  const start = (params) => t.call('thread.start', params)
  const type = (text) => run(`(() => {
    const ta = document.querySelector('.composer textarea')
    ta.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, ${JSON.stringify(text)})
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  const labels = `[...document.querySelectorAll('.completions__item .completions__label')].map((l) => l.textContent)`
  const both = async (name) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await t.shot(`${name}-${theme}`)
    }
  }

  const superego = await t.call('action.run', { id: 'project.create', params: { path: folder('superego'), name: 'Superego', icon: '🪐' } })
  await t.call('action.run', { id: 'project.create', params: { path: farm, name: 'Hamster Farm', icon: '🐹' } })
  const lead = await start({ cwd: folder('superego'), title: 'Linux & Windows support', profile: 'lead', conversation: true })
  for (const title of ['Port the shell to Windows', 'Wayland clipboard']) await start({ cwd: folder('superego'), parent: lead.id, title, noProfile: true })
  for (const title of ['Beta players lose seeds', 'Pick an export', 'Seed prices drift']) await start({ cwd: farm, title, noProfile: true })
  await start({ cwd: folder('../scratch'), title: 'What is listening on 5173?', noProfile: true })
  const here = await start({ cwd: farm, title: 'Mention a thread', noProfile: true })

  // workbox: a lane of Superego's conversation working there, a thread of Superego's asking, Notebook's conversation.
  const daemon = await run(`window.superego.machines().then((l) => l.find((m) => m.id === 'local').machine.id)`)
  const sup = { root: '/home/me/superego', project: { id: superego.id, name: 'Superego', icon: '🪐' } }
  WORKBOX.projects = [{ id: 'notebook', name: 'Notebook', icon: '📔', settings: {}, createdAt: 1, updatedAt: 1, paths: ['/home/me/notebook'], conversations: { 'workbox-id': 'nb-lead' } }]
  WORKBOX.threads = [
    wbThread('wb-far', 'Installer for Windows on ARM', sup.root, 30_000, { parentAt: { machine: daemon, thread: lead.id }, quiet: true, status: { state: 'working' }, project: sup.project }),
    wbThread('wb-ask', 'Profile the sync daemon', sup.root, 40 * 60_000, { status: { state: 'blocked' }, project: sup.project }),
    wbThread('nb-lead', 'Weekly digest', '/home/me/notebook', 5 * 3_600_000, { project: { id: 'notebook', name: 'Notebook', icon: '📔' } }),
  ]
  workbox.state = 'connected'
  t.contents().send('superego:event', { machine: 'app', method: '$machines', params: await run(`window.superego.machines()`) })
  await until(`Boolean(document.querySelector('.psb [data-project="notebook"]'))`, "workbox's projects")

  // In a Hamster Farm thread.
  await run(`window.superego.call('app', 'app.settings.set', { key: 'app.pins', value: [] })`)
  await until(`(() => { const li = [...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.textContent.includes('Mention a thread')); li?.click(); return document.querySelector('.thread__title')?.textContent === 'Mention a thread' })()`, 'the thread shown')
  await type('@')
  await until(`${labels}[5]?.endsWith('more threads')`, 'threads, and a row for the rest')
  await both('mention-all')
  await type('@sup')
  await until(`${labels}[0] === 'Superego'`, "Superego's conversation first")
  await both('mention-project')
  await type('@workb')
  await until(`${labels}.length === 3`, "workbox's threads")
  await both('mention-machine')
  await type('@lin')
  await until(`${labels}[0] === 'Superego'`, 'the conversation by its title')
  await both('mention-plan')
  await type('@thread:')
  await until(`${labels}.length > 8`, 'every thread')
  await run(`document.querySelector('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))`)
  await both('mention-threads')
  await type('')

  // In Superego's conversation: its lanes first.
  await run(`document.querySelector('.psb [data-project="${superego.id}"]').click()`)
  await until(`document.querySelector('.app__titlebar .thread__title')?.textContent === 'Superego'`, "Superego's conversation shown")
  await type('@')
  await until(`${labels}[0] === 'Installer for Windows on ARM'`, 'its lanes first')
  await both('mention-lanes')
})
