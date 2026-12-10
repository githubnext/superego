// The example clip (~7s), kept small so the kit stays working: a new thread opened from the sidebar, a question typed
// and sent, the scripted answer streaming in, held.
import { clip } from './clip.mjs'
import { pointer } from './pointer.mjs'
import { ASK } from './example.turns.mjs'
import { threadRow } from '../harness.mjs'

await clip({ name: 'example', replaySpeed: 60 }, async (c) => {
  const { t, keys, scene } = c
  const { until, run } = t
  // Set up before the recording: a thread not started yet, listed beside the seed's.
  await t.call('thread.start', { cwd: scene.shown.cwd, title: 'About greet' })
  await until(`Boolean(${threadRow('About greet')})`, 'the new thread listed')
  const row = await run(`(() => { const r = ${threadRow('About greet')}.getBoundingClientRect(); return { x: r.x + 60, y: r.y + r.height / 2 } })()`)
  const p = await pointer(t, { x: row.x + 500, y: row.y + 300 })

  const r = await c.record()
  const beat = (s) => r.at(r.now() + s)
  await beat(0.6)
  await p.to(row.x, row.y, 0.8)
  await p.down(); await p.up()
  await until(`document.querySelector('.app__titlebar .thread__title')?.textContent === 'About greet'`, 'the thread open', 3_000)
  await p.hide()
  await run(`(document.querySelector('.composer [contenteditable]') ?? document.querySelector('.composer textarea')).focus()`)
  await beat(0.4)
  await keys.type(ASK, 0.04)
  await beat(0.4)
  await keys.press('Enter')
  await until(`(document.querySelector('.transcript')?.textContent ?? '').includes('checks just that')`, 'the answer in', 15_000)
  await beat(1.5)
  await keys.hidden()
  await r.stop(r.now() + 1.5)
})
