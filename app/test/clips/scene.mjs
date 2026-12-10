// The demo home set up in an open app (openApp's `t`) from a seed (seed.mjs's `seedFor`): its projects made, its
// threads run through their scripted turns and left where the seed says (done, unread, asking), the stand-in machines'
// threads listed under this computer's first project, and the shown thread open. Gives back what a clip needs to find
// its way: the projects (by folder) and threads (by title) as the app made them, and the one shown.
import { join } from 'node:path'
import { threadRow } from '../harness.mjs'
import { connectMachines, remoteThread } from './machines.mjs'

export async function seedScene(t, seed) {
  const { until } = t
  const dev = join(process.env.SUPEREGO_HOME, 'dev')
  const list = () => t.call('thread.list', {})
  const byTitle = async (title) => (await list()).find((thread) => thread.title === title)

  const projects = {}
  for (const [folder, { name, icon }] of Object.entries(seed.projects)) {
    projects[folder] = await t.call('action.run', { id: 'project.create', params: { path: join(dev, folder), name, icon } })
  }
  // One at a time, each where the seed wants it, so the sidebar's order is the list's.
  const threads = {}
  for (const { project, title, prompt, state } of seed.threads) {
    const { id } = await t.call('thread.start', { cwd: join(dev, project), title })
    await t.call('thread.send', { thread: id, text: prompt })
    await until(async () => (await byTitle(title))?.status.state === state, `${title} ${state}`, 60_000)
    threads[title] = await byTitle(title)
  }
  for (const thread of await list()) if (thread.status.state === 'error') t.fail(`${thread.title} failed: ${thread.status.msg}`)
  for (const { title, state, unread } of seed.threads) if (state !== 'blocked' && !unread) await t.call('thread.seen', { thread: threads[title].id })
  for (const { project, title, conversation } of seed.threads) {
    if (conversation) await t.call('action.run', { id: 'project.update', params: { id: projects[project].id, conversation: threads[title].id } })
  }

  // The stand-in machines' threads, in the first project's folder there, listed under it here.
  const remote = Object.entries(seed.remote).filter(([, list]) => list.length)
  if (remote.length) {
    const first = Object.values(projects)[0]
    const folder = Object.keys(projects)[0]
    await connectMachines(t, Object.fromEntries(remote.map(([machine, list]) => {
      const root = machine === 'mbp' ? `/Users/demo/dev/${folder}` : `/home/demo/${folder}`
      return [machine, {
        projects: [{ ...first, paths: [root], settings: {} }],
        threads: list.map((thread) => remoteThread({ ...thread, root, project: { id: first.id } })),
      }]
    })))
    await until(`${JSON.stringify(remote.flatMap(([, list]) => list.map((thread) => thread.title)))}.every((title) => [...document.querySelectorAll('.psb-other__title')].some((el) => el.textContent === title))`, "the other machines' threads listed")
  }

  // The shown thread open, at its end.
  const shown = seed.threads.findLast((thread) => thread.shown)
  if (shown) {
    const row = threadRow(shown.title)
    await until(`Boolean(${row})`, 'the thread listed')
    await t.run(`${row}.click()`)
    await until(`document.querySelector('.app__titlebar .thread__title')?.textContent === ${JSON.stringify(shown.title)}`, 'the thread shown')
  }
  return { projects, threads, shown: shown && threads[shown.title] }
}
