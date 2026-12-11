// Screenshots of Settings → Manage machines… (run by `test/look.sh <dir> machines`): this computer and two other machines, `mbp`
// behind this computer's Superego, its daemon with no service, and two of its profiles' UI allowed here; `workbox` as it
// should be. In light and dark, wide and narrow; then mbp's menu, its colour's swatches, and its profile UIs opened.
// First, the three machines' projects in the sidebar, each machine's chip in its colour, light and dark: Hamster Farm here,
// Site on mbp (its conversation there) with a folder on workbox too, tremolo on workbox, one of its threads pinned; and
// Site's right-click, Start on ▸ open. Into $SUPEREGO_SHOWCASE_OUT.
//
// The two machines are made up on their way to the window, as states.mjs makes up its workbox: calls to them answer
// nothing.
import { ipcMain, app } from 'electron'
import { openApp, threadRow } from './harness.mjs'

const HOUR = 3_600_000
const MACHINES = [
  {
    id: 'mbp', label: 'mbp', state: 'connected', features: ['projects'], extensions: [], machine: { id: 'mbp-id', hostname: 'Mikkels-MBP.localdomain' },
    keepsRunning: { service: null, afterLogout: null }, remote: { route: 'ssh mbp ~/.local/bin/superego connect --start', enabled: true, ssh: true },
    drift: { state: 'behind', commit: '27785fc0aa', by: 14 * HOUR }, colour: 2,
  },
  {
    id: 'workbox', label: 'workbox', state: 'connected', features: ['projects'], extensions: [], machine: { id: 'workbox-id', hostname: 'mikker-workbox' },
    keepsRunning: { service: 'systemd', afterLogout: true }, remote: { route: 'ssh workbox ~/.local/bin/superego connect', enabled: true, ssh: true },
    drift: { state: 'current' }, colour: 4,
  },
]
// Their projects (Site on both, its conversation on mbp; tremolo on workbox) and their threads.
const now = Date.now()
const project = (id, name, icon, path, more = {}) => ({ id, name, icon, settings: {}, createdAt: now - 7 * 86_400_000, updatedAt: now - 7 * 86_400_000, paths: [path], conversationProfile: 'lead', ...more })
const PROJECTS = {
  mbp: [project('site', 'Site', '🌱', '/Users/me/site', { conversations: { 'mbp-id': 'mbp1' } })],
  workbox: [project('site', 'Site', '🌱', '/home/me/site', { conversations: { 'mbp-id': 'mbp1' } }), project('tremolo', 'tremolo', '🎛️', '/home/me/tremolo')],
}
const thread = (id, title, root, project, ago, status = { state: 'idle' }) =>
  ({ id, title, cwd: root, createdAt: now - 86_400_000, activeAt: now - ago, project: { root, name: root.split('/').at(-1), id: project }, status })
const THREADS = {
  mbp: [thread('mbp1', 'Tune the release notes', '/Users/me/site', 'site', 20 * 60_000), thread('mbp2', 'Dark mode for the docs', '/Users/me/site', 'site', 3 * HOUR)],
  workbox: [thread('wb1', 'Bench: live CSS knobs', '/home/me/tremolo', 'tremolo', 0, { state: 'working' }), thread('wb2', 'Page links in the editor', '/home/me/tremolo', 'tremolo', 26 * HOUR)],
}
const profile = (name, files) => ({
  machine: 'mbp', profile: { scope: 'user', name, dir: `/Users/me/.superego/profiles/${name}` }, hash: name, at: 0,
  files: files.map((size, i) => ({ path: `ui/${i}.ts`, size })),
})
const ALLOWED = [profile('default', [9_000, 8_000, 4_200]), profile('lead', [20_000, 12_000, 9_000, 9_000, 7_900])]
const withMachines = (list) => [...list.filter((m) => !MACHINES.some((made) => made.id === m.id)), ...MACHINES]

const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, run) => handle(channel, channel === 'superego:machines'
  ? async (...args) => withMachines(await run(...args))
  : channel === 'superego:call'
    ? async (event, machine, method, params) => {
      if (MACHINES.some((m) => m.id === machine)) {
        const value = method === 'threads.watch' ? (params?.hidden ? [] : THREADS[machine]) : method === 'value.watch' && params?.key === 'projects' ? PROJECTS[machine] : null
        return { ok: true, result: method.endsWith('.watch') ? { sub: `${machine}-${method}-${params?.key ?? ''}`, value } : null }
      }
      if (machine === 'app' && method === 'profileUi.allowed') return { ok: true, result: ALLOWED }
      return run(event, machine, method, params)
    }
    : run)
