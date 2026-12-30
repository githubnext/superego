// A project's decisions where they turn up (run by `test/look.sh <dir> decisions`): a lane's thread, a decision between
// its tasks, a card of its own (`decisions-lane`); Lead's board, its Direction section (`decisions-board`), folded (`decisions-folded`), and the lead's
// thread beside it (`decisions-thread`); one on the board pointed at with Change… (`decisions-change`) and, sent, folded
// under what stands (`decisions-changed`); then the board's menu, the board cleared from it, its decisions opened, and
// Clear decisions… asked and done (`decisions-menu`, `-cleared`, `-cleared-open`, `-clear`, `-clear-which`, `-retired`). Light and dark, into $SUPEREGO_SHOWCASE_OUT. With SUPEREGO_MOCKUP (the
// mockup's path), those it has are also put beside it (`beside-…`). The turns are test/showcase/decisions.mjs's.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { openApp } from './harness.mjs'
import { before, BRIEF, FIRST, REQUEST } from './showcase/decisions.mjs'

const project = process.env.SUPEREGO_SHOWCASE_PROJECT
const out = process.env.SUPEREGO_SHOWCASE_OUT
const mockup = process.env.SUPEREGO_MOCKUP
const MACHINE = '00000000-0000-4000-8000-000000000001'
const pause = (ms) => new Promise((r) => setTimeout(r, ms))

// The project named by its own file, so its records can be there before the app is.
mkdirSync(join(project, '.superego'), { recursive: true })
writeFileSync(join(project, '.superego', 'project.json'), JSON.stringify({ id: 'superego', name: 'Superego' }))
const kept = join(process.env.SUPEREGO_HOME, 'extensions', 'decisions')
mkdirSync(kept, { recursive: true })
writeFileSync(join(kept, 'superego.json'), JSON.stringify({ version: 1, truth: { rev: 8, last: 8, decisions: before(Date.now(), MACHINE), prepared: {} }, told: [] }))
writeFileSync(join(process.env.SUPEREGO_HOME, 'machine-id'), `${MACHINE}\n`)

/** `name`'s shot beside the mockup's element `selector`, after `script` ran in it. */
async function beside(name, theme, selector, script = '') {
  if (!mockup || !existsSync(mockup)) return
  const win = new BrowserWindow({ show: false, width: 1200, height: 1000, webPreferences: { offscreen: true } })
  await win.loadFile(mockup)
  await win.webContents.executeJavaScript(`document.documentElement.dataset.t = ${JSON.stringify(theme)}; ${script}; document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'start' })`)
  await pause(400)
  const rect = await win.webContents.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(Math.min(r.height, innerHeight - r.y)) } })()`)
  const mock = (await win.webContents.capturePage(rect)).toDataURL()
  const app = `data:image/png;base64,${readFileSync(join(out, `${name}-${theme}.png`)).toString('base64')}`
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent('<body style="margin:0;display:flex;gap:24px;align-items:flex-start;padding:16px;background:#888"></body>')}`)
  await win.webContents.executeJavaScript(`Promise.all([${JSON.stringify(mock)}, ${JSON.stringify(app)}].map((src) => { const i = new Image(); i.src = src; i.style.cssText = 'width:560px'; document.body.append(i); return i.decode() })).then(() => 1)`)
  await pause(300)
  const height = await win.webContents.executeJavaScript('document.body.scrollHeight')
  win.setContentSize(1200, Math.min(1400, height))
  await pause(300)
  writeFileSync(join(out, `beside-${name}-${theme}.png`), (await win.webContents.capturePage()).toPNG())
  win.destroy()
}

