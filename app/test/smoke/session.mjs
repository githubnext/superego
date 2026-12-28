// The window as a session: reloaded as it was left, nothing of the page before left listening; a thread finishing while
// the window is away notifies and counts on the app icon; ⌘. to it; a second window (⌘⇧N); archived and Superego's threads;
// the focus drawn in every column, a terminal, attachments, a long thread paged in, and suggestions.
import { BrowserWindow, app, nativeImage } from 'electron'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { MOD } from '../harness.mjs'
import { asProject, clickInto, home, openRow, pageAt, picture, row, sidebarCollapsed, sidebarOpen } from './common.mjs'

export default async function session(t, s) {
  // The window as it was left, after a reload: the same thread selected, its unsent draft still there.
  await t.run(`document.querySelector('.composer textarea').focus()`)
  t.contents().insertText('half a thought')
  await t.until(`document.querySelector('.composer textarea').value === 'half a thought'`, 'draft typed')
  t.contents().reload()
  await t.until(`document.querySelector('.thread__title')?.textContent === 'panes' && document.querySelector('.composer textarea')?.value === 'half a thought'`, 'selection and draft kept across a reload')
  await t.run(`document.querySelector('.composer textarea').select()`)
  t.key('Backspace', [])
  await t.until(`document.querySelector('.composer textarea').value === ''`, 'draft cleared')
  // A reload leaves nothing of the page before: its settings watches stop (none hears a change made after it), and a
  // thread asked for as it loads (a notification clicked, `superego open`) shows once the new page listens.
  {
    const contents = t.contents()
    const heard = new Set()
    const send = contents.send
    contents.send = function (channel, event, ...rest) {
      if (event?.method === 'settings.changed') heard.add(event.params.sub)
      return send.call(this, channel, event, ...rest)
    }
    // The main process tells every watch of a change in one go: once one has heard it, all have.
    const changeHeard = async (value) => {
      heard.clear()
      await t.call('app.settings.set', { key: 'app.font.mono', value }, 'app')
      await t.until(() => heard.size, 'a settings watch to hear a change')
      return new Set(heard)
    }
    const before = await changeHeard('Menlo')
    await t.run(`document.querySelector('.app__sidebar .psb-other:not(.is-selected)').click()`)
    await t.until(`document.querySelector('.thread__title')?.textContent !== 'panes'`, 'another thread, before the reload')
    // Once the new page is in, before it listens: the last one can't keep it for it.
    contents.once('did-navigate', () => app.emit('second-instance', {}, [`--superego-open=local/${s.paned}`]))
    contents.reload()
    await t.until(`document.querySelector('.thread__title')?.textContent === 'panes'`, 'the thread asked for during a reload, shown after it')
    const stale = [...await changeHeard(null)].filter((sub) => before.has(sub))
    contents.send = send
    if (stale.length) t.fail(`${stale.length} settings watches of the page before the reload still hear changes`)
  }
  // ⌘/ collapses the sidebar to its column and opens it again; its button, right after the window's, stays where it was.
  const toggleAt = () => t.run(`JSON.stringify(document.querySelector('.app__sidebar-button').getBoundingClientRect())`)
  const at = await toggleAt()
  t.key('/')
  await t.until(`${sidebarCollapsed} && document.querySelector('.app__sidebar').offsetWidth === 52`, 'sidebar collapsed')
  if (await toggleAt() !== at) t.fail('the sidebar button moved')
  // In the column, a thread's button opens it.
  await t.run(`document.querySelector('.psb-col__thread:not(.is-on)')?.click()`)
  await t.until(`Boolean(document.querySelector('.psb-col__thread.is-on'))`, 'a thread opened from the column')
  t.key('/')
  await t.until(sidebarOpen, 'sidebar open')
  await openRow(t, 'panes')
  await t.until(`document.querySelector('.thread__title')?.textContent === 'panes'`, 'panes shown again')
  // ⌃Tab: from where keyboard focus is (the prompt, in the thread), to each pane beside it, and around; ⌘W closes the
  // one it's in.
  await t.emulateFocus()
  await t.call('pane.open', { thread: s.paned, kind: 'diff' })
  await t.until(`Boolean(document.querySelector('.panes__tab'))`, 'a pane beside')
  await t.run(`document.querySelector('.composer textarea').focus()`)
  t.key('Tab', ['control'])
  await t.until(`Boolean(document.activeElement?.closest('[data-column]:not([data-column="thread"])'))`, 'ctrl+tab to the pane')
  t.key('Tab', ['control'])
  await t.until(`Boolean(document.activeElement?.closest('[data-column="thread"]'))`, 'ctrl+tab around to the thread')
  t.key('Tab', ['control'])
  await t.until(`Boolean(document.activeElement?.closest('[data-column]:not([data-column="thread"])'))`, 'and to the pane again')
  t.key('w')
  await t.until(`!document.querySelector('.panes__tab')`, 'diff closed')

  // Projects: the panes repository is one, the home folder another, a folder made one a third. With no window in front
  // (headless, none ever is), a thread finishing is a notification from the app (collected here, not shown).
  const elsewhere = s.elsewhere = `${home}/elsewhere`
  mkdirSync(elsewhere, { recursive: true })
  await asProject(t, elsewhere)
  globalThis.superegoNotifications = []
  await t.run(`window.dispatchEvent(new Event('blur'))`)
  const other = s.other = (await t.call('thread.start', { cwd: elsewhere, title: 'elsewhere', prompt: 'hi' })).id
  await t.until(`[...document.querySelectorAll('.psb-row__title')].some((n) => n.textContent === 'elsewhere')`, 'a project of the folder')
  await t.until(`Boolean(${row('elsewhere')}?.querySelector('.superego-status--done'))`, 'other thread done, in the window')
  // What it did, too: its answer's first sentence (the daemon's recap).
  await t.until(() => globalThis.superegoNotifications.some((n) => n.title === 'elsewhere' && n.thread === other && n.status === 'Done' && n.text === 'echo: hi'), 'a notification of the thread finishing')
  // The app icon counts it, as the main process sets it (headless, kept here, not shown).
  const unreadNow = await t.run(`window.superego.call('local', 'thread.list', {}).then((ts) => ts.filter((t) => ['done', 'error', 'blocked'].includes(t.status.state) && t.status.kind !== 'auth' && !t.quiet).length)`)
  if (!(unreadNow >= 1)) t.fail(`no thread unread: ${unreadNow}`)
  await t.until(() => globalThis.superegoBadge === unreadNow, `the app icon to say ${unreadNow} unread`)
  await t.run(`window.dispatchEvent(new Event('focus'))`)
  // ⌘. : the next thread with something unread. Each press goes to the next; looking at it marks it seen, so the presses
  // reach the new one.
  for (let press = 0; press < 6 && await t.run(`document.querySelector('.thread__title')?.textContent`) !== 'elsewhere'; press++) {
    const was = await t.run(`document.querySelector('.thread__title')?.textContent`)
    t.key('.')
    await t.until(`document.querySelector('.thread__title')?.textContent !== ${JSON.stringify(was)}`, 'cmd+. moved on')
    await t.until(`!document.querySelector('.app__sidebar .superego-list-item.is-selected :is(.superego-status--done, .superego-status--error, .superego-status--question, .superego-status--permission)')`, 'the thread shown, seen')
  }
  await t.until(`document.querySelector('.thread__title')?.textContent === 'elsewhere'`, 'cmd+. reached the unread thread')
  // Seen, it's no longer counted.
  await t.until(() => globalThis.superegoBadge < unreadNow, 'the app icon to count one fewer once the thread was seen')
  // Back and forward, with the sidebar open, sit over the list at its right edge, clear of the window's buttons.
  await t.check(`(() => { const back = document.querySelector('.app__back').getBoundingClientRect(), forward = document.querySelector('.app__forward').getBoundingClientRect(), list = document.querySelector('.app__sidebar').getBoundingClientRect(); return back.left >= 76 && Math.abs(list.right - 10 - forward.right) < 1 })()`, "back and forward not at the list's right edge")

  // ⌘⇧N: another window, starting as a copy of this one; then each goes its own way, and closing it closes only it.
  // It's framed as on Linux and Windows (windowChrome in app-windows.ts), the system's buttons over its title bar's
  // end: the app menu's button where the traffic lights are, the sidebar's after it.
  {
    const main = t.win()
    globalThis.superegoWindowChrome = 'overlay'
    t.key('n', ['mod', 'shift'])
    const second = await t.until(() => BrowserWindow.getAllWindows().find((w) => w !== main), 'cmd+shift+n to open a window')
    globalThis.superegoWindowChrome = 'mac'
    const m = t.on(() => main.webContents, 'first window')
    const w2 = t.on(() => second.webContents, 'second window')
    const titled = (title) => `document.querySelector('.thread__title')?.textContent === ${JSON.stringify(title)}`
    await w2.until(titled('elsewhere'), 'the new window, a copy of the first')
    await w2.check(`(() => {
      const menu = document.querySelector('.app.has-overlay .app__menu-button')?.getBoundingClientRect(), sidebar = document.querySelector('.app__sidebar-button').getBoundingClientRect()
      return menu && menu.left === 12 && sidebar.left >= menu.right
    })()`, "the overlay window's title bar not starting with the app menu's button, then the sidebar's")
    // Collapsed, the app menu's button centred on the sidebar's column, the sidebar's where it was, past the sheet's edge.
    const toggleLeft = await w2.run(`document.querySelector('.app__sidebar-button').getBoundingClientRect().left`)
    await w2.run(`document.querySelector('.app__sidebar-button').click()`)
    await w2.until(`(() => {
      const column = document.querySelector('.app.is-collapsed .psb-col')?.getBoundingClientRect(), menu = document.querySelector('.app__menu-button').getBoundingClientRect()
      const sidebar = document.querySelector('.app__sidebar-button').getBoundingClientRect(), sheet = document.querySelector('.app__main').getBoundingClientRect()
      return column && Math.abs(menu.left + menu.width / 2 - (column.left + column.width / 2)) < 1 && sidebar.left === ${toggleLeft} && sidebar.left > sheet.left
    })()`, "the collapsed overlay window's app menu not over the sidebar's column, or its sidebar button moved or over the sheet")
    await w2.run(`document.querySelector('.app__sidebar-button').click()`)
    await w2.until(`!document.querySelector('.app.is-collapsed')`, 'the overlay window\'s sidebar open again')
    await m.check(`!document.querySelector('.app.has-overlay, .app__menu-button')`, 'the first window framed for an overlay')
    // Narrow (at its smallest, zoomed in), its bar keeps clear of the system's buttons, which are as tall as it at that
    // zoom, and has the app menu's button.
    const [width, height] = second.getSize()
    second.setSize(600, 500)
    second.webContents.setZoomFactor(1.5)
    await w2.until(`Boolean(document.querySelector('.app.is-narrow .app__mobilebar .app__menu-button--bar'))`, 'the narrow overlay window with the app menu in its bar')
    // Electron only draws titleBarOverlay on Windows and Linux; on macOS windowControlsOverlay has an empty rect.
    if (process.platform !== 'darwin') {
      await w2.until(`(() => {
      const area = navigator.windowControlsOverlay.getTitlebarAreaRect(), bar = document.querySelector('.app__mobilebar')
      return area.width > 0 && area.right < innerWidth && Math.abs(area.height - bar.getBoundingClientRect().height) < 1
        && [...bar.querySelectorAll('button')].every((button) => button.getBoundingClientRect().right <= area.right)
    })()`, "the narrow bar's buttons clear of the system's, and those as tall as the bar")
    }
    second.webContents.setZoomFactor(1)
    second.setSize(width, height)
    await w2.until(`!document.querySelector('.app.is-narrow')`, 'the overlay window wide again')
    await w2.check(`!/[?&](seed|first)=/.test(location.search)`, 'the new window kept its seed, or is first')
    await openRow(w2, 'panes')
    await w2.until(titled('panes'), 'its own thread')
    await m.until(titled('elsewhere'), 'its thread, whatever the other shows')
    // Reloaded, each window comes back to its own.
    second.webContents.reload()
    await w2.until(titled('panes'), 'its own thread after a reload')
    const kept = () => JSON.parse(readFileSync(`${home}/windows.json`, 'utf8')).windows.map((w) => w.id)
    if (kept().length !== 2) t.fail(`not two windows kept: ${kept()}`)
    // Two windows open, a thread finishing is one notification: the app decides, not each window.
    globalThis.superegoNotifications = []
    const twice = (await t.call('thread.start', { cwd: elsewhere, title: 'twice', prompt: 'hi' })).id
    await t.until(() => globalThis.superegoNotifications.some((n) => n.thread === twice), 'a notification with two windows open')
    // Both windows have it finished, and have drawn that: a notification of either's would be in by now.
    for (const page of [m, w2]) {
      await page.until(`Boolean(${row('twice')}?.querySelector('.superego-status--done'))`, 'the finished thread in each window')
      await page.settled()
    }
    const ofTwice = globalThis.superegoNotifications.filter((n) => n.thread === twice)
    if (ofTwice.length !== 1) t.fail(`not one notification with two windows open: ${JSON.stringify(globalThis.superegoNotifications)}`)
    await t.call('thread.archive', { thread: twice })
    second.close()
    await t.until(() => second.isDestroyed(), 'the second window closed')
    if (main.isDestroyed() || BrowserWindow.getAllWindows().length !== 1) t.fail('closing one window closed another')
    const id = await m.run(`new URLSearchParams(location.search).get('window')`)
    if (kept().join() !== id) t.fail(`the closed window was kept: ${kept()}`)
    await m.until(titled('elsewhere'), 'the first window as it was')
  }

  // Superego's own agent: from the sidebar's Superego row, one thread in Superego's data folder, the same one each time,
  // in no list; the row lit while it shows. Back goes to the listed thread it left.
  const superego = `document.querySelector('.psb-superego')`
  await t.click('.psb-superego')
  await t.until(`document.querySelector('.thread__title')?.textContent === 'Superego' && ${superego}.classList.contains('is-selected') && !document.querySelector('.app__sidebar .psb-project .superego-list-item.is-selected')`, 'Superego opened, its row lit, no project')
  const agent = (await t.call('superego-agent.ask')).id
  t.key('[')
  await t.until(`document.querySelector('.thread__title')?.textContent === 'elsewhere'`, 'away from it')
  await t.click('.psb-superego')
  await t.until(`document.querySelector('.thread__title')?.textContent === 'Superego'`, 'the same one again')
  if ((await t.call('superego-agent.ask')).id !== agent) t.fail('a second Superego')
  if ((await t.call('thread.list')).some((x) => x.facts?.['superego-agent'])) t.fail('Superego listed')
  // Cleared from its title bar: the same thread, empty again.
  await t.call('thread.send', { thread: agent, text: 'what is a profile?' })
  await t.until(`[...document.querySelectorAll('.msg--user')].some((m) => m.textContent.includes('what is a profile?'))`, 'asked Superego')
  // An outside agent's message shows as one; the user's doesn't.
  await t.call('action.run', { id: 'superego-agent.ask', params: { prompt: 'and from an agent?' }, exposure: 'outside' })
  await t.until(`[...document.querySelectorAll('.msg--user')].some((m) => m.textContent.includes('and from an agent?') && [...m.querySelectorAll('.attachment--chip')].some((c) => c.textContent === 'Outside agent') && !m.textContent.includes('<outside-agent>'))`, "an outside agent's message to Superego, marked")
  await t.check(`[...document.querySelectorAll('.msg--user')].find((m) => m.textContent.includes('what is a profile?')).querySelector('.superego-agent__outside') === null`, "the user's message marked as an outside agent's")
  await t.until(`(document.querySelector('.transcript')?.textContent.split('echo:').length ?? 0) > 2`, 'Superego answered both')
  await t.click('.superego-agent__clear')
  await t.until(`document.querySelector('.thread__title')?.textContent === 'Superego' && !document.querySelector('.msg--user')`, 'Superego cleared')
  await openRow(t, 'elsewhere')
  await t.until(`document.querySelector('.thread__title')?.textContent === 'elsewhere'`, 'back to a listed thread')
  await t.until(`Boolean(document.querySelector('.app__sidebar .psb-project .superego-list-item.is-selected')) && !${superego}.classList.contains('is-selected')`, 'its line lit, not Superego')

  // A thread's row pressed with the mouse: the sidebar takes the focus, and hands it on to the thread opened, without
  // wearing its ring in between.
  const sideRing = `getComputedStyle(document.querySelector('.app')).getPropertyValue('--side-ring').trim()`
  {
    const at = await t.run(`(() => { const r = document.querySelector('.app__sidebar .psb-other:not(.is-selected)').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
    t.contents().sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...at })
    await t.until(`document.activeElement?.matches('.app__sidebar .superego-list-item')`, "a thread's row pressed: the focus in the sidebar")
    if (await t.run(sideRing)) t.fail('a row pressed with the mouse: the sidebar ringed')
    t.contents().sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...at })
    await t.until(`document.activeElement?.matches('.composer textarea') && document.querySelector('.thread__title')?.textContent !== 'elsewhere'`, 'a row clicked: the focus on to its thread')
    await openRow(t, 'elsewhere')
    await t.until(`document.querySelector('.thread__title')?.textContent === 'elsewhere'`, 'back to the thread before')
  }

  // Focus: ⌘⌥← from the prompt goes to the sidebar, on the selected thread; ↓ moves along it; ⌘⌥→ comes back to the
  // thread itself; ⌃I goes to the prompt from anywhere, and esc leaves it for the thread. Wherever it is, it's drawn.
  // ⌃I is the Mac's: elsewhere Ctrl+I is ⌘I (the thread's details), and the prompt is focused as a click would.
  const toPrompt = async (label) => {
    if (process.platform === 'darwin') t.key('i', ['control'])
    else await t.run(`document.querySelector('.composer textarea').focus()`)
    await t.until(`document.activeElement?.matches('.composer textarea')`, label)
  }
  await t.run(`document.querySelector('.composer textarea').focus()`)
  t.key('Left', ['mod', 'alt'])
  await t.until(`document.activeElement?.matches('.app__sidebar .superego-list-item.is-selected')`, 'focus to the sidebar, on the selected thread')
  await t.until(sideRing, 'the sidebar ringed, reached from the keyboard')
  const ring = await t.run(`getComputedStyle(document.activeElement).outlineStyle`)
  t.key('Down', [])
  await t.until(`document.activeElement?.matches('.app__sidebar .superego-list-item:not(.is-selected)')`, 'down the sidebar')
  t.key('Right', ['mod', 'alt'])
  await t.until(`document.activeElement?.matches('.thread__scroll')`, 'focus back to the thread')
  t.key('Left', ['mod', 'alt'])
  // There before the prompt's asked for: off macOS that's a focus() in the page, which can run before a key sent
  // just ahead of it is handled, the key then taking the focus on from the prompt.
  await t.until(`document.activeElement?.matches('.app__sidebar .superego-list-item')`, 'focus to the sidebar again')
  await toPrompt('ctrl+i to the prompt')
  t.key('Escape', [])
  await t.until(`document.activeElement?.matches('.thread__scroll')`, 'esc from the prompt to the thread')
  await toPrompt('ctrl+i back to the prompt')
  if (ring !== 'solid') t.fail(`focus not drawn: ${ring}`)
  // Every column draws the focus it holds, the same way: a page's (whose own focus the window can't see), from the
  // keyboard and from a click into it, and a pane with nothing in it to focus but itself.
  const another = createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end('<body style="height:100vh">A page</body>') })
  await new Promise((resolve) => another.listen(0, '127.0.0.1', resolve))
  // The column wearing the ring, and the one brought forward (its title lit): focus moving into a column brings it.
  const ringed = (label) => t.until(`(() => {
    const ringed = [...document.querySelectorAll('.panes > [data-column]')].filter((c) => getComputedStyle(c).boxShadow.includes('0px 0px 0px 4px'))
    return ringed.length === 1 && (ringed[0].querySelector('.panes__label')?.textContent ?? 'thread') === ${JSON.stringify(label)}
  })()`, `only ${label} ringed`)
  const front = (label) => t.until(`(document.querySelector('.panes__tab.is-active .panes__label')?.textContent ?? 'thread') === ${JSON.stringify(label)}`, `${label} brought forward`)
  const closeBeside = () => t.run(`window.superego.call('local', 'pane.close', { thread: '${other}', pane: document.querySelector('[data-column]:not([data-column="thread"])').dataset.column })`)
  await t.call('pane.open', { thread: other, kind: 'browser', params: { url: `http://127.0.0.1:${another.address().port}/` } })
  await t.until(() => pageAt(`http://127.0.0.1:${another.address().port}/`), 'a page beside the thread')
  await t.run(`document.querySelector('.composer textarea').focus()`)
  await ringed('thread')
  // The page's keyboard, as the window gives it (a hidden window's view never has the system's focus to show).
  const shown = pageAt(`http://127.0.0.1:${another.address().port}/`)
  let given = 0
  const giveFocus = shown.focus
  shown.focus = function () { given++; return giveFocus.call(this) }
  t.key('Right', ['mod', 'alt'])
  await t.until(`document.activeElement?.matches('.web-view')`, 'cmd+alt+right into the pane')
  await ringed('Browser')
  await front('Browser')
  // The pane has the keyboard, not the page, and says so; Return passes it in.
  const hint = `[...document.querySelectorAll('.browser-hint')].some((h) => h.textContent === '${process.platform === 'darwin' ? '↩' : 'Enter'} to use the page')`
  await t.until(hint, 'the hint in the pane\'s header')
  await t.settled()
  if (given) t.fail('the page took the keyboard as its pane was focused')
  t.key('Return', [])
  await t.until(() => given === 1, 'return passes the keyboard into the page')
  await t.until(`!(${hint})`, 'the hint gone')
  // Shift+Escape is consumed before the page sees it; Return on the same wrapper goes back in.
  for (const type of ['keyDown', 'keyUp']) shown.sendInputEvent({ type, keyCode: 'Escape', modifiers: ['shift'] })
  await t.until(`document.activeElement?.matches('.web-view') && (${hint})`, 'Shift+Escape releases the page')
  await ringed('Browser')
  t.key('Return', [])
  await t.until(() => given === 2, 'Return re-enters the page')
  shown.focus = giveFocus
  // Out of it again: the page has the keyboard, so the window takes the key before it.
  for (const type of ['keyDown', 'keyUp']) shown.sendInputEvent({ type, keyCode: 'Left', modifiers: [MOD, 'alt'] })
  await t.until(`document.activeElement?.matches('.thread__scroll')`, 'cmd+alt+left out of the page')
  await ringed('thread')
  await front('thread')
  clickInto(t, pageAt(`http://127.0.0.1:${another.address().port}/`))
  await t.until(`document.activeElement?.matches('.web-view')`, 'a click into the page')
  await ringed('Browser')
  await front('Browser')
  await closeBeside()
  another.close()
  // ⌘⇧D: Changes (git's), beside the thread, its tab in the strip.
  t.key('D', ['mod', 'shift'])
  await t.until(`[...document.querySelectorAll('.strip__tab')].some((t) => t.textContent.startsWith('Changes'))`, 'cmd+shift+d: changes beside the thread')
  await t.run(`document.querySelector('.composer textarea').focus()`)
  t.key('Right', ['mod', 'alt'])
  await t.until(`document.activeElement?.matches('[data-column]:not([data-column="thread"])')`, 'cmd+alt+right to the pane itself')
  await ringed('Changes')
  await t.run(`document.querySelector('.composer textarea').focus()`)
  await ringed('thread')
  // A click on its title, as on the rest of its own parts, takes the focus into it.
  await t.mouse('.panes__label')
  await t.until(`document.activeElement?.matches('[data-column]:not([data-column="thread"])')`, 'a click on the title, into the pane')
  await closeBeside()
  await t.until(`!document.querySelector('.panes__tab')`, 'changes closed')
  // ⌃`: a terminal beside the thread (terminal's), its shell on the machine, with the focus; typed into and read back.
  t.key('`', ['control'])
  await t.until(`Boolean(document.querySelector('.terminal-pane__screen canvas')) && document.activeElement?.closest('.terminal-pane') !== null`, 'ctrl+`: a terminal with the focus')
  await ringed('Terminal')
  await t.until(`document.querySelector('.terminal-pane__screen').text().trim().length > 0`, "the shell's prompt")
  await t.run(`(() => { const screen = document.querySelector('.terminal-pane__screen')
    for (const ch of 'echo "smoke-$((2*21))"\\n') screen.dispatchEvent(new KeyboardEvent('keydown', { key: ch === '\\n' ? 'Enter' : ch, code: ch === '\\n' ? 'Enter' : '', bubbles: true, cancelable: true })) })()`)
  await t.until(`document.querySelector('.terminal-pane__screen').text().includes('smoke-42')`, "the shell's answer in the terminal")
  await closeBeside()
  await t.until(`!document.querySelector('.panes__tab')`, 'terminal closed')

  // Attachments: a file picked with Attach (under the box; on a phone, the + beside it) waits in the box, then goes with the message and shows under it.
  await t.run(`(() => {
    const input = document.querySelector('.dock input[type=file]')
    const files = new DataTransfer()
    files.items.add(new File(['# plan\\n'], 'plan.md', { type: 'text/markdown' }))
    input.files = files.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await t.until(`document.querySelector('.composer__files .attachment__name')?.textContent === 'plan.md'`, 'file waiting to be sent')
  await t.run(`document.querySelector('.composer textarea').focus()`)
  t.contents().insertText('read this')
  await t.until(`document.querySelector('.composer textarea').value === 'read this'`, 'text typed')
  t.key('Enter', [])
  await t.until(`[...document.querySelectorAll('.msg--user')].some((m) => m.textContent.includes('read this') && m.querySelector('.msg__files .attachment__name')?.textContent === 'plan.md') && !document.querySelector('.composer__files')`, 'file sent with the message')

  // Scrolling back: a thread longer than its watch holds pages in its earlier messages as the top comes near.
  const long = (await t.call('thread.start', { cwd: elsewhere, title: 'long' })).id
  for (let i = 0; i < 30; i++) {
    await t.call('thread.send', { thread: long, text: `message ${i}` })
    await t.until(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${long}').status.state === 'done')`, `long thread turn ${i}`)
  }
  await t.call('thread.seen', { thread: long })
  const scroller = `document.querySelector('[data-column="thread"] .thread__scroll')`
  // Opened, it lands at its end: every frame from the one its last message is drawn in shows its end, none of them on
  // the way there from the top (a glide). One frame may be seen before the view's kept it there, never painted so.
  // Watched for longer than the view takes to land (keep-end.ts's LAND_MAX_MS, 2s), by frames rather than a count of
  // them: a window off any screen (smoke's, under xvfb) draws about one a second. Its scrolls between frames are
  // watched too, so a glide shows even where its frames aren't drawn.
  const landing = async (label) => {
    await t.run(`(() => {
      const away = window.__landing = []; let since, done = false
      const shown = () => { const el = ${scroller}; return document.querySelector('.thread__title')?.textContent === 'long' && el?.querySelector('.transcript')?.textContent.includes('message 29') ? el : undefined }
      const from = (el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)
      document.addEventListener('scroll', (event) => { const el = shown(); if (!done && since !== undefined && event.target === el) away.push(from(el)) }, true)
      const tick = (now) => {
        const el = shown()
        if (el) { since ??= now; away.push(from(el)) }
        if (since !== undefined && now - since > 2_500 && away.length >= 3) { done = true; away.done = true } else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })()`)
    await openRow(t, 'long')
    const away = await t.until(`window.__landing.done && window.__landing`, `${label}: its frames`)
    if (away.slice(1).some((px) => px >= 40)) t.fail(`${label}: not landed at its end at once, px from it by frame: ${away.join(' ')}`)
  }
  await landing('the long thread opened')
  await t.until(`(() => { const el = ${scroller}; return el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 40 })()`, 'the long thread, at its end')
  await t.check(`!document.querySelector('.transcript').textContent.includes('echo: message 0')`, 'the whole long thread came at once')
  // Scrolled up a little, it stays there as more comes in, and follows again once back at its end.
  const wheelTo = async (deltaY) => { const r = await t.run(`(() => { const r = ${scroller}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 3 } })()`); t.wheel(r.x, r.y, { deltaY }) }
  const more = async (text) => {
    await t.call('thread.send', { thread: long, text })
    await t.until(`${scroller}.textContent.includes('echo: ${text}')`, `${text} answered`)
    return t.run(`(() => { const el = ${scroller}; return { top: el.scrollTop, away: el.scrollHeight - el.scrollTop - el.clientHeight } })()`)
  }
  const wasAt = await t.run(`${scroller}.scrollTop`)
  await wheelTo(-30)
  const put = await t.until(`(() => { const top = ${scroller}.scrollTop; return top < ${wasAt} && top })()`, 'scrolled up a little')
  const grown = await more('scrolled up')
  if (grown.top > put || grown.away < 60) t.fail(`scrolled up a little, it was pulled back down: from ${put} to ${JSON.stringify(grown)}`)
  // Turned until it's there: a wheel goes no further than the end last drawn, about a second behind in this window.
  await t.until(async () => { await wheelTo(5_000); return t.run(`(() => { const el = ${scroller}; return el.scrollHeight - el.scrollTop - el.clientHeight <= 1 })()`) }, 'scrolled back to its end')
  await more('followed again')
  await t.until(`(() => { const el = ${scroller}; return el.scrollHeight - el.scrollTop - el.clientHeight <= 1 })()`, 'followed again from its end')
  // Scrolled up a little again, one sent from its composer takes it back to its end.
  const end = await t.run(`${scroller}.scrollTop`)
  await wheelTo(-30)
  await t.until(`${scroller}.scrollTop < ${end}`, 'scrolled up a little again')
  await t.run(`document.querySelector('[data-column="thread"] .composer textarea').focus()`)
  t.text('sent from here')
  await t.until(`document.querySelector('[data-column="thread"] .composer textarea').value === 'sent from here'`, 'typed')
  t.key('Enter', [])
  await t.until(`(() => { const el = ${scroller}; return el.textContent.includes('echo: sent from here') && el.scrollHeight - el.scrollTop - el.clientHeight <= 1 })()`, 'one sent from its composer followed')
  // Each try scrolls to the top again: what's paged in above moves it down.
  await t.until(`(() => { const el = ${scroller}; el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); return document.querySelector('.transcript').textContent.includes('echo: message 0') && !document.querySelector('.transcript__more') })()`, 'scrolled back to the first message')
  // Scrolled up, the composer offers the way back down; taking it hides it again.
  await t.until(`Boolean(document.querySelector('[data-column="thread"] .dock__jump'))`, 'jump to bottom offered')
  await t.click('[data-column="thread"] .dock__jump')
  await t.until(`(() => { const el = ${scroller}; return el.scrollHeight - el.scrollTop - el.clientHeight < 40 && !document.querySelector('.dock__jump') })()`, 'jumped to the bottom')
  // Scrolled up, away and back again: a thread switched to opens at its end, as it always has.
  await t.until(`(() => { const el = ${scroller}; el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); return Boolean(document.querySelector('[data-column="thread"] .dock__jump')) })()`, 'scrolled up again')
  await openRow(t, 'elsewhere')
  await t.until(`document.querySelector('.thread__title')?.textContent === 'elsewhere'`, 'away to another thread')
  await landing('the long thread switched back to')

  // Scrolled up, what's being read moves only as far as it was scrolled: a picture above, read as it comes near and
  // taller than the room kept for it, doesn't push it down.
  writeFileSync(`${elsewhere}/tall.png`, picture(nativeImage, 600, 900, 40))
  const pictured = (await t.call('thread.start', { cwd: elsewhere, title: 'pictured' })).id
  for (const text of ['![tall](tall.png)', Array.from({ length: 26 }, (_, i) => `below ${i}`).join('\n\n')]) {
    await t.call('thread.send', { thread: pictured, text })
    await t.until(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${pictured}').status.state === 'done')`, 'a turn of the pictured thread')
  }
  await openRow(t, 'pictured')
  const frame = `[...${scroller}.querySelectorAll('.image-frame')].at(-1)`
  const reading = `[...${scroller}.querySelectorAll('p')].findLast((p) => p.textContent === 'below 25')`
  const places = () => t.run(`(() => { const top = ${scroller}.getBoundingClientRect().top, f = ${frame}.getBoundingClientRect(); return { above: top - f.bottom, height: f.height, reading: ${reading}.getBoundingClientRect().top } })()`)
  await t.until(`Boolean(${frame} && ${reading}) && (() => { const el = ${scroller}; return el.scrollHeight - el.scrollTop - el.clientHeight <= 1 })()`, 'the pictured thread, at its end')
  await t.settled()
  const opened = await places()
  await t.check(`${frame}.matches('.is-loading:not(.is-asked)')`, 'the picture above read before it was near')
  // To 400px short of it: near enough to be read (within a screenful), still out of sight. One turn of the wheel goes no
  // further than a screenful.
  const by = Math.round(opened.above - 400)
  await wheelTo(-by)
  await t.until(`${frame}.matches('.is-ready')`, 'the picture above, read as it came near')
  await t.settled()
  const read = await places()
  if (read.height - opened.height < 100) t.fail(`the picture took no more room once read: ${opened.height} to ${read.height}`)
  if (Math.abs(read.reading - opened.reading - by) > 2) t.fail(`scrolled up ${by}px with a picture read above, what's being read moved ${read.reading - opened.reading}px`)
  // Nor does one growing by just as much as it's scrolled up, mid-scroll: the browser moves it to where its end was, which
  // isn't back at its end.
  const up = await t.run(`(async () => {
    const el = ${scroller}, above = ${frame}, away = () => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)
    const frames = async () => { for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame) }
    el.scrollTop = el.scrollHeight - el.clientHeight - 300
    await frames()
    // Between frames, so the scroll is heard before the growth.
    await new Promise((done) => setTimeout(done))
    const from = away(), height = el.scrollHeight
    above.style.minHeight = above.offsetHeight + 300 + 'px'
    el.scrollTop -= 2
    el.scrollTop += 2
    await frames()
    return { from, away: away(), grown: el.scrollHeight - height }
  })()`)
  if (up.from !== 300 || up.grown !== 300 || up.away !== 300) t.fail(`scrolled up 300px, a picture above growing by as much took it from there: ${JSON.stringify(up)}`)

  // Suggestions: numbered over the composer once the agent has answered (the echo model echoes them back from the
  // message). ⌃n (Alt+n off macOS) sends the one with that number, from the thread as from the prompt; a number past them does nothing.
  const suggesting = (await t.call('thread.start', { cwd: elsewhere, title: 'suggesting' })).id
  await t.call('thread.send', { thread: suggesting, text: 'next? ["Run the tests", "Commit this"]' })
  await openRow(t, 'suggesting')
  await t.until(`[...document.querySelectorAll('.suggestions__item')].map((b) => b.textContent).join('|') === '${process.platform === 'darwin' ? '⌃1Run the tests|⌃2Commit this' : 'Alt+1Run the tests|Alt+2Commit this'}'`, 'suggestions with their keys')
  await t.run(`document.querySelector('[data-column="thread"] .thread__scroll').focus()`)
  const sent = `[...document.querySelectorAll('.msg--user')].map((m) => m.textContent)`
  t.key('3', ['choice'])
  t.key('2', ['choice'])
  await t.until(`${sent}.some((t) => t.includes('Commit this') && !t.includes('['))`, 'choice+2 sent the second suggestion')
  if (await t.run(`${sent}.length`) !== 2) t.fail(`choice+3 or choice+2 sent more: ${await t.run(`${sent}.join(' | ')`)}`)

  // Clicked, one is sent at once.
  const sentOnly = (text) => `${sent}.filter((t) => t.includes(${JSON.stringify(text)}) && !t.includes('[')).length`
  await t.call('thread.send', { thread: suggesting, text: 'next? ["Lint it", "Ship it"]' })
  await t.until(`document.querySelectorAll('.suggestions__item').length === 2 && document.querySelector('.suggestions__item')?.textContent.endsWith('Lint it')`, 'new suggestions')
  await t.run(`[...document.querySelectorAll('.suggestions__item')].find((b) => b.textContent.endsWith('Ship it')).classList.add('smoke-ship')`)
  await t.mouse('.smoke-ship')
  await t.until(`${sentOnly('Ship it')} === 1`, 'a clicked suggestion sent')
  // Right-clicked: Edit before sending puts it in the box, unsent; Send sends it.
  await t.call('thread.send', { thread: suggesting, text: 'next? ["Bump the version", "Tag it"]' })
  await t.until(`document.querySelectorAll('.suggestions__item').length === 2 && document.querySelector('.suggestions__item')?.textContent.endsWith('Bump the version')`, 'more suggestions')
  const menu = `[...document.querySelectorAll('.superego-menu .superego-menu__item')].map((i) => i.textContent).join('|')`
  await t.mouse('.suggestions__item', { button: 'right' })
  await t.until(`${menu} === 'Send|Edit before sending'`, "a suggestion's menu on a right-click")
  await t.click('.superego-menu__item', 'Edit before sending')
  await t.until(`document.querySelector('[data-column="thread"] .composer textarea')?.value === 'Bump the version'`, 'Edit before sending filled the box')
  if (await t.run(sentOnly('Bump the version'))) t.fail('Edit before sending sent it')
  await t.run(`(() => { const ta = document.querySelector('[data-column="thread"] .composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, ''); ta.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await t.until(`document.querySelectorAll('.suggestions__item').length === 2`, 'suggestions back with the box empty')
  await t.run(`[...document.querySelectorAll('.suggestions__item')].find((b) => b.textContent.endsWith('Tag it')).classList.add('smoke-tag')`)
  await t.mouse('.smoke-tag', { button: 'right' })
  await t.until(`${menu} === 'Send|Edit before sending'`, "the other suggestion's menu")
  await t.click('.superego-menu__item', 'Send')
  await t.until(`${sentOnly('Tag it')} === 1`, 'Send in the menu sent it')
}
