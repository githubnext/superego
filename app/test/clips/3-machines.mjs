// Clip 3, "Machines" (~9s): Harbor's threads at work on this computer, mbp and workbox; workbox's load test opened, its
// transcript live (its machine named), its findings streaming in; the window narrowed to a phone's width, the same
// threads in the drawer (⌃T), and widened back. Fades into its first frame.
import { clip } from './clip.mjs'
import { mirror, remoteThread, setThreads } from './machines.mjs'
import { pointer } from './pointer.mjs'
import { EMAILS, LOAD, PAYMENTS } from './3-machines.turns.mjs'

await clip({ name: '3-machines', replaySpeed: 90, fade: 0.6 }, async (c) => {
  const { t, keys, scene } = c
  const { until, run } = t
  const cwd = scene.shown.cwd
  const list = () => t.call('thread.list', {})
  // At work here: payments and emails, each in a step that lasts. The load test, here too, shown as workbox's.
  const started = {}
  for (const { title, prompt } of [PAYMENTS, EMAILS, LOAD]) {
    started[title] = await t.call('thread.start', { cwd, title })
    if (title === LOAD.title) mirror('workbox', 'wb-load', started[title].id)
    await t.call('thread.send', { thread: started[title].id, text: prompt })
  }
  // (The load test isn't in this computer's lists any more: it's workbox's.)
  await until(async () => (await list()).filter((thread) => [PAYMENTS.title, EMAILS.title].includes(thread.title) && thread.status.state === 'working').length === 2, 'both at work here', 30_000)
  await until(`Boolean(document.querySelector('.transcript'))`, 'a transcript')
  const root = (machine) => machine === 'mbp' ? '/Users/demo/dev/harbor' : '/home/demo/harbor'
  const there = (machine, list) => list.map((thread) => remoteThread({ root: root(machine), project: { id: scene.projects.harbor.id }, ...thread }))
  const working = { state: 'working' }
  setThreads('workbox', there('workbox', [
    { id: 'wb-load', title: LOAD.title, ago: 0, status: working },
    { id: 'wb-backup', title: 'Nightly backup check', ago: 0, status: working },
  ]))
  setThreads('mbp', there('mbp', [{ id: 'mbp-ipad', title: 'Check the iPad layout', ago: 0, status: working }]))
  const row = (title) => `[...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.querySelector('.psb-other__title')?.textContent === ${JSON.stringify(title)})`
  await until(`Boolean(${row('Nightly backup check')}) && document.querySelectorAll('.app__sidebar .psb-other').length > 0`, "workbox's threads listed")
  await until(`[...document.querySelectorAll('.app__sidebar .psb-other__title')].filter((el) => el.textContent === ${JSON.stringify(LOAD.title)}).length === 1`, 'the load test listed once, as workbox’s')
  await t.shot('3-start')
  t.win().setMinimumSize(300, 400)
  const at = await run(`(() => { const r = ${row(LOAD.title)}.getBoundingClientRect(); return { x: r.x + r.width * 0.4, y: r.y + r.height / 2 } })()`)
  const p = await pointer(t, { x: 760, y: 560 })
  // A window resized mid-frame draws what it hasn't laid out yet as the window's background: resized while the clip
  // stands still, the one dissolving into the other.
  const resize = (width) => r.skip(`the window to ${width}`, async () => {
    t.win().setContentSize(width, t.win().getContentSize()[1])
    await until(`Math.abs(innerWidth - ${width}) < 1`, `the window at ${width}`)
    await t.settled()
  }, { blend: 0.4 })
  const r = await c.record()
  // 0–2s: workbox's load test opened, its machine named.
  await r.at(0.4)
  await p.to(at.x, at.y, 0.6)
  await r.at(1.2)
  await p.down(); await p.up()
  await until(`document.querySelector('.app__titlebar .thread__title')?.textContent === ${JSON.stringify(LOAD.title)}`, 'the load test shown', 2_000)
  await p.hide()
  // 2–4s: its findings, streamed in live.
  await r.at(2.0)
  c.gate('load')
  await until(`(document.querySelector('.transcript')?.textContent ?? '').includes('An index on')`, 'its findings in', 6_000)
  await t.shot('3-live')
  // 4–7s: a phone's width; the drawer, the same threads; closed.
  await r.at(4.2)
  await resize(390)
  await r.at(5.0)
  await keys.press('t', ['ctrl'])
  await t.shot('3-drawer')
  await r.at(6.4)
  await keys.press('t', ['ctrl'])
  // 7–8s: widened back.
  await r.at(7.0)
  await resize(1440)
  await r.stop(9.0)
})