await openApp({ name: 'decisions', timeout: 300_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1440, 900)
  await t.call('action.run', { id: 'project.create', params: { path: project } })
  const quiet = (id) => until(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((x) => x.id === ${JSON.stringify(id)})?.status.state !== 'working')`, `${id} at rest`, 60_000)
  const both = async (name, of, mock) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await pause(250)
      await t.shot(`${name}-${theme}`, of)
      if (mock) await beside(name, theme, ...mock)
    }
  }
  const lead = await t.call('thread.start', { cwd: project, title: 'Cloud VMs', profile: 'lead' })
  await t.call('thread.send', { thread: lead.id, text: FIRST })
  await quiet(lead.id)
  const lane = await t.call('thread.start', { cwd: project, parent: lead.id, title: 'GitHub for VMs', prompt: BRIEF })
  await quiet(lane.id)
  await run(`[...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.textContent.includes('GitHub for VMs')).click()`)
  await until(`document.querySelectorAll('.transcript .decision').length === 2`, 'the lane’s two', 30_000)
  await run(`document.activeElement?.blur()`)
  await both('decisions-lane', `document.querySelector('.thread__scroll')`, ['.places .frame'])

  await t.call('thread.send', { thread: lead.id, text: REQUEST })
  await quiet(lead.id)
  await run(`document.querySelector('.psb-row[data-project]').click()`)
  await pause(500)
  await run(`[...document.querySelectorAll('.thread-draft button, .app__main button')].find((b) => b.textContent === 'Open')?.click()`)
  await t.call('action.run', { id: 'pane.open', params: { thread: lead.id, kind: 'lead-board' } })
  await until(`document.querySelectorAll('.lead-board .decisions-board .decision').length >= 7`, 'the board, its Direction', 30_000)
  // The section in view, at the board's foot.
  await run(`(() => { document.activeElement?.blur(); document.querySelector('.lead-board .decisions-board').scrollIntoView({ block: 'end' }) })()`)
  await both('decisions-board', `document.querySelector('.lead-board')`, ['.places > div:nth-child(2) .frame'])
  const fold = `document.querySelector('.lead-board .decisions-board h3 button')`
  await run(`${fold}.click()`)
  await until(`${fold}.getAttribute('aria-expanded') === 'false' && !document.querySelector('.lead-board .decision')`, 'Direction folded')
  await both('decisions-folded', `document.querySelector('.lead-board')`)
  await run(`(() => { ${fold}.click(); document.activeElement?.blur() })()`)
  // The whole window: the lead's thread, the decisions it was told of as cards, the board beside it.
  await both('decisions-thread')

  // One opened on the board, and changed from there (Change… starts the message), then folded under what stands.
  const row = (name) => `[...document.querySelectorAll('.lead-board .decision')].find((d) => d.querySelector('.decision__name')?.textContent === '${name}')`
  await run(`${row('D9')}.querySelector('summary').click()`)
  await until(`Boolean(${row('D9')}.querySelector('.decision__acts'))`, 'D9 opened')
  await run(`[...${row('D9')}.querySelectorAll('button')].find((b) => b.textContent === 'Change…').click()`)
  await until(`document.querySelector('.composer textarea').value === 'Do this instead: '`, 'the message started')
  await both('decisions-change')
  await run(`(() => { const box = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'Do this instead: pull requests come from me'); box.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await run(`document.querySelector('.composer__send').click()`)
  await until(`Boolean(document.querySelector('.lead-board .decisions-board .decisions-rows__more'))`, 'D9 changed', 30_000)
  await quiet(lead.id)
  await run(`document.querySelector('.lead-board .decisions-board .decisions-rows__more').click()`)
  await run(`(() => { document.activeElement?.blur(); document.querySelector('.lead-board .decisions-board').scrollIntoView({ block: 'end' }) })()`)
  await both('decisions-changed', `document.querySelector('.lead-board')`)

  // The board cleared from its menu: its decisions folded to a line, opened from it; then every one cleared, asked first.
  const pick = async (item) => {
    await run(`document.querySelector('.lead-board__more').click()`)
    await until(`document.querySelectorAll('[role="menuitem"]').length > 0`, 'the board’s menu')
    if (item) await run(`[...document.querySelectorAll('[role="menuitem"]')].find((e) => e.textContent === ${JSON.stringify(item)}).click()`)
  }
  await pick()
  await both('decisions-menu')
  await t.key('Escape', [])
  await until(`!document.querySelector('[role="menuitem"]')`, 'the menu closed')
  await pick('Clear board')
  await until(`Boolean(document.querySelector('.decisions-board__away'))`, 'the board cleared', 30_000)
  await both('decisions-cleared')
  await run(`document.querySelector('.decisions-board__away').click()`)
  await both('decisions-cleared-open')
  await pick('Clear decisions…')
  await until(`Boolean(document.querySelector('[role="alertdialog"]'))`, 'asked')
  await both('decisions-clear')
  await run(`document.querySelector('.decisions-clear summary').click()`)
  await both('decisions-clear-which')
  await run(`document.querySelector('[role="alertdialog"] .superego-alert__actions button:last-child').click()`)
  await until(`!document.querySelector('[role="alertdialog"]') && !document.querySelector('.decisions-board__away')`, 'none standing', 30_000)
  await both('decisions-retired')
  console.log(`decisions: done in ${out}`)
})
