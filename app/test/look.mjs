// Screenshots of the window's layout (run by test/look.sh): the sidebar open, dragged to its least and its most,
// collapsed to its column and hidden (dimmed as letting go would collapse or hide it); the thread alone (and dragged
// narrower) and with Changes beside it (and a file past it), the sidebar collapsed; a long title, parent and branch;
// thread details, their menu and the layout's file beside the thread; ⌘U's unread list; ⌘L's All threads; a phone, its
// drawer open, the thread's sheet; a data view beside the thread; ⌘N's dialog, Settings and its Keyboard; light and
// dark. Into $SUPEREGO_SHOWCASE_OUT.
import { openApp } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

await openApp({ name: 'look', timeout: 600_000 }, async (t) => {
  const { run, until } = t
  const [width, height] = (process.env.LOOK_SIZE ?? '1100x760').split('x').map(Number)
  await t.resize(width, height)
  // A fresh home whose model works: no setup page (test/look.sh <dir> setup has it).
  await until(`Boolean(document.querySelector('.app__empty'))`, 'the window')
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  // A project of its folder: the sidebar lists its threads.
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  const line = (words) => `[...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.querySelector('.psb-other__title')?.textContent.includes(${JSON.stringify(words)}))`
  const state = (id) => `window.superego.call('local', 'thread.list', {}).then((list) => list.find((s) => s.id === '${id}')?.status.state)`
  const turnOn = async (id, text) => {
    await run(`window.superego.call('local', 'thread.seen', { thread: '${id}' })`)
    await run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(text)} })`)
    await until(`${state(id)}.then((s) => s === 'done' || s === 'error')`, `answer in ${id}`)
  }
  const ids = []
  for (const thread of threads.slice(0, 2)) {
    const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)} })`)
    ids.push(id)
    await turnOn(id, thread.prompt)
    for (const text of thread.followUps) await turnOn(id, text)
  }
  // One left unseen, one shown.
  const id = ids[0]
  await run(`window.superego.call('local', 'thread.seen', { thread: '${id}' })`)
  const title = await run(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((t) => t.id === '${id}').title)`)
  await until(`(${line(title.slice(0, 12))}?.click(), document.querySelectorAll('.transcript .msg').length >= 2)`, 'thread shown')
  const out = process.env.SUPEREGO_SHOWCASE_OUT
  const setting = (key, value) => run(`window.superego.call('app', 'app.settings.set', { key: '${key}', value: ${JSON.stringify(value)} })`)
  const end = () => run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
  const both = async (name) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await end()
      await t.settled()
      await t.shot(`${name}-${theme}`)
    }
  }
  await both('open')
  // ⌘U: the unread threads (the one left unseen), to pick one.
  t.key('u')
  await until(`!!document.querySelector('.unread-list .unread-list__title')`, 'the unread list')
  await t.settled()
  await both('unread')
  await run(`document.querySelector('.unread-list .palette__input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await until(`!document.querySelector('.unread-list')`, 'the unread list closed')
  // ⌘L: All threads over the window, newest first under a day's header.
  t.key('l')
  await until(`document.querySelector('.all-threads .palette__group')?.textContent === 'Today'`, 'All threads')
  await t.settled()
  await both('all-threads')
  t.key('Escape', [])
  await until(`!document.querySelector('.all-threads')`, 'All threads closed')
  // The sidebar's edge: dragged to its least and its most; short of its least, collapsed to its column (as letting go
  // there leaves it); past the column, dimmed as letting go would hide it; let go, hidden; dragged out from the window's
  // edge, open again; a double click puts its width back.
  const sidebarWidth = () => run(`document.querySelector('.app__sidebar')?.offsetWidth ?? 0`)
  const edge = (dx, { up = true } = {}) => run(`(() => { const h = document.querySelector('.app__edge'); const r = h.getBoundingClientRect(); const x = r.left, y = r.top + r.height / 2
    h.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x, clientY: y }))
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: x + ${dx}, clientY: y }))
    ${up ? `window.dispatchEvent(new PointerEvent('pointerup', { clientX: x + ${dx}, clientY: y }))` : ''} })()`)
  await edge(180 - await sidebarWidth())
  await until(`window.superego.call('app', 'settings.watch', {}).then((r) => r.value.values['app.sidebar.width'] === 180)`, 'sidebar at 180')
  await t.settled()
  console.log('sidebar least:', await sidebarWidth())
  await both('sidebar-180')
  await edge(420 - await sidebarWidth())
  await until(`window.superego.call('app', 'settings.watch', {}).then((r) => r.value.values['app.sidebar.width'] === 420)`, 'sidebar at 420')
  await t.settled()
  console.log('sidebar most:', await sidebarWidth())
  await both('sidebar-420')
  await edge(100 - await sidebarWidth())
  await until(`Boolean(document.querySelector('.app__sidebar .psb-col'))`, 'collapsed to its column')
  await t.settled()
  console.log('sidebar collapsed:', await sidebarWidth())
  await both('sidebar-collapsed')
  await edge(-40, { up: false })
  await until(`Boolean(document.querySelector('.app.is-hiding'))`, 'dimmed, to hide')
  await t.settled()
  await both('sidebar-hiding')
  await run(`window.dispatchEvent(new PointerEvent('pointerup', { clientX: 0, clientY: 0 }))`)
  await until(`!document.querySelector('.app__sidebar') && !document.querySelector('.app.is-hiding')`, 'hidden')
  await t.settled()
  await both('sidebar-hidden')
  await edge(300)
  await until(`!!document.querySelector('.psb-project')`, "dragged out from the window's edge")
  await t.settled()
  console.log('sidebar dragged out:', await sidebarWidth())
  await both('sidebar-out')
  await run(`document.querySelector('.app__edge').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
  await until(`window.superego.call('app', 'settings.watch', {}).then((r) => r.value.values['app.sidebar.width'] === 232)`, 'sidebar width reset')
  // The thread alone, dragged narrower from its handle at the row's end, then put back with a double click.
  const handle = `[...document.querySelectorAll('.panes__gap')].at(-1)`
  const dragBy = (dx) => run(`(() => { const h = ${handle}; const r = h.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2
    h.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x, clientY: y }))
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: x + ${dx}, clientY: y }))
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: x + ${dx}, clientY: y })) })()`)
  await dragBy(-360)
  await t.settled()
  console.log('dragged:', await run(`document.querySelector('.panes__column--thread').offsetWidth`))
  await both('open-dragged')
  await run(`${handle}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
  await t.settled()
  console.log('reset:', await run(`document.querySelector('.panes__column--thread').offsetWidth`))
  console.log('open:', await run(`window.superego.call('local', 'pane.open', { thread: '${id}', kind: 'diff' }).then((r) => JSON.stringify(r), (e) => 'ERR ' + e.message)`))
  await until(`!!document.querySelector('.git-changes, .diffs-file')`, 'changes')
  console.log('pane:', await run(`document.querySelector('.panes__column:last-child')?.innerText.slice(0, 200)`))
  await t.settled()
  await both('open-changes')
  // Changes focused, a file beside it off to the right.
  await run(`window.superego.call('local', 'pane.open', { thread: '${id}', kind: 'editor', params: { path: 'README.md' } })`)
  await until(`!!document.querySelector('.file-editor')`, 'editor')
  const panesOf = () => run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${id}').panes.map((p) => p.id))`)
  const [diffId, editorId] = await panesOf()
  await run(`window.superego.call('local', 'pane.focus', { thread: '${id}', pane: '${diffId}' })`)
  await t.settled()
  await run(`document.querySelector('[data-column="${diffId}"]')?.focus()`)
  await both('open-changes-file')
  await run(`window.superego.call('local', 'pane.close', { thread: '${id}', pane: '${editorId}' })`)
  await run(`document.activeElement?.blur()`)
  await until(`!document.querySelector('[data-column="${editorId}"]')`, 'the file closed')
  t.key('/')
  await until(`Boolean(document.querySelector('.app__sidebar .psb-col'))`, 'the sidebar collapsed')
  await both('collapsed-changes')
  // Focus shown: the thread holds the keyboard.
  await run(`document.querySelector('.composer textarea')?.focus()`)
  await both('collapsed-changes-composer')
  await run(`document.activeElement?.blur()`)
  const paneId = await run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${id}').panes[0].id)`)
  await run(`window.superego.call('local', 'pane.close', { thread: '${id}', pane: '${paneId}' })`)
  await until(`!document.querySelector('[data-column="${paneId}"]')`, 'Changes closed')
  await both('collapsed')
  // A long title, a parent and a long branch, then archived: the title bar fits the window, wide and at its narrowest.
  t.key('/')
  await until(`Boolean(document.querySelector('.app__sidebar .psb'))`, 'the sidebar open')
  const long = 'Make the next and previous thread keys follow the order the sidebar shows them in, children under their parents'
  const { id: longId } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, options: { worktrees: true }, parent: '${id}', title: ${JSON.stringify(long)} })`)
  await until(`(${line('Make the next')}?.click(), document.querySelector('.thread__title')?.title === ${JSON.stringify(long)})`, 'long thread shown')
  const tight = async (name) => {
    await both(name)
    for (const narrow of [860, 600]) {
      await t.resize(narrow, height)
      await both(`${name}-${narrow}`)
    }
    await t.resize(width, height)
  }
  await tight('long')
  await run(`window.superego.call('local', 'thread.archive', { thread: '${longId}' })`)
  await until(`!!document.querySelector('.thread__unarchive')`, 'archived')
  await tight('long-archived')
  // Thread details beside the thread (⌘I), then a phone's width: the thread under its bar, and the drawer open.
  await until(`(${line(title.slice(0, 12))}?.click(), document.querySelector('.thread__title')?.title === ${JSON.stringify(title)})`, 'first thread shown again')
  t.key('i')
  await until(`!!document.querySelector('.threads-details')`, 'details')
  await both('details')
  // Its ··· menu, then the layout's file from there.
  await run(`document.querySelector('.placed-view .view-menu__button').click()`)
  await until(`[...document.querySelectorAll('.view-menu .superego-menu__item')].some((i) => i.textContent === 'Move to')`, 'view menu')
  await run(`[...document.querySelectorAll('.view-menu .superego-menu__item')].find((i) => i.textContent === 'Move to').focus()`)
  await run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`)
  await t.settled()
  await both('details-menu')
  await run(`[...document.querySelectorAll('.view-menu .superego-menu__item')].find((i) => i.textContent === 'Edit layout…').click()`)
  await until(`!!document.querySelector('.layout-note')`, 'layout.json beside the thread')
  await t.settled()
  await both('layout-file')
  const layoutPane = await run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${id}').panes.at(-1).id)`)
  await run(`window.superego.call('local', 'pane.close', { thread: '${id}', pane: '${layoutPane}' })`)
  t.key('i')
  await until(`!document.querySelector('.threads-details')`, 'details hidden')
  // The window goes no narrower than 600: zoomed, its page is a phone's 375.
  await t.resize(600, height)
  await t.zoom(1.6)
  await both('phone')
  await run(`document.querySelector('.app__mobilebar button')?.click()`)
  await until(`!!document.querySelector('.app__drawer .app__sidebar .psb-project')`, 'drawer')
  await both('phone-drawer')
  t.key('Escape', [])
  await until(`!document.querySelector('.app__drawer')`, 'the drawer shut')
  // A data view (the skills, placed beside the thread): on a phone, in the thread's sheet.
  await setting('app.layout', { place: { 'skills.view': 'beside' } })
  // The thread's sheet: what the title bar holds wide as a menu, the panes to open, what's beside the thread, and (the
  // model's row pressed) the details.
  await run(`document.querySelector('button.app__mobiletitle').click()`)
  await until(`document.querySelector('.thread-sheet .data-view--beside')?.textContent.includes('$release')`, 'sheet, the skills in it')
  await both('phone-sheet')
  await run(`document.querySelector('.thread-sheet [data-item="view:threads.model"]').click()`)
  await until(`!!document.querySelector('.thread-sheet .threads-details')`, 'details in the sheet')
  await both('phone-sheet-details')
  await run(`document.querySelector('.thread-sheet [data-item="view:threads.model"]').click()`)
  await run(`document.querySelector('.app__scrim--sheet').click()`)
  // Wide again: the data view beside the thread.
  await t.zoom(1)
  await t.resize(width, height)
  await until(`document.querySelector('.app__beside .data-view--beside')?.textContent.includes('$release')`, 'skills beside the thread')
  await t.settled()
  await both('data-view')
  await setting('app.layout', {})
  // ⌘N's dialog, with what extensions add to it.
  t.key('n')
  await until(`[...document.querySelectorAll('.new-thread .worktrees-check')].length > 0`, 'the new thread dialog')
  await t.both('new-thread')
  // ⌃2: the folder, its list of the folders this machine's threads worked in open under it.
  t.key('2', ['choice'])
  await until(`document.activeElement?.getAttribute('aria-label') === 'Folder' && !!document.querySelector('.folder-field__list')`, 'the folder list')
  await t.both('new-thread-folders')
  t.key('Escape', [])
  await until(`!document.querySelector('.folder-field__list') && !!document.querySelector('.new-thread')`, 'only the folder list closed')
  t.key('Escape', [])
  await until(`!document.querySelector('.new-thread')`, 'the new thread dialog closed')
  // Settings: This app's pages (Appearance, Workspace, Notifications, Shortcuts with a clash in it), a machine's
  // Models & Providers, and a search.
  await t.click('.app__settings')
  await until(`Boolean(document.querySelector('.settings__nav'))`, 'Settings')
  await t.click('.settings__nav button', 'Appearance')
  await until(`Boolean(document.querySelector('[data-key="app.font.interface"]'))`, 'Appearance')
  await t.both('settings-appearance')
  await t.click('.settings__nav button', 'Workspace')
  await until(`Boolean(document.querySelector('[data-key="app.panes.layout"]'))`, 'Workspace')
  await t.both('settings-workspace')
  await t.click('.settings__nav button', 'Notifications')
  await until(`Boolean(document.querySelector('[data-key="notifications.enabled"]'))`, 'Notifications')
  await t.both('settings-notifications')
  await t.click('.settings__nav button', 'Models & Providers')
  await until(`Boolean(document.querySelector('.provider'))`, 'Models & Providers')
  await t.both('settings-models')
  await t.type('.settings__search-field', 'wrap')
  await until(`Boolean(document.querySelector('.settings__found'))`, 'a search')
  await t.both('settings-search')
  await t.type('.settings__search-field', '')
  await t.click('.settings__nav button', 'Shortcuts')
  await until(`Boolean(document.querySelector('.keymap [data-action="app.sidebar"]'))`, 'Shortcuts')
  await t.both('settings-hotkeys')
  await setting('app.keys', { 'app.sidebar': 'mod+shift+r', 'app.palette': 'mod+shift+r' })
  await until(`Boolean(document.querySelector('[data-action="app.sidebar"] .keymap__clash'))`, 'a clash in Shortcuts')
  await t.both('hotkeys-clash', `document.querySelector('[data-action="app.sidebar"]').scrollIntoView({ block: 'center' })`)
  await setting('app.keys', {})
  console.log(`look: done in ${out}`)
})
