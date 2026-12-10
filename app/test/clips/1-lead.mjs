// Clip 1, "Lead + lanes" (~20s): Harbor's conversation, a Lead; "Add dark mode and fix the login bug" typed and sent; the
// board opens beside it; a lane for each branches off main, at work on their tests; Dark mode's own thread looked into
// (⌘[ back); each goes green as they pass; their reports in, the lead lands both on main, their checks on the board.
// Holds on the board, both landed.
import { clip } from './clip.mjs'
import { pointer } from './pointer.mjs'
import { REQUEST } from './1-lead.turns.mjs'

await clip({ name: '1-lead', replaySpeed: 250 }, async (c) => {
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
  const row = (title) => `[...document.querySelectorAll('.lead-board__row')].find((r) => r.querySelector('.lead-board__title')?.textContent === ${JSON.stringify(title)})`
  const p = await pointer(t, { x: 1100, y: 500 })

  const r = await c.record()
  const beat = (s) => r.at(r.now() + s)
  // The request typed and sent.
  await beat(1.0)
  await keys.type(REQUEST, 0.045)
  await beat(0.7)
  await keys.press('Enter', [], { show: false })
  // The board beside it, a lane each branching off main, at their tests.
  await until(`Boolean(document.querySelector('.lead-board'))`, 'the board', 10_000)
  await until(both(['working']), 'both lanes at work', 10_000)
  await beat(1.5)
  // A look into one: Dark mode's own thread, at its tests; and back.
  const title = await run(`(() => { const r = ${row('Dark mode')}.querySelector('.lead-board__title').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  await p.to(title.x, title.y, 0.9)
  await beat(0.3)
  await p.down(); await p.up()
  await until(`document.querySelector('.app__titlebar .thread__title')?.textContent === 'Dark mode'`, 'Dark mode shown', 3_000)
  await p.to(title.x - 380, title.y + 420, 0.7)
  await p.hide()
  await beat(2.3)
  await keys.press('[', ['mod'])
  await until(`Boolean(document.querySelector('.lead-board'))`, 'back on the board', 3_000)
  await beat(1.5)
  // Each goes green as its tests pass.
  c.gate('dark')
  await until(`${lanes('Dark mode')}.then(([s]) => s !== 'working')`, 'dark mode done', 15_000)
  await beat(1.2)
  c.gate('login')
  await until(both(['done', 'idle']), 'both done', 15_000)
  await beat(1.0)
  // Their reports in (batched for a few seconds), the lead lands both on main.
  await until(`document.querySelectorAll('.lead-board__mark--landed').length === 2`, 'both landed', 30_000)
  await until(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === ${JSON.stringify(lead.id)})?.status.state !== 'working')`, 'the lead done', 15_000)
  await beat(3.0)
  await r.stop(r.now() + 2)
})
