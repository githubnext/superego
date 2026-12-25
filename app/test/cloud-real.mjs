// Threads on VMs of their own, for real but for the VMs (run by `test/look.sh <dir> cloud-real`): the window, this
// computer's daemon and, for each VM, a daemon of its own reached over a stand-in `ssh` (showcase/cloud-setup.mjs).
// Nothing the window hears is made up, as cloud.mjs's is. One thread from New cloud VM to archived, one that can't be
// started, one whose model isn't there, one kept; each step waited for in the window, then shot, light and dark. Then
// what was reached for: a stopped machine, never.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { openApp, threadRow } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

const home = process.env.SUPEREGO_HOME
const farm = process.env.SUPEREGO_SHOWCASE_PROJECT
const steer = (name, text) => text === undefined ? rmSync(join(home, 'cloud', name), { force: true }) : writeFileSync(join(home, 'cloud', name), text)
const PROMPT = threads[0].prompt

await openApp({ name: 'cloud-real', timeout: 470_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 760)
  await t.lights()
  const both = async (name) => { await t.settled(); for (const theme of ['light', 'dark']) { await t.theme(theme); await t.shot(`${name}-${theme}`) } }
  const row = `document.querySelector('.job-row, .job-ask')`
  const says = (words, what, ms) => until(`${row}?.textContent.includes(${JSON.stringify(words)})`, what ?? words, ms)
  const list = (machine = 'local', params = {}) => run(`window.superego.call('${machine}', 'thread.list', ${JSON.stringify(params)})`)
  const machines = () => run(`window.superego.machines()`)
  const end = () => run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight }); 1`)
  const press = (words, within = '') => t.click(`${within} button`.trim(), words)
  const threadOn = async (machine) => (await machines()).find((m) => m.id === machine)

  const project = await t.call('action.run', { id: 'project.create', params: { path: farm, name: 'Hamster Farm', icon: '🐹' } })
  await until(`window.superego.call('local', 'place.list', { cwd: ${JSON.stringify(farm)} }).then((l) => l.length === 1)`, 'the place offered')

  /** Pick New cloud VM in the project's draft, and start with `prompt`. */
  const startOne = async (prompt, shoot) => {
    await until(`Boolean(document.querySelector('.psb [data-project="${project.id}"]'))`, 'the project')
    await run(`document.querySelector('.psb [data-project="${project.id}"]').click()`)
    await until(`Boolean(document.querySelector('.thread-draft [aria-label="Machine"]'))`, 'its draft')
    await t.mouse('.thread-draft [aria-label="Machine"]')
    await until(`document.querySelector('.machine-menu')?.textContent.includes('New cloud VM')`, 'New cloud VM')
    if (shoot) await both('menu')
    // Opened by a press, it takes no click until it has come up.
    await t.settled()
    await run(`[...document.querySelectorAll('.machine-menu .superego-menu__item')].find((i) => i.textContent.startsWith('New cloud VM')).setAttribute('data-shot', ''); 1`)
    await t.mouse('[data-shot]')
    await until(`document.querySelector('.thread-draft__where')?.textContent === 'main as it is on this computer'`, 'what it starts from')
    await t.type('.thread-draft textarea', prompt)
    if (shoot) await both('picked')
    await run(`document.querySelector('.thread-draft textarea').focus(); 1`)
    t.key('Enter', [])
  }
  /** Write in the thread shown. */
  const write = async (words) => {
    await until(`Boolean(document.querySelector('.dock .composer textarea'))`, 'the composer')
    await t.type('.dock .composer textarea', words)
    await run(`document.querySelector('.dock .composer textarea').focus(); 1`)
    t.key('Enter', [])
  }

  // ── Starting ────────────────────────────────────────────────────────────────────────────────────────────────────
  steer('hold', '')
  await startOne(PROMPT, true)
  await says('Running .agents/setup')
  await until(`Boolean(document.querySelector('.held-message'))`, 'its first message, waiting')
  await press('Show log', '.job-row')
  await until(`document.querySelector('.job-row__log')?.textContent.includes('Packages: +214')`, 'its log')
  await both('starting')
  await write('And say so in the README.')
  await until(`document.querySelectorAll('.held-message').length === 2`, 'what was written meanwhile, waiting')
  await both('starting-held')
  steer('hold')
  // It becomes the thread on its VM, shown where the start was, both messages there once.
  await until(`window.superego.machines().then((l) => l.some((m) => m.owner === 'vms' && m.state === 'connected'))`, 'its machine linked', 60_000)
  const vm = (await machines()).find((m) => m.owner === 'vms').id
  await until(`!${row} && document.querySelectorAll('.transcript .msg').length >= 2 && !document.querySelector('.held-message')`, 'the thread itself', 60_000)
  await until(`window.superego.call('${vm}', 'thread.list', {}).then((l) => ['done', 'idle'].includes(l[0]?.status.state))`, 'answered', 120_000)
  const thread = (await list(vm))[0]
  const users = `[...document.querySelectorAll('.transcript .msg')].filter((m) => m.textContent.includes('And say so in the README.')).length`
  await until(`${users} === 1`, 'the second message, once')
  await until(`document.querySelector('.titlebar__crumb')?.textContent.includes('Hamster Farm')`, 'its project, this computer’s')
  const left = await list()
  await t.check(() => !left.some((x) => x.id.startsWith('start.') && !x.movedTo), 'no start left behind')
  // A thread like any there: on the default profile, not the project's conversation's; what its extension knows of the VM, said.
  await t.check(() => thread.profile?.name !== 'lead', `not Lead: ${JSON.stringify(thread.profile)}`)
  await until(`document.querySelector('.vms-setup')?.textContent === '.agents/setup exited 1'`, 'the line of the extension that owns it')
  await end()
  await both('thread')

  // ── Asleep, and waking ──────────────────────────────────────────────────────────────────────────────────────────
  const sleep = async () => {
    await t.call('action.run', { id: 'vms.sleep', params: { machine: vm } })
    await until(`window.superego.machines().then((l) => l.find((m) => m.id === '${vm}')?.state === 'asleep')`, 'asleep')
  }
  await sleep()
  await until(`document.querySelector('.titlebar__crumb')?.textContent.includes('asleep')`, 'said to be asleep')
  await until(`document.querySelectorAll('.transcript .msg').length >= 2`, 'readable from its copy')
  await end()
  await both('asleep')

  // A pane picked there: listed as awake; it can't be woken, said in the pane's place; woken from there, and it opens once.
  await t.mouse('.thread__panes')
  await until(`document.querySelector('.pane-open-menu')?.textContent.includes('Terminal')`, 'its panes, asleep')
  await both('panes-menu')
  await t.check(async () => (await threadOn(vm)).state === 'asleep', 'asleep still, its menu open')
  steer('fail', 'Cubicle has no room for this size right now.')
  await t.click('.pane-open-menu .superego-menu__item', 'Terminal')
  await until(`document.querySelector('.pane-asleep [role="alert"]')?.textContent.includes('no room for this size')`, 'why it wasn’t woken', 30_000)
  await both('panes-failed')
  steer('fail')
  await press('Wake', '.pane-asleep')
  await until(`document.querySelector('.pane-asleep')?.textContent === 'Waking…'`, 'waking for it')
  await both('panes-waking')
  await until(`Boolean(document.querySelector('.terminal-pane__screen canvas')) && !document.querySelector('.pane-asleep')`, 'the terminal', 60_000)
  await t.check(`document.querySelectorAll('.panes > [data-column]:not([data-column="thread"])').length === 1`, 'one pane')
  await t.check(async () => (await list(vm))[0].panes.length === 1, 'one there')
  await until(`Boolean(document.activeElement?.closest('[data-column]:not([data-column="thread"])')?.querySelector('.terminal-pane__screen'))`, 'the keyboard in it')
  await both('panes-opened')
  await run(`document.querySelector('.panes__close').click(); 1`)
  await until(`!document.querySelector('.panes__close')`, 'closed')
  await sleep()
  await until(`document.querySelector('.titlebar__crumb')?.textContent.includes('asleep')`, 'asleep again')
  await write('Can it refuse a clock set back?')
  await says('Waking the VM')
  await end()
  await both('waking')
  await until(`!${row} && !document.querySelector('.held-message') && [...document.querySelectorAll('.transcript .msg')].filter((m) => m.textContent.includes('Can it refuse a clock set back?')).length === 1`, 'sent once it was up, once', 60_000)
  await until(`window.superego.call('${vm}', 'thread.list', {}).then((l) => ['done', 'idle', 'error'].includes(l[0]?.status.state))`, 'that answered', 60_000)

  // ── Kept open, here and in a browser, through sleep, wake and this computer's daemon restarting ─────────────────
  const title = (await list(vm))[0].title
  await t.call('settings.set', { key: 'web.port', value: 20000 + Math.floor(Math.random() * 20000) })
  await t.call('settings.set', { key: 'web.access', value: 'local' })
  const { link } = await until(`window.superego.call('local', 'web.pair', {}).catch(() => undefined)`, 'a pairing link')
  const web = new BrowserWindow({ show: false, width: 1100, height: 760, webPreferences: { sandbox: true, contextIsolation: true, partition: 'cloud-real', backgroundThrottling: false } })
  const browser = t.on(() => web.webContents, 'browser')
  await web.loadURL(link)
  await browser.until(`Boolean(${threadRow(title)})`, 'the thread listed', 30_000)
  await browser.run(`${threadRow(title)}.click()`)
  const both2 = [['the app', t], ['the browser', browser]]
  const MESSAGES = `document.querySelectorAll('.transcript .msg')`
  // From here each page counts its messages at every change: a transcript let go of, or drawn again from nothing, is seen.
  for (const [who, page] of both2) {
    await page.until(`${MESSAGES}.length >= 5`, `the transcript in ${who}`)
    await page.run(`window.fewest = ${MESSAGES}.length; new MutationObserver(() => { window.fewest = Math.min(window.fewest, ${MESSAGES}.length) }).observe(document.body, { childList: true, subtree: true }); 1`)
  }
  const held = async (when) => {
    for (const [who, page] of both2) await page.check(async () => (await page.run(`window.fewest`)) >= 5, `the transcript stayed in ${who} ${when}`)
  }
  /** Written in one of them: there once in each, with its answer. */
  const said = async (page, words, when) => {
    await page.until(`document.querySelector('.dock .composer textarea')?.disabled === false`, `the composer ${when}`, 30_000)
    await page.type('.dock .composer textarea', words)
    await page.run(`document.querySelector('.dock .composer textarea').focus(); 1`)
    page.key('Enter', [])
    const its = `[...${MESSAGES}].filter((m) => m.textContent.includes(${JSON.stringify(words)}))`
    for (const [who, to] of both2) {
      await to.until(`${its}.length === 1 && !document.querySelector('.held-message') && ${its}[0].compareDocumentPosition([...${MESSAGES}].at(-1)) & Node.DOCUMENT_POSITION_FOLLOWING`, `“${words}” and its answer in ${who}, ${when}`, 60_000)
    }
    await until(`window.superego.call('${vm}', 'thread.list', {}).then((l) => ['done', 'idle', 'error'].includes(l[0]?.status.state))`, 'answered', 60_000)
    for (const [who, to] of both2) await to.check(`${its}.length === 1`, `“${words}” once in ${who}, ${when}`)
    await held(when)
  }
  const stands = async (state) => { for (const [who, page] of both2) await page.until(`window.superego.machines().then((l) => l.find((m) => m.id === '${vm}')?.state === '${state}')`, `${state} in ${who}`, 30_000) }
  /** This computer's daemon, stopped and started again, both windows back on it. */
  const restart = async () => {
    const { pid, build } = JSON.parse(readFileSync(join(home, 'daemon.owner'), 'utf8'))
    await t.call('daemon.restart', { build, interrupt: true })
    await until(() => { try { return JSON.parse(readFileSync(join(home, 'daemon.owner'), 'utf8')).pid !== pid } catch { return false } }, 'another daemon', 60_000)
    for (const [who, page] of both2) await page.until(`window.superego.machines().then((l) => l[0].state === 'connected')`, `${who} on it`, 60_000)
  }
  const vmRuns = () => existsSync(join(home, 'vms', JSON.parse(readFileSync(join(home, 'cloud', 'names.json'), 'utf8'))[vm].name, 'running'))

  // A terminal there, in the browser: through this computer's daemon.
  await t.call('pane.open', { thread: thread.id, kind: 'terminal' }, vm)
  const screen = `[...document.querySelectorAll('.terminal-pane__screen')].map((s) => s.text?.() ?? '').join('')`
  await browser.until(`Boolean(document.querySelector('.terminal-pane__screen canvas')) && ${screen}.length > 0`, 'its terminal in the browser', 30_000)
  const typed = (words) => browser.run(`(() => {
    const to = document.querySelector('.terminal-pane__screen')
    for (const key of [...${JSON.stringify(words)}, 'Enter']) to.dispatchEvent(new KeyboardEvent('keydown', { key, code: key === 'Enter' ? key : /[a-z]/i.test(key) ? 'Key' + key.toUpperCase() : '', bubbles: true, cancelable: true }))
  })()`)
  await typed('echo "VM-$((40+2))"')
  await browser.until(`${screen}.includes('VM-42')`, 'what it printed')
  await browser.shot('browser-terminal')

  await sleep()
  await stands('asleep')
  await held('asleep')
  await browser.shot('browser-asleep')
  await said(browser, 'Name the wheels', 'woken from the browser')
  await browser.until(`Boolean(document.querySelector('.terminal-pane__screen canvas')) && ${screen}.length > 0`, 'its terminal back', 30_000)
  await sleep()
  await stands('asleep')
  await restart()
  await stands('asleep')
  await t.check(() => !vmRuns(), 'the VM left asleep by the restart')
  await held('over a restart, asleep')
  await said(t, 'Count the laps', 'woken after a restart')
  await restart()
  await stands('connected')
  await held('over a restart, up')
  await said(browser, 'Weigh the seeds', 'after a restart, up')
  await browser.shot('browser-after')
  web.destroy()

  // ── One that can't be started, then run here; one whose model isn't there, then cancelled ───────────────────────
  steer('fail', 'Cubicle has no room for this size right now.')
  await startOne('Tidy the sprite sheet')
  await says('no room for this size', undefined, 60_000)
  await both('start-failed')
  steer('hold', '')
  steer('fail')
  await press('Try again', '.job-row')
  await says('Running .agents/setup')
  await run(`document.querySelector('.thread__archive').click(); 1`)
  await until(`[...document.querySelectorAll('button')].some((b) => b.textContent === 'Keep starting')`, 'whether to stop starting it')
  await both('cancel')
  await t.click('button', 'Stop')
  await until(`document.querySelector('.thread-draft textarea')?.value === 'Tidy the sprite sheet'`, 'cancelled: its message back in the draft', 30_000)
  steer('hold')
  await until(`window.superego.call('local', 'thread.list', { archived: true }).then((l) => !l.some((x) => x.id.startsWith('start.')))`, 'the start forgotten')
  await both('cancelled')
  await t.type('.thread-draft textarea', '')

  const asked = await t.call('thread.start', { cwd: farm, place: 'vms', prompt: 'Import a beta save', model: 'anthropic/claude-opus-5-6', requestId: 'look-1' })
  await until(`Boolean(${threadRow('Import a beta save')})`, 'the start listed')
  await run(`${threadRow('Import a beta save')}.click()`)
  await says('Which model instead?', undefined, 60_000)
  await both('model-missing')
  await t.call('thread.archive', { thread: asked.id })
  await until(`document.querySelector('.thread-draft textarea')?.value === 'Import a beta save'`, 'cancelled: back in its draft', 30_000)
  await t.type('.thread-draft textarea', '')

  // ── Archiving ───────────────────────────────────────────────────────────────────────────────────────────────────
  const back = async () => { await run(`${threadRow(title)}.click()`); await until(`document.querySelectorAll('.transcript .msg').length >= 2 && Boolean(document.querySelector('.dock .composer textarea'))`, 'the thread') }
  await back()
  await run(`document.querySelector('.thread__archive').click(); 1`)
  await until(`Boolean(document.querySelector('.job-dialog'))`, 'what to do with the files', 60_000)
  await both('archive-ask')
  steer('hold', '')
  await press('Commit and archive', '.job-dialog')
  await says('Bringing')
  await end()
  await both('archiving')
  steer('fail', 'the disk is full')
  steer('hold')
  await says('Not archived')
  await t.check(`document.querySelector('.terminal-pane__problem')?.textContent === 'Archiving…'`, 'its terminal hung up on meanwhile')
  await end()
  await both('archive-failed')
  steer('fail')
  // Written to, it goes on; then asleep, and archived from there.
  await write('One more thing')
  await until(`!${row} && !document.querySelector('.held-message') && [...document.querySelectorAll('.transcript .msg')].filter((m) => m.textContent.includes('One more thing')).length === 1`, 'kept working, and sent', 60_000)
  // Its terminal, hung up on as the archive began, is back by itself.
  await until(`Boolean(document.querySelector('.terminal-pane__screen canvas')) && !document.querySelector('.terminal-pane__problem') && [...document.querySelectorAll('.terminal-pane__screen')].some((s) => s.text?.().length > 0)`, 'its terminal back', 30_000)
  await until(`window.superego.call('${vm}', 'thread.list', {}).then((l) => ['done', 'idle', 'error'].includes(l[0]?.status.state))`, 'that answered', 60_000)
  await run(`document.querySelector('.thread__archive').click(); 1`)
  // Asked about files again, if that changed any.
  await until(async () => {
    if (!(await threadOn(vm))) return true
    await run(`[...document.querySelectorAll('.job-dialog button')].find((b) => b.textContent === 'Commit and archive')?.click(); 1`)
    return false
  }, 'archived, its machine gone', 90_000)
  const keptId = (await list('local', { archived: true })).find((x) => x.id.startsWith('kept.'))?.id
  await t.check(() => Boolean(keptId), 'its conversation kept here')
  await until(`${row}?.textContent.includes('is on this computer') && ${row}?.textContent.includes('The VM is deleted')`, 'how it ended')
  await end()
  await both('archived')
  // The start it once was isn't back in the list, nor in a window opened since.
  const starts = `[...document.querySelectorAll('.app__sidebar .psb-other__title')].filter((el) => el.textContent === ${JSON.stringify(title)}).length`
  await t.check(`${starts} === 0`, 'its start listed again')
  await run(`location.reload()`).catch(() => {})
  await until(`Boolean(document.querySelector('.psb [data-project="${project.id}"]')) && ${row}?.textContent.includes('is on this computer')`, 'the window again', 30_000)
  await t.settled()
  await t.check(`${starts} === 0`, 'its start listed after a reload')
  await t.click('button', 'Continue in new thread')
  await until(`document.querySelector('.thread-draft textarea')?.value.length > 0`, 'a draft that goes on from it')
  await until(`document.querySelector('.thread-draft__where')?.textContent.includes('· from ')`, 'the branch it starts from')
  await both('continued')
  await t.type('.thread-draft textarea', '')

  // ── Keeping one ─────────────────────────────────────────────────────────────────────────────────────────────────
  await startOne('Balance the shop prices')
  await until(`window.superego.machines().then((l) => l.some((m) => m.owner === 'vms' && m.state === 'connected' && !m.thread?.startsWith('start.')))`, 'another VM', 90_000)
  const second = (await machines()).find((m) => m.owner === 'vms').id
  await until(`window.superego.call('${second}', 'thread.list', {}).then((l) => ['done', 'idle', 'error'].includes(l[0]?.status.state))`, 'answered', 60_000)
  // Started over while it sleeps: woken for it, and the VM is the new thread's.
  await t.call('action.run', { id: 'vms.sleep', params: { machine: second } })
  await until(`document.querySelector('.titlebar__crumb')?.textContent.includes('asleep')`, 'asleep')
  const was = (await threadOn(second)).thread
  await write('/clear Paint the cages')
  await says('Waking the VM')
  await until(`window.superego.machines().then((l) => { const m = l.find((m) => m.id === '${second}'); return m.state === 'connected' && m.thread !== '${was}' })`, 'started over, the VM with it', 60_000)
  await until(`document.querySelector('.thread__title')?.textContent === 'Paint the cages' && [...document.querySelectorAll('.transcript .msg')].some((m) => m.textContent.includes('Paint the cages'))`, 'the new thread', 30_000)
  await until(`window.superego.call('${second}', 'thread.list', {}).then((l) => ['done', 'idle', 'error'].includes(l[0]?.status.state))`, 'that answered', 60_000)
  const name2 = (await list(second))[0].title
  await until(`Boolean(${threadRow(name2)})`, 'it listed')
  await run(`${threadRow(name2)}.setAttribute('data-shot', '')`)
  await t.mouse('[data-shot]', { button: 'right' })
  await until(`document.querySelector('.psb-thread-menu')?.textContent.includes('Keep this VM…')`, 'Keep this VM…')
  await t.click('.psb-thread-menu .superego-menu__item', 'Keep this VM…')
  await until(`Boolean(document.querySelector('.superego-prompt input'))`, 'its name')
  await t.type('.superego-prompt input', 'hetzner')
  await both('keep')
  await t.click('.superego-prompt button', 'Keep')
  await until(`window.superego.machines().then((l) => { const m = l.find((m) => m.id === '${second}'); return m.label === 'hetzner' && !m.thread && m.colour })`, 'kept')
  const now = await threadOn(second)
  await t.check(() => !now.thread, 'it belongs to no thread')
  await until(`document.querySelector('.titlebar__crumb')?.textContent.includes('hetzner')`, 'named in the title bar')
  await both('kept')

  const reached = readFileSync(join(home, 'cloud', 'ssh.log'), 'utf8').trim().split('\n')
  await t.check(() => reached.some((line) => line.startsWith('running')) && !reached.some((line) => line.startsWith('STOPPED')), `nothing reached for a stopped machine: ${reached.filter((line) => line.startsWith('STOPPED')).length} of ${reached.length} did`)
})
