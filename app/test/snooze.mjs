// Screenshots of snoozing (run by `test/look.sh <dir> snooze`): a line's right-click with Snooze ▸ open, the title
// bar's Snooze menu, Pick a time…, ⌘⇧S's choices; the project's "N snoozed" and All threads' Snoozed; a snoozed thread
// opened by its id; and a thread back by itself, marked on its line. Light and dark. Into $SUPEREGO_SHOWCASE_OUT.
import { openApp, threadRow as row } from './harness.mjs'

await openApp({ name: 'snooze', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 640)
  const farm = process.env.SUPEREGO_SHOWCASE_PROJECT
  await t.call('action.run', { id: 'project.create', params: { path: farm, name: 'Hamster Farm', icon: '🐹' } })
  const ids = {}
  for (const title of ['Import a beta save', 'Balance the shop prices', 'Tidy the sprite sheet', 'Write the patch notes', 'Fix the save migration']) {
    ids[title] = (await t.call('thread.start', { cwd: farm, title, noProfile: true })).id
  }
  await until(`Boolean(${row('Fix the save migration')}) && Boolean(${row('Import a beta save')})`, 'the threads listed')
  await run(`${row('Balance the shop prices')}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Balance the shop prices'`, 'a thread shown')

  // A line's right-click, Snooze ▸ open.
  await run(`${row('Tidy the sprite sheet')}.setAttribute('data-shot', '')`)
  await t.mouse('[data-shot]', { button: 'right' })
  await until(`Boolean([...document.querySelectorAll('.superego-menu__item')].find((i) => i.textContent.trim() === 'Snooze'))`, 'the line menu')
  await t.hover('.superego-menu__item', 'Snooze')
  await until(`Boolean(document.querySelector('.snooze-menu [data-snooze="tomorrow"]'))`, 'Snooze ▸')
  await t.both('snooze-line-menu')
  t.key('Escape', [])
  await until(`!document.querySelector('.snooze-menu')`, 'Snooze ▸ closed')
  t.key('Escape', [])
  await until(`!document.querySelector('.superego-menu')`, 'the menu closed')
  await run(`document.querySelector('[data-shot]')?.removeAttribute('data-shot')`)

  // The title bar's Snooze.
  await t.mouse('.app__titlebar .thread__snooze')
  await until(`Boolean(document.querySelector('.snooze-menu [data-snooze="week"]'))`, 'the title bar menu')
  await t.both('snooze-header-menu')
  // Pick a time…
  await t.click('.snooze-menu [data-snooze="pick"]')
  await until(`Boolean(document.querySelector('.snooze-time__field'))`, 'the field')
  await t.both('snooze-pick-time')
  t.key('Escape', [])
  await until(`!document.querySelector('.snooze-time')`, 'the field closed')
  // ⌘⇧S.
  t.key('s', ['mod', 'shift'])
  await until(`Boolean(document.querySelector('.snooze-picker'))`, '⌘⇧S')
  await t.both('snooze-picker')
  t.key('Escape', [])
  await until(`!document.querySelector('.snooze-picker')`, 'the picker closed')

  // Three snoozed: one by the title bar (the window goes on), two by the daemon. A fourth back by itself.
  await t.mouse('.app__titlebar .thread__snooze')
  await until(`Boolean(document.querySelector('.snooze-menu [data-snooze="tomorrow"]'))`, 'the title bar menu')
  await t.click('.snooze-menu [data-snooze="tomorrow"]')
  await until(`document.querySelector('.thread__title')?.textContent !== 'Balance the shop prices'`, 'on to the next')
  await t.call('thread.snooze', { thread: ids['Tidy the sprite sheet'] })
  await t.call('thread.snooze', { thread: ids['Write the patch notes'], until: Date.now() + 3 * 60 * 60_000 })
  await t.call('thread.snooze', { thread: ids['Fix the save migration'], until: Date.now() + 800 })
  await until(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((x) => x.id === ${JSON.stringify(ids['Fix the save migration'])})?.unsnoozed?.woke === 'time')`, 'back at its time')
  await until(`Boolean(${row('Fix the save migration')}?.querySelector('.snooze-back'))`, 'marked')
  await until(`document.querySelector('.psb-snoozed')?.textContent === '3 snoozed'`, 'counted at the project\'s end')
  await t.both('snooze-sidebar')
  await t.hover('.snooze-back')
  await until(`Boolean(document.querySelector('.superego-tooltip'))`, 'its tooltip')
  await t.both('snooze-back-tooltip')

  // All threads' Snoozed, from the count.
  await t.click('.psb-snoozed__link')
  await until(`document.querySelectorAll('.navigator .is-snoozed').length === 3`, 'Snoozed')
  await t.both('snooze-list')
  t.key('Escape', [])
  await until(`!document.querySelector('.navigator')`, 'closed')

  // The thread shown snoozed elsewhere (as by its id): it stays, saying so.
  const shown = await run(`document.querySelector('.thread__title')?.textContent`)
  await t.call('thread.snooze', { thread: ids[shown], until: Date.now() + 2 * 24 * 60 * 60_000 })
  await until(`Boolean(document.querySelector('.titlebar__snoozed'))`, 'a snoozed thread shown')
  await t.both('snooze-header-snoozed')
  console.log(`snooze: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
