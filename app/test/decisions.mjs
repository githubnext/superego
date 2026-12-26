// A project's decisions wherever they turn up (run by `test/look.sh <dir> decisions`), the mockup's states in the app: a
// lane's thread, a decision between its tasks (`decisions-lane`); the project's conversation with its lane's and the
// Decisions pane (`decisions-pane`), a row opened (`decisions-open`), one pointed at with Change… (`decisions-change`) and
// after it's sent (`decisions-changed`); the board, under the lane (`decisions-board`); the count on the project
// (`decisions-count`); Few (`decisions-few`); and a phone's: the count in its drawer, the pane it opens, and one pointed at
// from there (`decisions-phone-count`, `-pane`, `-chip`). Light and dark, into $SUPEREGO_SHOWCASE_OUT. With SUPEREGO_MOCKUP (the
// mockup's path), those it has are also put beside it (`beside-…`). The turns are test/showcase/decisions.mjs's.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { openApp } from './harness.mjs'
import { openPhone } from './phone.mjs'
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
  // The count on the project, before anything's looked at.
  await until(`Boolean(document.querySelector('.decisions-count'))`, 'the count')
  await both('decisions-count', `document.querySelector('.app__sidebar')`, ['.side'])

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
  await until(`Boolean(document.querySelector('.lead-board .decision'))`, 'the board, the lane’s under it', 30_000)
  await run(`document.activeElement?.blur()`)
  await both('decisions-board', `document.querySelector('.lead-board')`, ['.places > div:nth-child(2) .frame'])

  await t.call('action.run', { id: 'pane.open', params: { thread: lead.id, kind: 'decisions' } })
  await until(`document.querySelectorAll('.decisions-pane .decision').length >= 7`, 'the pane', 30_000)
  const board = (await t.call('thread.list', {})).find((x) => x.id === lead.id).panes.find((p) => p.kind === 'lead-board')
  if (board) await t.call('action.run', { id: 'pane.close', params: { thread: lead.id, pane: board.id } })
  await until(`!document.querySelector('.lead-board')`, 'the board closed')
  await run(`document.activeElement?.blur()`)
  await both('decisions-pane', undefined, ['#app'])
  const row = (name) => `[...document.querySelectorAll('.decisions-pane .decision')].find((d) => d.querySelector('.decision__name')?.textContent === '${name}')`
  for (const name of ['D10', 'D9']) await run(`${row(name)}.querySelector('summary').click()`)
  await until(`document.querySelectorAll('.decisions-pane .decision__acts').length === 2`, 'two opened')
  await both('decisions-open', `document.querySelector('.decisions-pane')`, ['.sheet.pane', `for (const id of ['D10', 'D9']) document.querySelector('#pane [data-id=' + id + ']').open = true`])

  await run(`[...${row('D9')}.querySelectorAll('button')].find((b) => b.textContent === 'Change…').click()`)
  await until(`document.querySelector('.composer textarea').value === 'Do this instead: '`, 'the message started')
  await both('decisions-change', undefined, ['#app', `document.querySelector('#pane [data-change=D9]').click()`])
  await run(`(() => { const box = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'Do this instead: pull requests come from me'); box.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await run(`document.querySelector('.composer__send').click()`)
  await until(`${row('D9')}?.className.includes('is-changed')`, 'D9 crossed out', 30_000)
  await quiet(lead.id)
  await run(`(() => { document.activeElement?.blur(); const s = document.querySelector('.thread__scroll'); s.scrollTop = s.scrollHeight })()`)
  await both('decisions-changed', undefined, ['#app', `document.querySelector('#pane [data-change=D9]').click(); document.querySelector('#box').value = 'Do this instead: pull requests come from me'; document.querySelector('#send').click()`])

  await run(`window.superego.call('app', 'app.settings.set', { key: 'decisions.show', value: 'few' })`)
  await until(`Boolean(document.querySelector('.decisions-rows__more'))`, 'the rest folded')
  await both('decisions-few')
  await run(`window.superego.call('app', 'app.settings.set', { key: 'decisions.show', value: 'balanced' })`)

  // A phone: the count in the drawer, tapped, opens the pane; a number there goes back to the conversation, its chip in the box.
  const { p, both: phone } = await openPhone(t)
  await p.run(`document.querySelector('.app__mobilebar button').click()`)
  await p.until(`Boolean(document.querySelector('.decisions-count'))`, 'the count in the drawer')
  await phone('decisions-phone-count')
  await p.run(`document.querySelector('.decisions-count').click()`)
  await p.until(`(() => { const r = ${row('D10')}?.getBoundingClientRect(); return Boolean(r && document.elementFromPoint(r.x + 40, r.y + 12)?.closest('.decision')) })()`, 'the pane in front on the phone', 30_000)
  await phone('decisions-phone-pane')
  await p.run(`${row('D10')}.querySelector('.decision__name').click()`)
  await p.until(`Boolean(document.querySelector('.composer-item')?.offsetParent)`, 'the chip in the message box', 30_000)
  await phone('decisions-phone-chip')
  console.log(`decisions: done in ${out}`)
})
