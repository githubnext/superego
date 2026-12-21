// The sidebar (run by `test/look.sh <dir> projects-sidebar`), on real projects and threads. Before any project: what one
// is, New project, and the folders threads ran in, Superego and Settings at its foot. Then five projects made with
// `project.create` (an emoji, githubnext.com's icon by name, dinky's an image; Field notes not started), their conversations:
// Hamster Farm's a Lead at work as the lead scene has it (lanes working, done and asking, a decision on its board, its own
// question), Superego's with three lanes working, Garden planner's asking, githubnext.com's having answered, dinky's quiet.
// Hamster Farm has two earlier threads, and three threads run outside any project, one answered and unread (Superego's row
// says so).
// A second machine, workbox, made up on its way to the window (as states.mjs makes up its own): Superego there too, with
// a lead of its own at work and a side thread; dinky's folder there, nothing running (so dinky reads as on this computer);
// Notebook only there (its chip after its name). Shots, light and dark, into $SUPEREGO_SHOWCASE_OUT: `empty` (the
// sidebar before any project), `open` (the window, Hamster Farm's lead and board), `sidebar` (the sidebar alone: every
// project's threads a tree under it, guides drawn from its icon, its lead's lanes first, a step in; Superego's a line per machine's lead, each with its lanes
// under it, workbox's chip after its titles, and a lane this computer's lead started on workbox under this computer's
// lead, chipped, one of its lanes working in a folder of no project and one of workbox's lanes with a lane of its own,
// a step further; three threads pinned above the projects), `several` (Superego open), `remote-lane` (that lane shown: the
// title bar names its lead, on this computer), `thread-menu` (a thread's right-click: Pin), `menu` (dinky's right-click, New lead on ▸ open: this computer
// with its lead, workbox with a folder), `keyboard` (⌃T: the keyboard a row down from the selected one,
// its first lane), `lead-folded` (workbox's lead's lanes folded by its caret), `folded` (Hamster Farm and Superego folded to their rows, Superego's lead shown kept in sight),
// `inactive-open` (scrolled to the projects' end: Field notes, not started, under Inactive) and `inactive-folded` (Inactive
// folded by its heading, Field notes out of sight),
// `pinned-project` (Garden planner pinned, first), `focused` (focused on Superego: the bar, its row and pinned thread),
// `offline` (workbox gone: its lead muted, Notebook greyed in its place, its pinned thread muted), `phone` and
// `phone-end` (on a phone, paired by Web access, workbox there too: the drawer, Superego's lead open, its leads' lanes under them, then scrolled to its end;
// each thread's line checked to be one line, 36 high, as the desktop's a touch bigger, on a tree under its project), `superego` (its row pressed: its conversation, the row lit), and `superego-threads` (its threads unfolded over it), `threads-heading` (the Superego agent off: a plain Threads heading in its row's place, its threads still there).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, ipcMain } from 'electron'
import { MOD, openApp } from './harness.mjs'
import { openPhone } from './phone.mjs'
import { CHILDREN, EARLIER, LEAD, PLAN, REQUEST } from './showcase/lead.mjs'
import { NEXT, FRIDAY, GARDEN, LANES } from './showcase/projects-sidebar.mjs'

const DINKY = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#16181d"/><rect x="11" y="14" width="19" height="36" rx="3" fill="#e8e6df"/><rect x="34" y="14" width="19" height="16" rx="3" fill="#e8e6df"/><rect x="34" y="34" width="19" height="16" rx="3" fill="#f0b429"/></svg>`

// workbox: a machine of make-believe. Offline until this computer's projects are made (its projects name theirs), then
// connected long enough to be heard, then gone.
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
      // A thread there shown: an empty conversation, shaped as this computer's daemon makes one.
      if (method === 'thread.watch') {
        const shape = await run(event, 'local', 'thread.list', {})
        const real = await run(event, 'local', 'thread.watch', { thread: shape.result[0].id })
        void run(event, 'local', 'unwatch', { sub: real.result.sub })
        return { ok: true, result: { sub: `workbox-thread-${params.thread}`, value: { conversation: real.result.value.conversation, entries: [], docs: {} } } }
      }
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