app.on('web-contents-created', (_event, contents) => {
  const send = contents.send.bind(contents)
  contents.send = (channel, message, ...rest) => {
    if (channel === 'superego:event' && message?.method === '$machines') message = { ...message, params: withMachines(message.params) }
    return send(channel, message, ...rest)
  }
})

await openApp({ name: 'machines', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 760)
  // The sidebar: this computer's project, and mbp's and workbox's, one of workbox's threads pinned.
  const farm = process.env.SUPEREGO_SHOWCASE_PROJECT
  await t.call('action.run', { id: 'project.create', params: { path: farm, name: 'Hamster Farm', icon: '🐹' } })
  await t.call('thread.start', { cwd: farm, title: 'Name the hamsters', noProfile: true })
  await until(`Boolean(${threadRow('Name the hamsters')}) && Boolean(${threadRow('Dark mode for the docs')}) && Boolean(${threadRow('Bench: live CSS knobs')})`, "the three machines' threads")
  await run(`${threadRow('Bench: live CSS knobs')}.setAttribute('data-shot', '')`)
  await t.mouse('[data-shot]', { button: 'right' })
  await until(`Boolean(document.querySelector('.psb-thread-menu'))`, 'the line menu')
  await t.click('.psb-thread-menu .superego-menu__item', 'Pin')
  await until(`Boolean(document.querySelector('.psb-pinned .psb-pin-row'))`, "workbox's thread pinned")
  await run(`document.querySelector('[data-shot]')?.removeAttribute('data-shot')`)
  await t.settled()
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`machines-sidebar-${theme}`, `document.querySelector('.app__sidebar')`)
  }
  // Site's right-click: Open on ▸ mbp (its conversation there), Start on ▸ workbox.
  await t.theme('light')
  await t.mouse('.psb-row[data-project="site"]', { button: 'right' })
  await until(`Boolean([...document.querySelectorAll('.psb-row-menu .superego-menu__item')].find((i) => i.textContent.startsWith('Start on')))`, "Site's menu")
  await t.hover('.psb-row-menu .superego-menu__item', 'Start on')
  await until(`Boolean(document.querySelector('.psb-lead-menu [data-machine="workbox"]'))`, 'Start on ▸ workbox')
  await t.both('machines-row-menu')
  // Escape closes Start on ▸, then the menu.
  for (let open = await run(`document.querySelectorAll('.superego-menu').length`), i = 0; open > 0 && i < 3; i++) {
    t.key('Escape', [])
    await until(`document.querySelectorAll('.superego-menu').length < ${open}`, 'a menu closed')
    open = await run(`document.querySelectorAll('.superego-menu').length`)
  }
  await until(`!document.querySelector('.superego-menu')`, 'the menu closed')
  await t.theme('light')
  await t.click('.psb-settings')
  await until(`Boolean(document.querySelector('.settings__nav'))`, 'Settings')
  await t.click('.settings__nav button', 'Manage machines…')
  await until(`document.querySelectorAll('.machine-row').length === 3 && (document.querySelector('.settings')?.textContent.includes('lead') || Boolean(document.querySelector('.machine-row__ui-summary')))`, 'three machines, mbp\'s profile UIs')
  const section = `document.querySelector('.machine-row').closest('.settings-section')`
  const both = async (file) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await t.shot(`${file}-${theme}`, section)
    }
  }
  await both('machines')
  await t.resize(620, 760)
  await both('machines-narrow')
  await t.resize(1100, 760)
  // mbp's ··· menu, and its profile UIs listed (where this page has them).
  if (await run(`Boolean(document.querySelector('.machine-row__menu'))`)) {
    await t.theme('light')
    await t.click('.machine-row__ui-summary')
    await until(`document.querySelectorAll('.machine-row__ui').length === 2`, 'mbp\'s profile UIs listed')
    await t.mouse(`[data-machine="mbp"] .machine-row__menu`)
    await until(`Boolean(document.querySelector('.superego-menu'))`, 'mbp\'s menu')
    await t.shot('machines-menu-light')
    t.key('Escape', [])
    await until(`!document.querySelector('.superego-menu')`, 'menu closed')
  }
  // mbp's colour: its dot, pressed, the palette's swatches.
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.mouse(`[data-machine="mbp"] .machine-row__colour`)
    await until(`Boolean(document.querySelector('.machine-row__swatches .superego-swatch'))`, 'mbp\'s swatches')
    await t.settled()
    await t.shot(`machines-colour-${theme}`, section)
    t.key('Escape', [])
    await until(`!document.querySelector('.machine-row__swatches')`, 'swatches closed')
  }
  await t.theme('system')
})
