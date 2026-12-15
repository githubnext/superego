// Threads held in the sidebar (run by `test/look.sh <dir> bundle`): one thread shown (`bundle-1`), a second ⌘-clicked,
// the bundle on the mat in its place (`bundle-2`), five held across two projects (`bundle-5`), Snooze all's choices
// (`bundle-snooze`), and archived, the notice with Undo (`bundle-archived`). Light and dark, into $SUPEREGO_SHOWCASE_OUT.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, threadRow as row } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

await openApp({ name: 'bundle', timeout: 300_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1240, 760)
  const farm = process.env.SUPEREGO_SHOWCASE_PROJECT
  const vault = join(process.env.SUPEREGO_HOME, 'seed-vault')
  mkdirSync(vault, { recursive: true })
  await t.call('action.run', { id: 'project.create', params: { path: farm, name: 'Hamster Farm', icon: '🐹' } })
  await t.call('action.run', { id: 'project.create', params: { path: vault, name: 'Seed Vault', icon: '🌱' } })
  const start = async (cwd, title) => (await t.call('thread.start', { cwd, title })).id
  // One answered (done, its recap on its card); the rest started.
  const answered = await start(farm, 'Fix the offline earnings')
  await t.call('thread.send', { thread: answered, text: threads[0].prompt })
  await until(`window.superego.call('local', 'thread.list', {}).then((l) => ['done', 'error'].includes(l.find((t) => t.id === '${answered}')?.status.state))`, 'an answer', 120_000)
  await start(farm, 'Snooze the hamsters at night')
  await start(farm, 'Wheel speed telemetry')
  await start(vault, 'Reject seeds past their date')
  await start(vault, 'Catalogue the heirloom tomatoes')

  const show = async (title) => {
    await until(`Boolean(${row(title)})`, `${title} listed`)
    await run(`${row(title)}.click()`)
    await until(`document.querySelector('.thread__title')?.textContent === ${JSON.stringify(title)}`, `${title} shown`)
  }
  const hold = async (title, mods = { metaKey: true }) => {
    await until(`Boolean(${row(title)})`, `${title} listed`)
    await run(`${row(title)}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...${JSON.stringify(mods)} }))`)
  }
  const cards = `document.querySelectorAll('.bundle__slot:not(.is-leaving)').length`
  // Past their landing.
  const landed = () => until(`!document.querySelector('.bundle__slot.is-landing')`, 'cards landed')

  await show('Wheel speed telemetry')
  await t.settled()
  await t.both('bundle-1')

  await hold('Fix the offline earnings')
  await until(`${cards} === 2`, 'two held')
  await landed()
  await t.both('bundle-2')

  await hold('Reject seeds past their date')
  await hold('Snooze the hamsters at night')
  await hold('Catalogue the heirloom tomatoes')
  await until(`${cards} === 5 && document.querySelector('.app__titlebar .titlebar__title')?.textContent === '5 threads'`, 'five held')
  await landed()
  await t.both('bundle-5')

  await t.click('.bundle__act[data-act="snooze"]')
  await until(`Boolean(document.querySelector('[data-snooze="tomorrow"]'))`, 'the snooze choices')
  await t.both('bundle-snooze')
  // Esc closes the choices, holding them still.
  await run(`(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`)
  await until(`!document.querySelector('[data-snooze]') && ${cards} === 5`, 'the choices closed, the five still held')

  await t.click('.bundle__act[data-act="archive"]')
  await until(`!document.querySelector('.bundle') && /Archived 5 threads/.test(document.querySelector('.bundle-notice')?.textContent ?? '')`, 'archived, and said')
  await t.both('bundle-archived')
  await t.click('.bundle-notice button')
  await until(`${cards} === 5`, 'unarchived, and held again')
})
