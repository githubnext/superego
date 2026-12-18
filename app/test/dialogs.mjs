// Screenshots of the input dialogs (run by `test/look.sh <dir> dialogs`): the command palette (⌘K), browsing and with
// nothing matching; the navigator (⌘L), browsing, with archived threads (⌥A) and searched; the pane picker (⌘⇧P); ⌘N's
// fields, before any project, then on a project (Advanced shut and open) and on any folder; in light and dark. Into $SUPEREGO_SHOWCASE_OUT.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, threadRow as row } from './harness.mjs'

await openApp({ name: 'dialogs', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 720)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const site = join(process.env.SUPEREGO_HOME, 'site')
  mkdirSync(site, { recursive: true })
  const start = (cwd, title) => run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(cwd)}, title: ${JSON.stringify(title)} }).then((t) => t.id)`)
  const ids = {}
  for (const [cwd, title] of [[project, 'Import a beta save'], [site, 'Fix the pricing page'], [project, 'Balance the shop prices'], [site, 'Write the launch post'],
    [project, 'Tidy the sprite sheet'], [project, 'Balance the beta prices'], [site, 'Old landing page copy']]) {
    ids[title] = await start(cwd, title)
  }
  for (const title of ['Balance the beta prices', 'Old landing page copy']) await t.call('thread.archive', { thread: ids[title] })
  await until(`Boolean(${row('Tidy the sprite sheet')}) && !${row('Balance the beta prices')}`, 'the threads listed')
  await run(`${row('Balance the shop prices')}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Balance the shop prices'`, 'the thread shown')
  await t.click('.app__titlebar .thread__pin')
  await until(`document.querySelectorAll('.psb-pinned .psb-pin-row').length === 1`, 'pinned')
  await t.call('pane.open', { thread: ids['Balance the shop prices'], kind: 'diff' })
  await until(`Boolean(document.querySelector('.git-changes, .diffs-file, .panes__column:not(.panes__column--thread)'))`, 'a pane beside the thread')

  const input = `document.querySelector('.superego-dialog input')`
  const type = (text) => t.type('.superego-dialog input', text)
  const close = async () => {
    await run(`${input}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await until(`!document.querySelector('.superego-dialog')`, 'the dialog closed')
  }

  // ⌘K: the commands, browsing; then a search that finds nothing.
  t.key('k')
  await until(`document.activeElement === ${input} && document.querySelectorAll('.palette__list [role=option]').length > 3`, 'the palette')
  await t.both('palette')
  await run(`${input}.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`)
  await t.both('palette-moved')
  await type('zzqx')
  await until(`Boolean(document.querySelector('.palette__none'))`, 'nothing matches')
  await t.both('palette-none')
  await close()

  // ⌘L: the tree; with the archived threads; searched.
  t.key('l')
  await until(`document.activeElement === ${input} && Boolean(document.querySelector('.navigator'))`, 'the navigator')
  await t.both('navigator')
  t.key('a', ['alt'])
  await until(`[...document.querySelectorAll('.navigator [role=option]')].some((o) => o.textContent.includes('Balance the beta prices'))`, 'archived threads in the navigator')
  await t.both('navigator-archived')
  await type('balance')
  await until(`document.querySelectorAll('.navigator [role=option]').length >= 2`, 'searched')
  await t.both('navigator-search')
  await close()

  // ⌘⇧P: the panes to open beside the thread.
  t.key('p', ['mod', 'shift'])
  await until(`document.activeElement === ${input} && Boolean(document.querySelector('.pane-picker [role=option]'))`, 'the pane picker')
  await t.both('pane-picker')
  await close()

  // The header's Open in pane menu.
  await t.click('.thread__panes')
  await until(`Boolean(document.querySelector('.pane-open-menu .superego-menu__item'))`, 'the pane menu')
  await t.both('pane-menu')
  await run(`document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await until(`!document.querySelector('.pane-open-menu')`, 'the pane menu closed')

  // ⌘N: a dialog of fields, the prompt's focused.
  t.key('n')
  await until(`Boolean(document.querySelector('.new-thread .composer textarea'))`, 'the new thread dialog')
  await t.both('new-thread')
  t.key('Escape', [])
  await until(`!document.querySelector('.new-thread')`, 'the new thread dialog closed')

  // ⌘N with projects: the thread shown's picked, the machine it's on and its folder under them; Advanced opened; then Any
  // folder….
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  await t.call('action.run', { id: 'project.create', params: { path: site, name: 'Site', icon: '🌐' } })
  await until(`document.querySelectorAll('.psb-project').length === 2`, 'the projects listed')
  t.key('n')
  await until(`document.querySelector('.new-thread__project[aria-checked="true"]')?.textContent === '🐹Hamster Farm' && Boolean(document.querySelector('.new-thread__path'))`, 'the new thread dialog, on its project')
  await t.both('new-thread-projects')
  // Advanced open: the profile and thinking side by side, the worktree's checkbox under them.
  await run(`document.querySelector('.new-thread__disclosure').click()`)
  await until(`Boolean(document.querySelector('.new-thread__advanced[data-open] .worktrees-check')) && !document.querySelector('.new-thread [aria-label="Profile"]:disabled')`, 'Advanced open')
  await t.both('new-thread-advanced')
  await run(`document.querySelector('.new-thread__disclosure').click()`)
  await until(`!document.querySelector('.new-thread__advanced[data-open]')`, 'Advanced shut')
  await run(`[...document.querySelectorAll('.new-thread__project')].at(-1).click()`)
  await until(`Boolean(document.querySelector('.new-thread [aria-label="Folder"]'))`, 'any folder')
  await t.both('new-thread-any-folder')
  t.key('Escape', [])
  await until(`!document.querySelector('.new-thread')`, 'the new thread dialog closed')
  console.log(`dialogs: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
