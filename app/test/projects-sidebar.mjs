// The Projects sidebar (run by `test/look.sh <dir> projects-sidebar`), on real projects and threads. Before any
// project: what one is, New project, and the folders threads ran in. Then five projects made with `project.create` (an
// emoji, brnbw.com's icon by name, Tuna's an image; Field notes with no lead), their leads: Ledger's a Lead at work as the lead
// scene has it (lanes working, done and asking, a decision on its board, its own question), Superego's with three lanes
// working, Garden planner's asking, brnbw.com's having answered, Tuna's quiet. Ledger has two earlier threads, and
// three threads run outside any project, one answered and unread (the foot says so). The first project made brings the sidebar up from Threads. Shots, light and dark, into $SUPEREGO_SHOWCASE_OUT: `empty` (the sidebar
// before any project), `open` (the window, Ledger's lead and board), `sidebar` (the sidebar alone), and
// `threads-after-foot` (the foot pressed: Threads, a thread outside any project opened there).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { openApp } from './harness.mjs'
import { CHILDREN, EARLIER, LEAD, REQUEST } from './showcase/lead.mjs'
import { BRNBW, FRIDAY, GARDEN, LANES } from './showcase/projects-sidebar.mjs'

const TUNA = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#2b5fd9"/><path d="M12 33c6-9 17-13 28-10l10-7-2 10c3 2 4 4 4 7-6 8-20 12-32 6l-8 5 1-8z" fill="#fff"/><circle cx="43" cy="29" r="2.4" fill="#2b5fd9"/></svg>`

