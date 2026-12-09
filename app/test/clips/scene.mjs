// The demo home set up in an open app (openApp's `t`): Harbor, Lighthouse and Dotfiles as projects, their threads run
// through their scripted turns (harbor.mjs) and left where the scene wants them (done and read, one unread, one asking),
// Harbor's threads on mbp and workbox beside this computer's, and Harbor's waitlist thread open. Gives back what a clip
// needs to find its way: the projects (by folder) and threads (by title) as the app made them.
import { join } from 'node:path'
import { threadRow } from '../harness.mjs'
import { PROJECTS, REMOTE_THREADS, THREADS } from './harbor.mjs'
import { connectMachines, remoteThread } from './machines.mjs'

export async function harborScene(t) {
  const { until } = t
  const dev = join(process.env.SUPEREGO_HOME, 'dev')
  const list = () => t.call('thread.list', {})
  const byTitle = async (title) => (await list()).find((thread) => thread.title === title)

  const projects = {}
  for (const [folder, { name, icon }] of Object.entries(PROJECTS)) {
    projects[folder] = await t.call('action.run', { id: 'project.create', params: { path: join(dev, folder), name, icon } })
  }
  // One at a time, each where the scene wants it, so the sidebar's order is the list's.
  const threads = {}
  for (const { project, title, prompt, state } of THREADS) {
    const { id } = await t.call('thread.start', { cwd: join(dev, project), title })
    await t.call('thread.send', { thread: id, text: prompt })
    await until(async () => (await byTitle(title))?.status.state === state, `${title} ${state}`, 60_000)
    threads[title] = await byTitle(title)
  }
  for (const thread of await list()) if (thread.status.state === 'error') t.fail(`${thread.title} failed: ${thread.status.msg}`)
  for (const { title, state, unread } of THREADS) if (state !== 'blocked' && !unread) await t.call('thread.seen', { thread: threads[title].id })
  // The quiet projects' one thread each, their conversation: begun, not "Not started".
  for (const { project, title, conversation } of THREADS) {
    if (conversation) await t.call('action.run', { id: 'project.update', params: { id: projects[project].id, conversation: threads[title].id } })
  }

  // Harbor on the other machines too: its folder there, a thread of its each, listed under this computer's Harbor.
  const harbor = projects.harbor
  await connectMachines(t, Object.fromEntries(Object.entries(REMOTE_THREADS).map(([machine, list]) => {
    const root = machine === 'mbp' ? '/Users/demo/dev/harbor' : '/home/demo/harbor'
    return [machine, {
      projects: [{ ...harbor, paths: [root], settings: {} }],
      threads: list.map((thread) => remoteThread({ ...thread, root, project: { id: harbor.id } })),
    }]
  })))
  await until(`${JSON.stringify(Object.values(REMOTE_THREADS).flat().map((thread) => thread.title))}.every((title) => [...document.querySelectorAll('.psb-other__title')].some((el) => el.textContent === title))`, "the other machines' threads listed")

  // The shown thread open, at its end.
  const shown = THREADS.find((thread) => thread.shown)
  const row = threadRow(shown.title)
  await until(`Boolean(${row})`, 'the thread listed')
  await t.run(`${row}.click()`)
  await until(`document.querySelector('.app__titlebar .thread__title')?.textContent === ${JSON.stringify(shown.title)}`, 'the thread shown')
  await until(`Boolean(document.querySelector('.transcript pre'))`, 'its answer in')
  return { projects, threads, shown: threads[shown.title] }
}