await openApp({ name: 'projects-sidebar', timeout: 300_000 }, async (t) => {
  const { run, until } = t
  const [width, height] = (process.env.LOOK_SIZE ?? '1280x800').split('x').map(Number)
  await t.resize(width, height)
  // The window's buttons drawn in, as in every shot of the window (`open`, the site's hero: ../site/shots.sh).
  await t.lights()
  const home = process.env.SUPEREGO_HOME
  const farm = process.env.SUPEREGO_SHOWCASE_PROJECT
  const folder = (name) => { const dir = join(home, 'dev', name); mkdirSync(dir, { recursive: true }); return dir }
  const make = (path, name, icon) => t.call('action.run', { id: 'project.create', params: { path, name, ...(icon ? { icon } : {}) } })
  const start = (params) => t.call('thread.start', params)
  const sidebar = `document.querySelector('.app__sidebar')`
  const byTitle = (title) => `window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.title === ${JSON.stringify(title)}))`
  const state = (title) => `${byTitle(title)}.then((t) => t?.status.state)`
  const word = (id) => `document.querySelector('.psb [data-project="${id}"] .psb-word')?.textContent`

  // Threads outside any project (a scratch folder's, Downloads'), one answered and not yet read; and Hamster Farm's
  // history before it's a project.
  for (const [dir, title] of [['scratch', 'What is listening on 5173?'], ['Downloads', 'Convert the HEIC photos to JPEG']]) {
    const { id } = await start({ cwd: folder(`../${dir}`), title })
    await t.call('thread.seen', { thread: id })
  }
  await start({ cwd: folder('../scratch'), title: 'Draft the Friday update', prompt: FRIDAY, noProfile: true })
  for (const title of EARLIER) {
    const { id } = await start({ cwd: farm, title })
    await t.call('thread.seen', { thread: id })
  }

  // The sidebar, before any project.
  await until(`Boolean(${sidebar}?.querySelector('.psb'))`, 'the sidebar')
  await until(`document.querySelectorAll('.psb-folder').length === 3`, 'the folders used')
  await run(`document.activeElement?.blur()`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`empty-${theme}`, sidebar)
  }

  // The projects, in the order they were made (newest first in the sidebar): dinky's icon an image.
  const projects = {}
  projects.dinky = await t.call('action.run', { id: 'project.create', params: { path: folder('dinky'), name: 'dinky', image: { name: 'dinky.svg', data: Buffer.from(DINKY).toString('base64') } } })
  await until(`Boolean(document.querySelector('.psb [data-project="${projects.dinky.id}"]'))`, 'the first project')
  for (const [key, path, name, icon] of [
    ['fieldnotes', folder('fieldnotes'), 'Field notes', '📓'], ['next', folder('githubnext.com'), 'githubnext.com', 'globe'],
    ['garden', folder('garden'), 'Garden planner', '🌱'], ['superego', folder('superego'), 'Superego', '🪐'], ['farm', farm, 'Hamster Farm', '🐹'],
  ]) projects[key] = await make(path, name, icon)
  const remember = (project, thread) => t.call('action.run', { id: 'project.update', params: { id: project.id, conversation: thread.id } })

  // Superego: a Lead (started as the project's empty conversation starts it, so it's the project's) with three lanes at
  // work, and one in a folder of no project (its profiles' checkout): its lead's all the same.
  const superego = await start({ cwd: folder('superego'), title: 'Projects in the core', profile: 'lead', conversation: true })
  for (const [title, prompt] of LANES) await start({ cwd: folder('superego'), parent: superego.id, title, prompt, noProfile: true })
  await start({ cwd: folder('../superego-profiles'), parent: superego.id, title: 'Lead profile: lanes elsewhere', noProfile: true })
  // Garden planner: its lead asking. githubnext.com: its lead answered, not yet read. dinky: quiet.
  const garden = await start({ cwd: folder('garden'), title: 'Photo journal', prompt: GARDEN, noProfile: true })
  await remember(projects.garden, garden)
  const next = await start({ cwd: folder('githubnext.com'), title: 'Projects page refresh', prompt: NEXT, noProfile: true })
  await remember(projects.next, next)
  const dinky = await start({ cwd: folder('dinky'), title: 'Accordion mode polish', noProfile: true })
  await remember(projects.dinky, dinky)

  // Hamster Farm: its lead at work, as the lead scene has it.
  const lead = await start({ cwd: farm, title: LEAD, profile: 'lead' })
  if (lead.project?.id !== projects.farm.id) t.fail(`the lead isn't in Hamster Farm's project: ${JSON.stringify(lead.project)}`)
  await t.call('thread.send', { thread: lead.id, text: REQUEST })
  for (const { title } of Object.values(CHILDREN)) await until(byTitle(title), `${title} started`, 60_000)
  await until(`${state(CHILDREN.publish.title)}.then((s) => s === 'done')`, 'publishing done', 60_000)
  await until(`${state(CHILDREN.breeding.title)}.then((s) => s === 'blocked')`, 'breeding asking', 60_000)
  // Titled after its plan by now.
  await until(`${state(PLAN)}.then((s) => s === 'blocked')`, 'the lead asking', 60_000)

  await until(`${word(projects.superego.id)} === '3 lanes working'`, "Superego's lanes at work", 60_000)
  await until(`${word(projects.garden.id)} === 'needs you'`, 'Garden planner asking', 60_000)
  await until(`${word(projects.next.id)} === 'unread'`, "githubnext.com's news", 60_000)
  await until(`document.querySelector('.psb [data-project="${projects.fieldnotes.id}"] .psb-word')?.textContent === 'Not started'`, 'Field notes, not started')

  // Hamster Farm opened: its lead, the board beside, its earlier threads under it.
  await run(`document.querySelector('.psb [data-project="${projects.farm.id}"]').click()`)
  await until(`document.querySelector('.app__titlebar .thread__title')?.textContent === 'Hamster Farm' && document.querySelector('.app__titlebar .thread__title')?.dataset.title === ${JSON.stringify(PLAN)}`, 'the lead shown, titled as its project')
  await until(`(() => { const b = document.querySelector('.lead-board')?.textContent ?? ''; return b.includes('Where should it live?') && b.includes('A full cage') })()`, 'the board beside, filled in', 60_000)
  await until(`document.querySelectorAll('.psb-other:not(.psb-lane)').length === 2`, "Hamster Farm's other threads under it")
  await until(`Boolean(document.querySelector('.composer')?.closest('.thread')?.textContent.includes('Fix the README as well'))`, 'the question over the composer')
  await run(`document.activeElement?.blur()`)
  const end = `document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`
  await t.settled()
  await t.both('open', end)

  // workbox comes: Superego led there too, dinky there without a lead, Notebook only there.
  const at = (project, root, rest = {}) => ({ ...project, paths: [root], settings: {}, ...rest })
  const sup = { root: '/home/me/superego', project: { id: projects.superego.id } }
  WORKBOX.projects = [
    at(projects.superego, sup.root, { conversations: { 'workbox-id': 'wb-lead' } }),
    at(projects.dinky, '/home/me/dinky'),
    { id: 'notebook', name: 'Notebook', icon: '📔', settings: {}, createdAt: 1, updatedAt: 1, paths: ['/home/me/notebook'], conversations: { 'workbox-id': 'nb-lead' } },
  ]
  // A lane this computer's Superego lead started on workbox (`parentAt`): under that lead, workbox's chip after it.
  const here = await run(`window.superego.machines().then((l) => l.find((m) => m.id === 'local').machine.id)`)
  WORKBOX.threads = [
    wbThread('wb-lead', 'Load tests', sup.root, 2 * 60_000, { project: sup.project }),
    wbThread('wb-far', 'Run the e2e suite', sup.root, 30_000, { parentAt: { machine: here, thread: superego.id }, quiet: true, status: { state: 'working' }, project: sup.project }),
    wbThread('wb-lane1', 'Soak the sync daemon', sup.root, 60_000, { parent: 'wb-lead', quiet: true, status: { state: 'working' }, project: sup.project }),
    wbThread('wb-lane2', 'Bench the watcher', sup.root, 60_000, { parent: 'wb-lead', quiet: true, status: { state: 'working' }, project: sup.project }),
    // A lane's own lane, a step further in.
    wbThread('wb-sub', 'Trace the slow fsync', sup.root, 45_000, { parent: 'wb-lane1', quiet: true, status: { state: 'working' }, project: sup.project }),
    wbThread('wb-side', 'Profile the daemon', sup.root, 3 * 3_600_000, { project: sup.project }),
    wbThread('nb-lead', 'Index the notes', '/home/me/notebook', 5 * 3_600_000, { project: { id: 'notebook' } }),
  ]
  workbox.state = 'connected'
  const machines = async () => t.contents().send('superego:event', { machine: 'app', method: '$machines', params: await run(`window.superego.machines()`) })
  await machines()
  await until(`document.querySelector('.psb [data-project="notebook"]') && document.querySelectorAll('.psb-lead[data-of="${projects.superego.id}"]').length === 2`, "workbox's projects")
  // Each lead's lanes under it, however deep: this computer's lane in a folder of no project, workbox's lane's lane.
  const nested = `(() => {
    const at = (title) => [...document.querySelectorAll('.psb-project[data-of="${projects.superego.id}"] .psb-other')].find((li) => li.textContent.includes(title))?.dataset.depth
    return at('Lead profile: lanes elsewhere') === '1' && at('Soak the sync daemon') === '1' && at('Trace the slow fsync') === '2'
  })()`
  await until(nested, "Superego's leads' lanes, and a lane's, nested")
  // On the desktop too, a project's lines a tree under its row: each glyph a step (16) in from the project's icon for
  // its level, its guides reaching into the gaps between the lines.
  const tree = await run(`[...document.querySelectorAll('.app__sidebar .psb-project .psb-other')].map((li) => {
    const icon = li.closest('.psb-project').querySelector('.psb-row .superego-list-item__leading').getBoundingClientRect()
    const glyph = li.querySelector('.superego-list-item__leading').getBoundingClientRect()
    return { text: li.textContent, level: Number(li.style.getPropertyValue('--psb-level')), step: Math.round((glyph.left + glyph.width / 2) - (icon.left + icon.width / 2)), guides: Boolean(li.style.getPropertyValue('--psb-tree')), top: getComputedStyle(li, '::before').top }
  })`)
  const astray = tree.filter((line) => !line.level || line.step !== line.level * 16 || !line.guides || line.top !== '-1px')
  if (!tree.length || astray.length) t.fail(`the desktop's project lines, not each on its tree a step in for its level: ${JSON.stringify(astray)}`)
  // Pinned (the app's pins, Threads' the same): Garden planner's lead, a thread outside any project, workbox's side thread.
  const friday = await run(byTitle('Draft the Friday update'))
  const pins = [{ machine: 'local', thread: garden.id }, { machine: 'local', thread: friday.id }, { machine: 'workbox', thread: 'wb-side' }]
  await run(`window.superego.call('app', 'app.settings.set', { key: 'app.pins', value: ${JSON.stringify(pins)} })`)
  await until(`document.querySelectorAll('.psb-pinned .psb-pin-row').length === 3`, 'the pinned, above the projects')
  await run(`document.activeElement?.blur()`)
  await t.settled()
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`sidebar-${theme}`, sidebar)
  }
  // Superego open: its lead here shown; a line per machine's lead, then its other threads, workbox's named.
  await run(`document.querySelector('.psb [data-project="${projects.superego.id}"]').click()`)
  await until(`Boolean(document.querySelector('.psb-lead[data-of="${projects.superego.id}"].is-selected'))`, "Superego's lead here")
  await run(`document.activeElement?.blur()`)
  await t.settled()
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`several-${theme}`, sidebar)
  }
  // The lane on workbox shown: the title bar names its lead, on this computer.
  await t.theme('light')
  await run(`document.querySelector('.psb-lane[data-thread="workbox/wb-far"]').click()`)
  await until(`document.querySelector('.thread__parent')?.textContent === ${JSON.stringify(`from ${superego.title} on `)} + document.querySelector('.thread__parent .superego-machine')?.textContent`, "the far lane's lead named")
  await run(`document.activeElement?.blur()`)
  await t.settled()
  await t.shot('remote-lane', `({ getBoundingClientRect: () => { const a = ${sidebar}.getBoundingClientRect(), b = document.querySelector('.app__titlebar').getBoundingClientRect(); return { x: a.left, y: b.top, width: b.right - a.left, height: a.bottom - b.top } } })`)
  await run(`document.querySelector('.psb-lead[data-of="${projects.superego.id}"][data-machine="local"]').click()`)
  await until(`Boolean(document.querySelector('.psb-lead[data-of="${projects.superego.id}"].is-selected'))`, "Superego's lead here again")
  // A thread's right-click: Pin (or Unpin).
  await t.mouse(`.psb-project[data-of="${projects.superego.id}"] .psb-other:not(.psb-lead)`, { button: 'right' })
  await until(`Boolean(document.querySelector('.psb-thread-menu'))`, "a thread's menu")
  await t.settled()
  await t.shot('thread-menu', sidebar)
  t.key('Escape', [])
  await until(`!document.querySelector('.psb-thread-menu')`, 'the menu closed')
  // dinky's right-click, Start on ▸: workbox (a folder, not started there), in its colour; Open on ▸ this computer.
  await run(`document.querySelector('.psb [data-project="${projects.dinky.id}"]').scrollIntoView({ block: 'center' })`)
  await t.mouse(`.psb [data-project="${projects.dinky.id}"]`, { button: 'right' })
  await until(`Boolean(document.querySelector('.psb-row-menu'))`, "dinky's menu")
  const startOn = `[...document.querySelectorAll('.psb-row-menu [aria-haspopup="menu"]')].find((el) => el.textContent.trim() === 'Start on')`
  await run(`${startOn}.setAttribute('data-look', 'start-on')`)
  await t.mouse(`.psb-row-menu [data-look="start-on"]`)
  await until(`${startOn}?.hasAttribute('data-highlighted')`, 'Start on ▸ highlighted')
  if (!await run(`Boolean(document.querySelector('.psb-lead-menu'))`)) t.key('Right', [])
  await until(`document.querySelectorAll('.psb-lead-menu .superego-menu__item').length === 1`, 'Start on ▸, its machine')
  await t.settled()
  // The sidebar and the menus beside it.
  const withMenus = `({ getBoundingClientRect: () => { const boxes = [${sidebar}, document.querySelector('.psb-row-menu'), document.querySelector('.psb-lead-menu')].map((el) => el.getBoundingClientRect()); const x = Math.min(...boxes.map((b) => b.left)), y = Math.min(...boxes.map((b) => b.top)); return { x, y, width: Math.max(...boxes.map((b) => b.right)) - x, height: Math.max(...boxes.map((b) => b.bottom)) - y } } })`
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`menu-${theme}`, withMenus)
  }
  await t.theme('light')
  t.key('Escape', [])
  t.key('Escape', [])
  await until(`!document.querySelector('.psb-row-menu')`, 'the menus closed')
  await run(`${sidebar}.querySelector('.psb__body').scrollTop = 0`)
  // ⌃T: the keyboard on the selected row, then a row down. Off a Mac ⌃T is New browser there: ⌘⌥← from the prompt does it.
  await run(`document.querySelector('.composer textarea')?.focus()`)
  if (process.platform === 'darwin') t.key('t', ['control'])
  else t.key('Left', [MOD, 'alt'])
  await until(`document.activeElement?.matches('.app__sidebar .psb-lead.is-selected')`, 'the selected row focused')
  t.key('Down', [])
  await until(`document.activeElement?.matches('.app__sidebar .psb-lane')`, 'a row down, its first lane')
  await t.settled()
  await t.shot('keyboard', sidebar)
  t.key('Escape', [])
  await until(`!document.activeElement?.closest('.app__sidebar')`, 'back to the prompt')
  // workbox's lead's lanes folded by its caret: its line alone, its word saying they're at work.
  const wbLead = `document.querySelector('.psb-lead[data-of="${projects.superego.id}"][data-machine="workbox"]')`
  await run(`${wbLead}.querySelector('.psb-caret').click()`)
  await until(`${wbLead}?.getAttribute('aria-expanded') === 'false' && !document.querySelector('.psb-lane[data-thread="workbox/wb-lane1"]')`, "workbox's lanes folded")
  await run(`document.activeElement?.blur()`)
  await t.settled()
  await t.shot('lead-folded', sidebar)
  await run(`${wbLead}.querySelector('.psb-caret').click()`)
  await until(`${wbLead}?.getAttribute('aria-expanded') === 'true'`, "workbox's lanes unfolded")
  // Hamster Farm and Superego folded by their carets: their rows and words alone, Superego's lead (shown) kept in sight.
  for (const id of [projects.farm.id, projects.superego.id]) await run(`document.querySelector('.psb [data-project="${id}"] .psb-caret').click()`)
  await until(`document.querySelectorAll('.psb-project .psb-row.is-folded').length === 2 && document.querySelectorAll('.psb-lead[data-of="${projects.superego.id}"]').length === 1`, 'two projects folded')
  await run(`document.activeElement?.blur()`)
  await t.settled()
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`folded-${theme}`, sidebar)
  }
  for (const id of [projects.farm.id, projects.superego.id]) await run(`document.querySelector('.psb [data-project="${id}"] .psb-caret').click()`)
  await until(`document.querySelectorAll('.psb-project .psb-row.is-folded').length === 0`, 'unfolded')
  // Inactive, at the projects' end: Field notes (not started) under its heading, then folded by it, out of sight, the
  // heading saying how many.
  const inactiveHead = `document.querySelector('.psb-inactive__head')`
  const toEnd = () => run(`document.querySelector('.psb__body').scrollTop = 1e6`)
  await toEnd()
  await t.settled()
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`inactive-open-${theme}`, sidebar)
  }
  await t.theme('light')
  await run(`${inactiveHead}.click()`)
  await until(`${inactiveHead}?.getAttribute('aria-expanded') === 'false' && !document.querySelector('.psb-inactive .psb-row')`, 'Inactive folded')
  await run(`document.activeElement?.blur()`)
  await toEnd()
  await t.settled()
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`inactive-folded-${theme}`, sidebar)
  }
  await t.theme('light')
  await run(`${inactiveHead}.click()`)
  await until(`${inactiveHead}?.getAttribute('aria-expanded') === 'true'`, 'Inactive unfolded')
  // Garden planner pinned (yours, every window's): first, a pin after its name.
  const pinProjects = (ids) => run(`window.superego.call('app', 'app.settings.set', { key: 'projects.pins', value: ${JSON.stringify(ids)} })`)
  await pinProjects([projects.garden.id])
  await until(`document.querySelector('.psb-list .psb-row')?.dataset.project === ${JSON.stringify(projects.garden.id)}`, 'Garden planner pinned, first')
  await run(`document.activeElement?.blur()`)
  await t.settled()
  await t.shot('pinned-project', sidebar)
  // Focused on Superego (from its row's right-click): its row, its pinned thread, the bar. Scrolled to it first: a
  // real click misses a row out of sight.
  await run(`document.querySelector('.psb [data-project="${projects.superego.id}"]').scrollIntoView({ block: 'center' })`)
  await t.mouse(`.psb [data-project="${projects.superego.id}"]`, { button: 'right' })
  await until(`Boolean(document.querySelector('.psb-row-menu'))`, "the row's menu")
  await run(`[...document.querySelectorAll('.psb-row-menu .superego-menu__item')].find((i) => i.textContent.trim() === 'Focus on project').click()`)
  await until(`document.querySelectorAll('.psb-list .psb-row').length === 1 && Boolean(document.querySelector('.psb-focus'))`, 'focused on Superego')
  await run(`document.activeElement?.blur()`)
  await t.settled()
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`focused-${theme}`, sidebar)
  }
  await t.theme('light')
  await run(`document.querySelector('.psb-focus [aria-label="Show all projects"]').click()`)
  await until(`!document.querySelector('.psb-focus')`, 'every project again')
  await pinProjects([])
  // workbox gone: Superego's lead there muted, Notebook greyed (in its place: not idle, its thread as last heard), the
  // pinned thread there kept, muted.
  workbox.state = 'disconnected'
  await machines()
  await until(`document.querySelector('.psb [data-project="notebook"]')?.classList.contains('is-stale') && document.querySelector('.psb-lead[data-machine="workbox"]')?.textContent.includes('offline') && document.querySelector('.psb-pin-row[data-pin="workbox/wb-side"]')?.classList.contains('is-stale') && !document.querySelector('.psb-idle [data-project="notebook"]')`, 'workbox offline')
  await run(`document.activeElement?.blur()`)
  await t.settled()
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`offline-${theme}`, sidebar)
  }
  await t.theme('light')

  // On a phone (the web build, paired by Web access; workbox made up in its page too): the drawer on Projects,
  // Superego's lead here open (tapped there, the drawer opened again: a line per machine's lead, each with its lanes
  // under it), then scrolled to its end. Each thread's line one line, its time at its end after its title, 36 high (the desktop sidebar, a touch bigger), stepped in on its project's tree.
  // workbox there too, made up in the page as the window makes it up: its entry in the machines this computer's daemon
  // lists, and what's asked of it there (relayed) answered in the page.
  const { p, phone, both } = await openPhone(t, { script: `(() => {
    const WORKBOX = ${JSON.stringify({ ...workbox, state: 'connected' })}, PROJECTS = ${JSON.stringify(WORKBOX.projects)}, THREADS = ${JSON.stringify(WORKBOX.threads)}
    const watching = new Set()
    // This computer by a name of the scene's, not the hostname of whichever machine shoots it.
    const here = (m) => m.id === 'local' && m.machine ? { ...m, label: 'macbook', machine: { ...m.machine, hostname: 'macbook' } } : m
    const listed = (value) => Array.isArray(value) && value.some((m) => m?.id === 'local') ? [...value.filter((m) => m.id !== 'workbox').map(here), WORKBOX] : value
    const Native = WebSocket
    window.WebSocket = class extends Native {
      send(line) {
        const call = (() => { try { return JSON.parse(line) } catch { return undefined } })()
        if (call?.method === 'machines.watch') watching.add(call.id)
        if (call?.method !== 'relay.call' || call.params?.machine !== 'workbox') return super.send(line)
        const { method, params } = call.params
        const value = method === 'threads.watch' ? (params?.hidden ? [] : THREADS)
          : method === 'value.watch' && params?.key === 'projects' && params.scope === undefined ? PROJECTS : null
        const result = method.endsWith('.watch') ? { sub: 'workbox-' + call.id, value } : null
        setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', id: call.id, result }) })))
      }
      set onmessage(listen) {
        super.onmessage = (message) => {
          let data = message.data
          try {
            const said = JSON.parse(data)
            if (watching.has(said.id) && said.result) { watching.delete(said.id); said.result.value = listed(said.result.value) }
            if (said.method === 'machines.changed') said.params.value = listed(said.params.value)
            if (said.result?.machine?.hostname) said.result.machine.hostname = 'macbook'
            data = JSON.stringify(said)
          } catch { /* not JSON: passed on as it came */ }
          listen({ data })
        }
      }
    }
  })()` })
  await p.until(`Boolean(document.querySelector('.app__mobilebar'))`, "the phone's bar")
  await p.run(`document.querySelector('.app__mobilebar button').click()`)
  await p.until(`Boolean(document.querySelector('.app__drawer .psb [data-project="${projects.superego.id}"]'))`, 'the drawer')
  await p.run(`document.querySelector('.app__drawer .psb [data-project="${projects.superego.id}"]').click()`)
  await p.until(`!document.querySelector('.app__drawer') && document.querySelector('.app__mobiletitle')?.textContent.includes('Superego')`, "Superego's lead on the phone")
  await p.run(`document.querySelector('.app__mobilebar button').click()`)
  await p.until(`Boolean(document.querySelector('.app__drawer .psb :is(.psb-row, .psb-lead).is-selected'))`, 'the drawer again, the lead selected')
  await p.until(`document.querySelectorAll('.app__drawer .psb-other').length >= 8`, "the projects' threads")
  await both('phone')
  await both('phone-end', `document.querySelector('.app__drawer .psb__body').scrollTop = 1e6`)
  const lines = await p.run(`[...document.querySelectorAll('.app__drawer .psb-other:not(.psb-pin-row)')].map((li) => {
    const title = li.querySelector('.psb-other__title').getBoundingClientRect(), end = li.querySelector('.superego-list-item__trailing')?.getBoundingClientRect()
    return { text: li.textContent, height: Math.round(li.getBoundingClientRect().height), oneLine: !end || Math.abs((title.top + title.bottom) - (end.top + end.bottom)) < 4, apart: !end || end.left >= title.right }
  })`)
  const off = lines.filter((line) => line.height !== 36 || !line.oneLine || !line.apart)
  if (off.length) t.fail(`the phone's thread lines, not each one line 36 high, its time after its title: ${JSON.stringify(off)}`)
  phone.destroy()
  await run(`window.superego.call('local', 'settings.set', { key: 'web.access', value: 'off' })`)

  // Superego's row: its threads outside any project and their unread; pressed, its conversation, the row lit.
  await until(`document.querySelector('.psb-superego .psb-row__work')?.textContent === '3 threads' && document.querySelector('.psb-superego .psb-foot__unread--done')?.textContent === '1 unread'`, "Superego's row, its unread", 60_000)
  await run(`document.querySelector('.psb-superego').click()`)
  await until(`document.querySelector('.psb-superego')?.classList.contains('is-selected')`, "Superego's conversation")
  await run(`document.activeElement?.blur()`)
  await t.settled()
  await t.both('superego')
  // Its caret: its threads unfolded over it, the most recent first.
  await run(`document.querySelector('.psb-superego .psb-caret').click()`)
  await until(`document.querySelectorAll('.psb-foot__threads .psb-other').length === 3`, "Superego's threads unfolded")
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`superego-threads-${theme}`, sidebar)
  }
  // The Superego agent switched off: its row gone, its threads kept under a plain Threads heading, still unfolded.
  await run(`window.superego.call('local', 'settings.set', { key: 'extensions.superego-agent', value: false })`)
  await until(`!document.querySelector('.psb-superego') && document.querySelector('.psb-foot__head')?.getAttribute('aria-expanded') === 'true' && document.querySelectorAll('.psb-foot__threads .psb-other').length === 3`, 'a Threads heading in its place, its agent off', 60_000)
  await run(`document.activeElement?.blur()`)
  await t.settled()
  await t.both('threads-heading')
  await run(`window.superego.call('local', 'settings.set', { key: 'extensions.superego-agent', value: true })`)
  await until(`Boolean(document.querySelector('.psb-superego')) && !document.querySelector('.psb-foot__head')`, "Superego's row back", 60_000)
  // Settings from the foot: beside the sidebar, its row lit.
  await run(`document.querySelector('.app__settings').click()`)
  await until(`Boolean(document.querySelector('.settings--pane')) && document.querySelector('.app__settings')?.classList.contains('is-selected')`, 'Settings beside the sidebar')
  await t.settled()
  await t.both('settings')
})
