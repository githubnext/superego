// Clip 1, "Lead + lanes" (~9s): Harbor's conversation, a Lead; "Add dark mode and fix the login bug" typed and sent; the
// board opens beside it; a lane for each branches off main, at work; each goes green as its tests pass; the lead lands
// both on main and the board clears. Fades into its first frame.
import { createRequire } from 'node:module'
import { clip } from './clip.mjs'
const require = createRequire(import.meta.url)
import { REQUEST } from './1-lead.turns.mjs'

await clip({ name: '1-lead', fade: 0.6, replaySpeed: 400, loop: false }, async (c) => {
  const { t, keys, scene } = c
  const { until, run } = t
  const harbor = scene.projects.harbor
  const dev = harbor.paths?.[0] ?? scene.shown.cwd
  const lead = await t.call('thread.start', { cwd: scene.shown.cwd, profile: 'lead', conversation: true })
  await run(`document.querySelector('.psb-row[data-project="${harbor.id}"]').click()`)
  await until(`document.querySelector('.app__titlebar .thread__title')?.textContent === 'Harbor' && !document.querySelector('.transcript .msg')`, "Harbor's conversation, empty")
  await until(`Boolean(document.querySelector('.composer [contenteditable], .composer textarea'))`, 'the composer')
  await run(`(document.querySelector('.composer [contenteditable]') ?? document.querySelector('.composer textarea')).focus()`)
  const state = (title) => `window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.title === ${JSON.stringify(title)})?.status.state)`
  const r = await c.record()
  const log = (what) => console.log(`T ${r.now().toFixed(2)} ${what}`)
  await r.at(0.4)
  await keys.type(REQUEST, 0.04)
  await r.at(2.2)
  await keys.press('Enter')
  await until(`Boolean(document.querySelector('.lead-board'))`, 'the board', 10_000); log('board')
  await until(`${state('Dark mode')}.then((s) => s === 'working')`, 'dark working', 10_000); log('dark working')
  await until(`${state('Login bug')}.then((s) => s === 'working')`, 'login working', 10_000); log('login working')
  await t.shot('1-working')
  await r.at(5.0)
  c.gate('dark')
  await until(`${state('Dark mode')}.then((s) => s === 'done' || s === 'idle')`, 'dark done', 10_000); log('dark done')
  c.gate('login')
  await until(`${state('Login bug')}.then((s) => s === 'done' || s === 'idle')`, 'login done', 10_000); log('login done')
  await t.shot('1-green')
  await r.skip('reports', () => until(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === ${JSON.stringify(lead.id)})?.status.state === 'working')`, 'the lead woken', 30_000))
  log('lead woken')
  await until(`document.querySelector('.transcript')?.textContent.includes('npm test')`, 'the tests on main', 20_000); log('main tests')
  await new Promise((resolve) => setTimeout(resolve, 1500))
  await t.shot('1-landed')
  console.log(require('node:child_process').execFileSync('git', ['log', '--oneline', '--graph', '-8'], { cwd: scene.shown.cwd, encoding: 'utf8' }))
  c.gate('main')
  await until(`window.superego.call('local', 'thread.list', {}).then((l) => !l.some((t) => t.title === 'Dark mode' || t.title === 'Login bug'))`, 'lanes archived', 20_000); log('archived')
  await new Promise((resolve) => setTimeout(resolve, 1500))
  await t.shot('1-archived')
  await r.stop(r.now() + 1.5)
  await t.shot('1-end')
})