await openApp({ name: 'projects-sidebar', timeout: 300_000 }, async (t) => {
  const { run, until } = t
  const [width, height] = (process.env.LOOK_SIZE ?? '1280x800').split('x').map(Number)
  await t.resize(width, height)
  const home = process.env.SUPEREGO_HOME
  const ledger = process.env.SUPEREGO_SHOWCASE_PROJECT
  const folder = (name) => { const dir = join(home, 'dev', name); mkdirSync(dir, { recursive: true }); return dir }
  const make = (path, name, icon) => t.call('action.run', { id: 'project.create', params: { path, name, ...(icon ? { icon } : {}) } })
  const start = (params) => t.call('thread.start', params)
  const sidebar = `document.querySelector('.app__sidebar')`
  const byTitle = (title) => `window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.title === ${JSON.stringify(title)}))`
  const state = (title) => `${byTitle(title)}.then((t) => t?.status.state)`
  const word = (id) => `document.querySelector('.psb [data-project="${id}"] .psb-word')?.textContent`

  // The leads here are the scene's own: no thread started as a project is made.
  await t.call('settings.set', { key: 'projects-sidebar.startOnCreate', value: false })

  // Threads outside any project (a scratch folder's, Downloads'), one answered and not yet read; and Ledger's history
  // before it's a project.
  for (const [dir, title] of [['scratch', 'What is listening on 5173?'], ['Downloads', 'Convert the HEIC photos to JPEG']]) {
    const { id } = await start({ cwd: folder(`../${dir}`), title })
    await t.call('thread.seen', { thread: id })
  }
  await start({ cwd: folder('../scratch'), title: 'Draft the Friday update', prompt: FRIDAY, noProfile: true })
  for (const title of EARLIER) {
    const { id } = await start({ cwd: ledger, title })
    await t.call('thread.seen', { thread: id })
  }

  // The Projects sidebar, before any project.
  await run(`document.querySelector('.app__rail [data-rail-item="projects-sidebar.list"] :is(button, [role="button"])').click()`)
  await until(`${sidebar}?.dataset.sidebar === 'projects-sidebar.list'`, 'the Projects sidebar')
  await until(`document.querySelectorAll('.psb-folder').length === 3`, 'the folders used')
  await run(`document.activeElement?.blur()`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`empty-${theme}`, sidebar)
  }

  // Threads again: the first project made brings the Projects sidebar back.
  await run(`document.querySelector('.app__rail [data-rail-item="threads.list"] :is(button, [role="button"])').click()`)
  await until(`${sidebar}?.dataset.sidebar === 'threads.list'`, 'Threads')

  // The projects, in the order they were made (newest first in the sidebar): Tuna's icon an image.
  const projects = {}
  projects.tuna = await t.call('action.run', { id: 'project.create', params: { path: folder('tuna'), name: 'Tuna', image: { name: 'tuna.svg', data: Buffer.from(TUNA).toString('base64') } } })
  await until(`${sidebar}?.dataset.sidebar === 'projects-sidebar.list'`, 'the Projects sidebar, on the first project')
  for (const [key, path, name, icon] of [
    ['fieldnotes', folder('fieldnotes'), 'Field notes', '📓'], ['brnbw', folder('brnbw'), 'brnbw.com', 'globe'],
    ['garden', folder('garden'), 'Garden planner', '🌱'], ['superego', folder('superego'), 'Superego', '🪐'], ['ledger', ledger, 'Ledger', '🧾'],
  ]) projects[key] = await make(path, name, icon)
  const remember = (project, thread) => t.call('action.run', { id: 'project.update', params: { id: project.id, settings: { leadThread: thread.id } } })

  // Superego: a Lead (it remembers itself) with three lanes at work.
  const superego = await start({ cwd: folder('superego'), title: 'Projects in the core', profile: 'lead' })
  for (const [title, prompt] of LANES) await start({ cwd: folder('superego'), parent: superego.id, title, prompt, noProfile: true })
  // Garden planner: its lead asking. brnbw.com: its lead answered, not yet read. Tuna: quiet.
  const garden = await start({ cwd: folder('garden'), title: 'Photo journal', prompt: GARDEN, noProfile: true })
  await remember(projects.garden, garden)
  const brnbw = await start({ cwd: folder('brnbw'), title: 'Spring refresh', prompt: BRNBW, noProfile: true })
  await remember(projects.brnbw, brnbw)
  const tuna = await start({ cwd: folder('tuna'), title: 'Combo mode polish', noProfile: true })
  await remember(projects.tuna, tuna)

  // Ledger: its lead at work, as the lead scene has it.
  const lead = await start({ cwd: ledger, title: LEAD, profile: 'lead' })
  if (lead.project?.id !== projects.ledger.id) t.fail(`the lead isn't in Ledger's project: ${JSON.stringify(lead.project)}`)
  await t.call('thread.send', { thread: lead.id, text: REQUEST })
  for (const { title } of Object.values(CHILDREN)) await until(byTitle(title), `${title} started`, 60_000)
  await until(`${state(CHILDREN.docs.title)}.then((s) => s === 'done')`, 'the docs done', 60_000)
  await until(`${state(CHILDREN.deploy.title)}.then((s) => s === 'blocked')`, 'deploy asking', 60_000)
  await until(`${state(LEAD)}.then((s) => s === 'blocked')`, 'the lead asking', 60_000)

  await until(`${word(projects.superego.id)} === '3 lanes working'`, "Superego's lanes at work", 60_000)
  await until(`${word(projects.garden.id)} === 'needs you'`, 'Garden planner asking', 60_000)
  await until(`${word(projects.brnbw.id)} === 'has news'`, "brnbw.com's news", 60_000)
  await until(`document.querySelector('.psb [data-project="${projects.fieldnotes.id}"]')?.textContent.includes('no lead yet')`, 'Field notes without a lead')

  // Ledger opened: its lead, the board beside, its earlier threads under it.
  await run(`document.querySelector('.psb [data-project="${projects.ledger.id}"]').click()`)
  await until(`document.querySelector('.thread__title')?.textContent === ${JSON.stringify(LEAD)}`, 'the lead shown')
  await until(`(() => { const b = document.querySelector('.lead-board')?.textContent ?? ''; return b.includes('Where should the site live?') && b.includes('Publish with') })()`, 'the board beside, filled in', 60_000)
  await until(`document.querySelectorAll('.psb-other').length === 2`, "Ledger's other threads under it")
  await until(`Boolean(document.querySelector('.composer')?.closest('.thread')?.textContent.includes('Fix the README as well'))`, 'the question over the composer')
  await run(`document.activeElement?.blur()`)
  const end = `document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`
  await t.settled()
  await t.both('open', end)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`sidebar-${theme}`, sidebar)
  }

  // The foot pressed: Threads, as it stays; one of the threads outside any project opened there.
  await until(`document.querySelector('.psb-foot__count')?.textContent === '3 outside projects' && document.querySelector('.psb-foot__unread--done')?.textContent === '1 unread'`, 'the foot, its unread', 60_000)
  await run(`document.querySelector('.psb-foot__button').click()`)
  await until(`${sidebar}?.dataset.sidebar === 'threads.list'`, 'the Threads sidebar')
  const row = `[...document.querySelectorAll('.threads-project .superego-list-item')].find((li) => li.textContent.includes('Draft the Friday update'))`
  await until(`Boolean(${row})`, 'the threads outside any project listed')
  await run(`${row}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Draft the Friday update'`, 'a thread outside any project shown')
  await t.both('threads-after-foot', end)
})
