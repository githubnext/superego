// Clip 1, "Lead + lanes" (10s): Harbor's conversation, a Lead; "Add dark mode and fix the login bug" typed and sent; the
// board opens beside it; a lane for each branches off main, at work; each goes green as its tests pass; the lead lands
// both on main and clears the board. Fades into its first frame.
import { clip } from './clip.mjs'
import { REQUEST } from './1-lead.turns.mjs'

await clip({ name: '1-lead', fade: 0.6, replaySpeed: 400, }, async (c) => {
  const { t, keys, scene } = c
  const { until, run } = t
  const harbor = scene.projects.harbor
  const lead = await t.call('thread.start', { cwd: scene.shown.cwd, profile: 'lead', conversation: true })
  await run(`document.querySelector('.psb-row[data-project="${harbor.id}"]').click()`)
  await until(`document.querySelector('.app__titlebar .thread__title')?.textContent === 'Harbor' && !document.querySelector('.transcript .msg')`, "Harbor's conversation, empty")
  await until(`Boolean(document.querySelector('.composer [contenteditable], .composer textarea'))`, 'the composer')
  await run(`(document.querySelector('.composer [contenteditable]') ?? document.querySelector('.composer textarea')).focus()`)
  const lanes = (...titles) => `window.superego.call('local', 'thread.list', {}).then((l) => ${JSON.stringify(titles)}.map((title) => l.find((t) => t.title === title)?.status.state))`
  const both = (want) => `${lanes('Dark mode', 'Login bug')}.then((s) => s.every((x) => ${JSON.stringify(want)}.includes(x)))`
  const leadState = `window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === ${JSON.stringify(lead.id)})?.status.state)`

  const r = await c.record()
  // 0–2s: the request typed and sent.
  await r.at(0.3)
  await keys.type(REQUEST, 0.04)
  await r.at(1.9)
  await keys.press('Enter', [], { show: false })
  // 2–4s: the board beside it, a lane each branching off main, at work.
  await until(`Boolean(document.querySelector('.lead-board'))`, 'the board', 3_000)
  await until(both(['working']), 'both lanes at work', 3_000)
  // 3.5–5.5s: each goes green as its tests pass. How long a lane takes to wind up after varies run to run: by the time
  // the clip wants it green, the rest of the wait is skipped.
  const by = async (seconds, check, label) => {
    await r.at(seconds)
    if (!await run(check)) await r.skip(label, () => until(check, label, 15_000), { blend: 0.2 })
  }
  await r.at(3.4)
  c.gate('dark')
  await r.at(3.9)
  c.gate('login')
  await by(4.6, `${lanes('Dark mode')}.then(([s]) => s !== 'working')`, 'dark mode done')
  await by(5.3, both(['done', 'idle']), 'both done')
  // Their reports batched (5s), the lead lands both: skipped to the lead at its tests on main, both landed.
  await r.at(5.9)
  await r.skip('the reports and landing', () => until(`(document.querySelector('.lead-board__now')?.textContent ?? '').includes('main') && document.querySelectorAll('.lead-board__mark--landed').length === 2`, 'both landed, the lead at its tests on main', 30_000), { blend: 0.3 })
  // 7–8s: its tests pass; it archives both, clears the board and says so.
  await r.at(6.8)
  c.gate('main')
  await by(7.8, `${leadState}.then((s) => s !== 'working' && !document.querySelector('.lead-board__row'))`, 'the lead done, the board clear')
  await r.stop(10.0)
})
