// The demo home's other machines, mbp and workbox, made up on their way to the window (as projects-sidebar.mjs makes up
// its workbox): the window hears of them beside this computer, in their colours, with the projects and threads a clip
// gives them. Nothing runs there: a thread of theirs opened shows an empty conversation, and any other call answers
// nothing; but a thread of this computer's can be shown as one of theirs (`mirror`), live. Imported before the app's main (clip.mjs does), so its handlers are wrapped as they're registered.
import { app, ipcMain } from 'electron'

/** By id: each made-up machine, as the window's machine list has them. Offline until `connect`. */
const MACHINES = {
  mbp: { id: 'mbp', label: 'mbp', state: 'disconnected', features: ['projects'], extensions: [], colour: 2, machine: { id: 'mbp-id', hostname: 'mbp' } },
  workbox: { id: 'workbox', label: 'workbox', state: 'disconnected', features: ['projects'], extensions: [], colour: 4, machine: { id: 'workbox-id', hostname: 'workbox' } },
}
/** What each has: its projects (as `value.watch` of `projects` gives them) and threads (as `threads.watch`). */
const HAS = Object.fromEntries(Object.keys(MACHINES).map((id) => [id, { projects: [], threads: [] }]))

const withFakes = (list) => [...list.filter((m) => !MACHINES[m.id]), ...Object.values(MACHINES)]
/**
 * Threads of this computer's shown as a made-up machine's (`mirror`): by `<machine>/<its id there>`, the thread here;
 * the watches of them, by sub, and the machine they're shown as. Left out of this computer's own lists.
 */
const MIRRORS = new Map()
const mirrored = () => new Set(MIRRORS.values())
const proxied = new Map()
const unmirrored = (list) => Array.isArray(list) ? list.filter((thread) => !mirrored().has(thread.id)) : list
/** The window's page, to tell it of a made-up machine's threads changing (`setThreads`). */
let page
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, run) => handle(channel, channel === 'superego:machines'
  ? async (...args) => withFakes(await run(...args))
  : channel === 'superego:call'
    ? async (event, machine, method, params) => {
      page = event.sender
      if (!MACHINES[machine]) {
        const answer = await run(event, machine, method, params)
        // This computer's lists without the threads shown as another machine's.
        if (machine !== 'local' || !answer.ok || !MIRRORS.size) return answer
        if (method === 'thread.list') return { ...answer, result: unmirrored(answer.result) }
        if (method === 'threads.watch') return { ...answer, result: { ...answer.result, value: unmirrored(answer.result.value) } }
        return answer
      }
      // A mirrored thread: asked of this computer, as the thread it is here; its watches' news relabelled below.
      const here = typeof params?.thread === 'string' ? MIRRORS.get(`${machine}/${params.thread}`) : undefined
      if (here) {
        const answer = await run(event, 'local', method, { ...params, thread: here })
        if (answer.ok && method.endsWith('.watch') && answer.result?.sub) proxied.set(answer.result.sub, machine)
        return answer
      }
      if (method === 'unwatch' && proxied.has(params?.sub)) {
        proxied.delete(params.sub)
        return run(event, 'local', method, params)
      }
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
      return { ok: true, result: method.endsWith('.watch') ? { sub: `${machine}-${method}-${params?.key ?? ''}-${params?.scope ?? ''}${params?.hidden ? '-hidden' : ''}`, value } : null }
    }
    : run)
app.on('web-contents-created', (_event, contents) => {
  const send = contents.send.bind(contents)
  contents.send = (channel, message, ...rest) => {
    if (channel === 'superego:event' && message?.method === '$machines') message = { ...message, params: withFakes(message.params) }
    if (channel === 'superego:event' && message?.machine === 'local' && MIRRORS.size) {
      if (proxied.has(message.params?.sub)) message = { ...message, machine: proxied.get(message.params.sub) }
      else if (message.method === 'threads.changed') message = { ...message, params: { ...message.params, value: unmirrored(message.params.value) } }
    }
    return send(channel, message, ...rest)
  }
})

/**
 * Show this computer's thread `local` as `machine`'s thread `id` (listed there by `setThreads`): opened, it's the
 * real thread, working and answering as it does here; this computer's lists leave it out.
 */
export const mirror = (machine, id, local) => { MIRRORS.set(`${machine}/${id}`, local) }

/** `machine`'s threads now `threads`, the window told as a daemon tells it. */
export function setThreads(machine, threads) {
  HAS[machine].threads = threads
  page?.send('superego:event', { machine, method: 'threads.changed', params: { sub: `${machine}-threads.watch--`, value: threads } })
}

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
