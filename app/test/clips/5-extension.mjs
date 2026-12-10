// Clip 5, "Make it your own" (~20s): asked for a pomodoro timer, the agent makes it an extension of the user's own
// profile (the command line's scaffold, its pane written, loaded), and it opens live beside the thread, no restart;
// Start, and the ring counts down. Holds on it.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { clip } from './clip.mjs'
import { pointer } from './pointer.mjs'
import { ASK, YES } from './5-extension.turns.mjs'

await clip({ name: '5-extension', loop: false, replaySpeed: 300 }, async (c) => {
  const { t, keys } = c
  const { until, run } = t
  // The user's own profile, as it is before: empty, picked by new threads.
  const profile = join(process.env.SUPEREGO_HOME, 'profiles', 'default')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'profile.ts'), "import { defineProfile } from 'superego'\n\nexport default defineProfile({ description: 'Mine' })\n")
  // Its folder a project in the sidebar, where its thread is listed.
  const mine = await t.call('action.run', { id: 'project.create', params: { path: profile, name: 'My profile', icon: '🧩' } })
  const thread = await t.call('thread.start', { cwd: profile, title: 'Pomodoro timer' })
  await t.call('action.run', { id: 'project.update', params: { id: mine.id, conversation: thread.id } })
  if (thread.profile?.name !== 'default') t.fail(`the thread runs ${JSON.stringify(thread.profile)}, not your default profile`)
  await until(`Boolean(document.querySelector('.psb-row[data-project="${mine.id}"]'))`, 'the project listed')
  await run(`document.querySelector('.psb-row[data-project="${mine.id}"]').click()`)
  await until(`document.querySelector('.app__titlebar .thread__title')?.dataset.title === 'Pomodoro timer'`, 'its conversation shown')
  await run(`(document.querySelector('.composer [contenteditable]') ?? document.querySelector('.composer textarea')).focus()`)
  const p = await pointer(t, { x: 1000, y: 600 })

  const r = await c.record()
  const beat = (s) => r.at(r.now() + s)
  await beat(0.8)
  await keys.type(ASK, 0.03)
  await beat(0.6)
  await keys.press('Enter', [], { show: false })
  await until(`(document.querySelector('.transcript')?.textContent ?? '').includes('Shall I open it')`, 'it asks to open it', 30_000)
  await until(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === ${JSON.stringify(thread.id)})?.status.state !== 'working')`, 'its turn done')
  // A look at what it did: its steps opened, the pane's code.
  await beat(0.6)
  const steps = await run(`(() => { const s = document.querySelector('.transcript details summary'); const r = s.getBoundingClientRect(); return { x: r.x + 120, y: r.y + r.height / 2 } })()`)
  await p.to(steps.x, steps.y, 0.9)
  await beat(0.3)
  await p.down(); await p.up()
  await beat(1.2)
  // And the file it wrote, opened.
  const wrote = await run(`(() => { const row = [...document.querySelectorAll('.transcript summary.row')].find((el) => el.textContent.includes('pomodoro/ui.tsx') && el.textContent.includes('lines')); const r = row.getBoundingClientRect(); return { x: r.x + 90, y: r.y + r.height / 2 } })()`)
  await p.to(wrote.x, wrote.y, 0.7)
  await beat(0.3)
  await p.down(); await p.up()
  await t.settled()
  await beat(2.6)
  await p.hide()
  await run(`(document.querySelector('.composer [contenteditable]') ?? document.querySelector('.composer textarea')).focus()`)
  await keys.type(YES, 0.05)
  await beat(0.5)
  await keys.press('Enter', [], { show: false })
  await until(`Boolean(document.querySelector('.pomodoro'))`, 'the pomodoro beside the thread', 30_000)
  console.log('T pane', r.now())
  await beat(2.5)
  const go = await run(`(() => { const r = document.querySelector('.pomodoro__go').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  await p.to(go.x, go.y, 0.9)
  await beat(0.4)
  await p.down(); await p.up()
  await beat(0.5)
  await p.to(go.x + 140, go.y + 120, 0.8)
  await p.hide()
  await beat(2.5)
  await r.stop(r.now() + 2)
})
