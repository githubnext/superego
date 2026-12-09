// The demo home's other machines, mbp and workbox, made up on their way to the window (as projects-sidebar.mjs makes up
// its workbox): the window hears of them beside this computer, in their colours, with the projects and threads a clip
// gives them. Nothing runs there: a thread of theirs opened shows an empty conversation, and any other call answers
// nothing. Imported before the app's main (clip.mjs does), so its handlers are wrapped as they're registered.
import { app, ipcMain } from 'electron'

/** By id: each made-up machine, as the window's machine list has them. Offline until `connect`. */
const MACHINES = {
  mbp: { id: 'mbp', label: 'mbp', state: 'disconnected', features: ['projects'], extensions: [], colour: 2, machine: { id: 'mbp-id', hostname: 'mbp' } },
  workbox: { id: 'workbox', label: 'workbox', state: 'disconnected', features: ['projects'], extensions: [], colour: 4, machine: { id: 'workbox-id', hostname: 'workbox' } },
}
/** What each has: its projects (as `value.watch` of `projects` gives them) and threads (as `threads.watch`). */
const HAS = Object.fromEntries(Object.keys(MACHINES).map((id) => [id, { projects: [], threads: [] }]))

const withFakes = (list) => [...list.filter((m) => !MACHINES[m.id]), ...Object.values(MACHINES)]
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, run) => handle(channel, channel === 'superego:machines'
  ? async (...args) => withFakes(await run(...args))
  : channel === 'superego:call'
    ? async (event, machine, method, params) => {
      if (!MACHINES[machine]) return run(event, machine, method, params)
      // A thread there shown: an empty conversation, shaped as this computer's daemon makes one.
      if (method === 'thread.watch') {
        const shape = await run(event, 'local', 'thread.list', {})
        const real = await run(event, 'local', 'thread.watch', { thread: shape.result[0].id })
        void run(event, 'local', 'unwatch', { sub: real.result.sub })
        return { ok: true, result: { sub: `${machine}-thread-${params.thread}`, value: { conversation: real.result.value.conversation, entries: [], docs: {} } } }
      }
      const has = HAS[machine]
      const value = method === 'threads.watch' ? (params?.hidden ? [] : has.threads)
        : method === 'value.watch' && params?.key === 'projects' && params.scope === undefined ? has.projects : null
      return { ok: true, result: method.endsWith('.watch') ? { sub: `${machine}-${method}-${params?.key ?? ''}-${params?.scope ?? ''}`, value } : null }
    }
    : run)
app.on('web-contents-created', (_event, contents) => {
  const send = contents.send.bind(contents)
  contents.send = (channel, message, ...rest) => {
    if (channel === 'superego:event' && message?.method === '$machines') message = { ...message, params: withFakes(message.params) }
    return send(channel, message, ...rest)
  }
})

/**
 * A thread on a made-up machine, as `threads.watch` lists it: in `root` (a folder there), of `project` (this computer's
 * project of the same repository, by id, so it's listed under it), active `ago` ms ago, idle unless `rest` says.
 */
export const remoteThread = ({ id, title, root, project, ago = 60_000, ...rest }) => ({
  id, title, cwd: root, createdAt: Date.now() - 86_400_000, activeAt: Date.now() - ago,
  project: { root, name: root.split('/').at(-1), ...project }, status: { state: 'idle' }, ...rest,
})

/**
 * Bring the made-up machines online in `t`'s window, each with what `has` gives it (`{ mbp: { projects, threads } }`):
 * a project of this computer's is listed there by its id (`{ ...project, paths: [its folder there] }`).
 */
export async function connectMachines(t, has) {
  for (const [id, { projects = [], threads = [] }] of Object.entries(has)) {
    HAS[id] = { projects, threads }
    MACHINES[id].state = 'connected'
  }
  t.contents().send('superego:event', { machine: 'app', method: '$machines', params: await t.run('window.superego.machines()') })
  await t.until(`window.superego.machines().then((list) => ${JSON.stringify(Object.keys(has))}.every((id) => list.find((m) => m.id === id)?.state === 'connected'))`, 'the other machines connected')
}
