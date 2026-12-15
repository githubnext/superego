// Threads outside any project: Superego's, at the sidebar's foot. Folded, its row counts them; its caret unfolds them
// over it, the most recently active first, as many as fit, then "N more · All threads", which opens All threads. One
// opened stays in sight folded; held with others by ⌘- and ⇧-click, they're a bundle in its place until Esc. With the
// Superego agent switched off, they stay: a plain Threads heading in its row's
// place folds and unfolds them. Left as found: the agent on, archived, folded.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { home, sidebarOpen } from './common.mjs'

/** Superego's lines at the foot, by their titles: an expression. */
const footLines = `[...document.querySelectorAll('.app__sidebar .psb-foot__threads .psb-other')].map((li) => li.querySelector('.psb-other__title')?.textContent ?? '')`
/** How many threads Superego's row counts ("18 threads"): an expression. */
const counted = `Number(/^(\\d+) threads?$/.exec(document.querySelector('.app__sidebar .psb-superego .psb-row__work')?.textContent ?? '')?.[1] ?? 0)`

export default async function outside(t, s) {
  // The sidebar in sight, as the areas before may have left it.
  await t.leaveSettings()
  if (!await t.run(sidebarOpen)) {
    t.key('/')
    await t.until(sidebarOpen, 'the sidebar open')
  }
  // A folder that's no project (home is one; a folder in it that's no repository is a project's only if made one).
  const dir = join(home, 'loose')
  mkdirSync(dir, { recursive: true })
  const before = await t.run(counted)
  const loose = []
  for (let n = 1; n <= 16; n++) loose.push((await t.call('thread.start', { cwd: dir, title: `Loose ${n}` })).id)
  await t.until(`${counted} === ${before + loose.length}`, "Superego's row counting the threads outside projects")
  const total = before + loose.length
  // Folded: none of them drawn, nor listed among the projects'.
  await t.check(`${footLines}.length === 0 && ![...document.querySelectorAll('.app__sidebar .psb__body .psb-other__title')].some((el) => el.textContent.startsWith('Loose '))`,
    "Superego's threads drawn while folded, or among the projects'")

  // Its caret: as many as fit, the newest first, then how many more, with All threads.
  await t.click('.app__sidebar .psb-foot .psb-caret')
  await t.until(`${footLines}[0] === 'Loose 16' && Boolean(document.querySelector('.app__sidebar .psb-foot__more'))`, "Superego's threads unfolded, the newest first, then N more")
  const shown = await t.run(`${footLines}.length`)
  const more = await t.run(`Number(/^(\\d+) more/.exec(document.querySelector('.app__sidebar .psb-foot__more').textContent)?.[1])`)
  if (shown < 3 || shown + more !== total) t.fail(`${shown} lines and ${more} more, of ${total} threads`)
  await t.click('.app__sidebar .psb-foot__all')
  await t.until(`Boolean(document.querySelector('.all-threads'))`, '"N more · All threads" opening All threads')
  t.key('Escape', [])
  await t.until(`!document.querySelector('.all-threads')`, 'All threads closed')

  // One opened from there shows; folded again, it stays in sight, alone.
  await t.run(`[...document.querySelectorAll('.app__sidebar .psb-foot__threads .psb-other')].find((li) => li.querySelector('.psb-other__title')?.textContent === 'Loose 15').click()`)
  await t.until(`document.querySelector('.app__sidebar .psb-foot__threads .psb-other.is-selected .psb-other__title')?.textContent === 'Loose 15'`, 'a thread outside projects opened from the foot')

  // Held with others (sidebar/held.ts): ⌘-click one more, the bundle in the thread's place; ⇧-click two rows on, those
  // between too; Esc lets go, the thread shown again.
  const foot = (title) => `[...document.querySelectorAll('.app__sidebar .psb-foot__threads .psb-other')].find((li) => li.querySelector('.psb-other__title')?.textContent === '${title}')`
  const cards = `[...document.querySelectorAll('.bundle__slot:not(.is-leaving) .bundle__name')].map((el) => el.textContent).join()`
  await t.run(`${foot('Loose 14')}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))`)
  await t.until(`${cards} === 'Loose 14,Loose 15' && document.querySelector('.app__titlebar .titlebar__title')?.textContent === '2 threads'`, 'two held, the bundle in the thread\'s place')
  await t.run(`${foot('Loose 12')}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))`)
  await t.until(`${cards} === 'Loose 12,Loose 13,Loose 14,Loose 15' && document.querySelectorAll('.app__sidebar .psb-other.is-held').length === 4`, 'a range held')
  t.key('Escape', [])
  await t.until(`!document.querySelector('.bundle') && !document.querySelector('.app__sidebar .is-held') && document.querySelector('.thread__title')?.textContent === 'Loose 15'`, 'let go, the thread shown again')
  await t.click('.app__sidebar .psb-foot .psb-caret')
  await t.until(`JSON.stringify(${footLines}) === '["Loose 15"]' && !document.querySelector('.app__sidebar .psb-foot__more')`, 'folded, the one shown kept in sight')

  // The agent off on every machine the window reaches (the row is there while any has it): its row goes, its threads
  // stay under a plain Threads heading, which unfolds them as its caret did.
  const machines = [undefined, ...(s?.second ? [s.second] : [])]
  const agent = async (on) => { for (const machine of machines) await t.call('settings.set', { key: 'extensions.superego-agent', value: on }, machine) }
  await agent(false)
  try {
    await t.until(`!document.querySelector('.app__sidebar .psb-superego') && Boolean(document.querySelector('.app__sidebar .psb-foot__head'))`, "a Threads heading in Superego's row's place, its agent off")
    await t.check(`JSON.stringify(${footLines}) === '["Loose 15"]'`, 'the thread shown gone from the foot with the agent off')
    await t.click('.app__sidebar .psb-foot .psb-caret')
    await t.until(`${footLines}[0] === 'Loose 16' && Boolean(document.querySelector('.app__sidebar .psb-foot__more'))`, 'the threads unfolded under Threads, then N more')
    await t.click('.app__sidebar .psb-foot__head')
    await t.until(`JSON.stringify(${footLines}) === '["Loose 15"]'`, 'folded again by a click on Threads')
  } finally {
    await agent(true)
  }
  await t.until(`Boolean(document.querySelector('.app__sidebar .psb-superego')) && !document.querySelector('.app__sidebar .psb-foot__head')`, "Superego's row back, its agent on")

  for (const thread of loose) await t.call('thread.archive', { thread })
  await t.until(`${counted} === ${before}`, "Superego's row counting as before")
}
