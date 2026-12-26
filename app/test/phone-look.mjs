// The phone's look, for tuning it (run by `test/look.sh <dir> phone-look`): the web build in a browser window made an
// iPhone's (402×874 CSS px at 3×, a finger, the status bar's and home indicator's safe areas), paired by Web access to
// this home. The drawer open: the desktop sidebar itself, a touch bigger, 86% of the screen's width (its rows' states
// dressed on their way to the phone: one working on a branch of its own, one asking, one done, the rest quiet at their
// times); a line swiped open each way, and most of the way across; All threads from its ⌕, a full-height sheet, empty,
// with matches (the archived among them) and with none, the keyboard up; a thread with markdown, a code block and tool calls, words in the composer; the same with
// the keyboard up; the thread's menu; the New thread sheet, swiped down part way and asking to discard a file attached
// in (after checking the swipe: it follows the finger, springs back, closes past 30%, leaves a scrolled body to
// scroll, ends at the keyboard); the Diff pane's tab; Settings' list and a page of it (checked to keep its page, scroll
// and controls as the window widens and narrows again); the thread as a home-screen web app and in the iPhone app, each
// with its quirks (phone.mjs's `host`), checked to fill the screen and pad the bar's top once. In light and dark, into
// $SUPEREGO_SHOWCASE_OUT as drawer- (checked not to spill sideways), swipe- (a line swiped open), swipe-pin-, swipe-full- (held most of the way across), all-threads-, all-threads-search-, all-threads-none-, thread-, answer-, keyboard-, menu-, new-thread-, new-thread-advanced-, new-thread-swiping-, new-thread-discard-, pane-, pane-open- (the bar's Open pane), pane-opened- (its card scrolled to), settings-, settings-page-, host-standalone- and host-wrapper-<light|dark>.png.
import { openApp } from './harness.mjs'
import { KEYBOARD, openPhone, PHONE } from './phone.mjs'
import { threads } from './showcase/threads.mjs'

await openApp({ name: 'phone-look', timeout: 420_000 }, async (t) => {
  const { run, until } = t
  const step = (what) => console.log(`phone-look: ${what}`)
  step('the window')
  await until(`Boolean(document.querySelector('.app__empty'))`, 'the window')
  step('threads')
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  // A project of its folder: the sidebar lists its threads.
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  const state = (id) => `window.superego.call('local', 'thread.list', {}).then((list) => list.find((s) => s.id === '${id}')?.status.state)`
  const turnOn = async (id, text) => {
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
  for (const title of ['Name the hamsters', 'Retry the save sync with backoff', 'Check every hamster’s laps against the wheel’s own lap counter, day by day']) {
    await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: ${JSON.stringify(title)} })`)
  }
  // One put away, for All threads to find among the archived.
  const put = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: 'Import a hamster’s save from the beta' })`)
  await run(`window.superego.call('local', 'thread.archive', { thread: '${put.id}' })`)
  const id = ids[0]
  for (const each of ids) await run(`window.superego.call('local', 'thread.seen', { thread: '${each}' })`)
  await run(`window.superego.call('local', 'pane.open', { thread: '${id}', kind: 'diff' })`)
  const title = await run(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((t) => t.id === '${id}').title)`)

  step('the phone')
  // The threads' states as the drawer shows them, by title, dressed in every message from the daemon (a scripted model
  // can't hold a thread working or asking while the shots are taken).
  const { p, phone, cdp, metrics, shot, both, host } = await openPhone(t, { script: `(() => {
    const m = 60000, now = Date.now()
    const DRESS = {
      'Retry the save sync with backoff': { status: { state: 'working' }, facts: { worktrees: { branch: 'retry-backoff', path: '/home/me/hamster-farm-retry-backoff' } } },
      'Name the hamsters': { status: { state: 'blocked', kind: 'question', msg: 'Random names or your own?' }, ago: 3 * m },
      'Check every hamster’s laps against the wheel’s own lap counter, day by day': { status: { state: 'done', msg: 'Checked' }, ago: 12 * m },
      'Add a --fast flag to the simulator': { ago: 95 * m },
    }
    const dress = (value) => {
      if (Array.isArray(value)) return value.map((each) => {
        const as = each && typeof each === 'object' && typeof each.title === 'string' && each.status && DRESS[each.title]
        if (!as) return dress(each)
        const { ago = 0, facts, ...rest } = as
        return { ...each, ...rest, facts: { ...each.facts, ...facts }, activeAt: now - ago }
      })
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, dress(each)]))
      return value
    }
    const Native = WebSocket
    window.WebSocket = class extends Native {
      set onmessage(listen) {
        super.onmessage = (message) => {
          let data = message.data
          try { data = JSON.stringify(dress(JSON.parse(data))) } catch { /* not JSON: passed on as it came */ }
          listen({ data })
        }
      }
    }
  })()`, step })
  const tap = (selector, text) => p.click(selector, text)

  // A finger on a sheet: touch events dispatched in the page, as iOS sends them (touchstart on what's under it, the
  // moves and the end to the same target), a frame apart (a hidden window takes real touches only as it draws, every
  // second or so: too slow to tell a slow drag from a flick). A drag moves by `dy` in `steps`; held still a moment
  // before letting go, it's slow, not a flick; not let go, `release()` lets go later.
  const pull = ([x, y], dy, { steps = 12, stepMs = 16, hold = true, release = true } = {}) => p.run(`(async () => {
    const target = document.elementFromPoint(${x}, ${y})
    const send = (type, clientY, ended) => {
      const touch = new Touch({ identifier: 9, target, clientX: ${x}, clientY, pageX: ${x}, pageY: clientY, screenX: ${x}, screenY: clientY })
      target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: ended ? [] : [touch], targetTouches: ended ? [] : [touch], changedTouches: [touch] }))
    }
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const tick = () => new Promise((resolve) => { const c = new MessageChannel(); c.port1.onmessage = () => resolve(); c.port2.postMessage(0) })
    send('touchstart', ${y})
    for (let i = 1; i <= ${steps}; i++) { await (${stepMs} > 0 ? pause(${stepMs}) : tick()); send('touchmove', ${y} + ${dy} * i / ${steps}) }
    if (${hold}) await pause(250)
    window.letGo = () => send('touchend', ${y + dy}, true)
    if (${release}) window.letGo()
  })()`)
  const release = () => p.run(`window.letGo()`)
  // Where the sheet is: its top, its height, and how far back the app behind it stands (its scale, 1 at rest).
  const sheet = () => p.run(`(() => {
    const popup = document.querySelector('.superego-dialog--sheet')
    const indent = document.querySelector('.app__indent')
    const scale = new DOMMatrix(getComputedStyle(indent).transform).a
    if (!popup) return { open: false, scale }
    const r = popup.getBoundingClientRect()
    return { open: true, top: r.top, height: r.height, scale, asking: Boolean(document.querySelector('.superego-action-sheet')) }
  })()`)
  const bar = async () => { const s = await sheet(); return [PHONE.width / 2, Math.round(s.top + 30)] }
  const openNew = async () => {
    await p.run(`document.querySelector('.app__mobilebar [aria-label="New thread"]').click()`)
    await p.until(`Boolean(document.querySelector('.new-thread .composer textarea'))`, 'the New thread sheet')
    await p.settled()
  }
  // Swiping the New thread sheet down: it follows the finger (and resists going up), the app behind steps forward as
  // it goes; let go short of 30% of its height, it springs back; past it, or flicked, it closes. Holding a file
  // attached, it only tugs and asks; the prompt is a draft and doesn't hold it.
  const swipes = async () => {
    const rest = await sheet()
    if (!rest.open || !(rest.scale < 0.95)) t.fail(`the New thread sheet at rest, the app stepped back: ${JSON.stringify(rest)}`)
    const from = await bar()
    await pull(from, rest.height * 0.2, { release: false })
    const held = await sheet()
    const moved = held.top - rest.top
    if (Math.abs(moved - rest.height * 0.2) > 16) t.fail(`the sheet under the finger: ${JSON.stringify({ rest, held })}`)
    if (!(held.scale > rest.scale && held.scale < 1)) t.fail(`the app stepping forward as the sheet goes: ${JSON.stringify({ rest, held })}`)
    for (const appearance of ['light', 'dark']) {
      await t.theme(appearance, [p])
      await shot(`new-thread-swiping-${appearance}`)
    }
    await release()
    await p.settled()
    const back = await sheet()
    if (!back.open || Math.abs(back.top - rest.top) > 2) t.fail(`the sheet back where it was, let go at 20%: ${JSON.stringify({ rest, back })}`)
    // Up, it resists: it moves much less than the finger.
    await pull(from, -120, { release: false })
    const up = await sheet()
    await release()
    if (!(rest.top - up.top < 40)) t.fail(`the sheet resisting a drag up: ${JSON.stringify({ rest, up })}`)
    await p.settled()
    // Short of 30%, slowly: back. Past it: closed.
    await pull(await bar(), rest.height * 0.25)
    await p.settled()
    if (!(await sheet()).open) t.fail('the sheet open still, let go short of 30%')
    await pull(await bar(), rest.height * 0.36)
    await p.until(`!document.querySelector('.superego-dialog--sheet')`, 'the sheet closed, let go past 30%')
    await p.until(`new DOMMatrix(getComputedStyle(document.querySelector('.app__indent')).transform).a === 1`, 'the app forward again')
    // A flick: short and quick (MessageChannel ticks avoid hidden-window setTimeout coalescing that stretches 5×16ms to ~600ms).
    await openNew()
    await pull(await bar(), 80, { steps: 5, stepMs: 0, hold: false })
    await p.until(`!document.querySelector('.superego-dialog--sheet')`, 'the sheet closed by a flick')
    // From the body at its top, a drag down takes the sheet; scrolled down (made long enough to), it's the body's to
    // scroll (the page's touches don't scroll it: only that the sheet stays put is checked).
    await openNew()
    await pull([PHONE.width / 2, rest.top + rest.height * 0.6], rest.height * 0.4)
    await p.until(`!document.querySelector('.superego-dialog--sheet')`, 'the sheet closed from its body')
    await openNew()
    await p.run(`(() => {
      const body = document.querySelector('.superego-dialog--sheet .superego-dialog__body')
      body.firstElementChild.style.paddingBottom = '1200px'
      body.scrollTop = 300
    })()`)
    await pull([PHONE.width / 2, rest.top + rest.height * 0.6], rest.height * 0.4)
    await p.settled()
    const stayed = await sheet()
    if (!stayed.open || Math.abs(stayed.top - rest.top) > 2) t.fail(`the sheet staying, its body scrolled: ${JSON.stringify({ rest, stayed })}`)
    await p.run(`(() => {
      const body = document.querySelector('.superego-dialog--sheet .superego-dialog__body')
      body.firstElementChild.style.paddingBottom = ''
      body.scrollTop = 0
    })()`)
    // The keyboard up: the sheet ends where it starts (viewport.ts).
    await metrics(PHONE.height - KEYBOARD)
    await p.until(`document.documentElement.hasAttribute('data-keyboard')`, 'the page above the keyboard')
    await p.settled()
    const above = await p.run(`(() => { const r = document.querySelector('.superego-dialog--sheet').getBoundingClientRect(); return { bottom: r.bottom, height: innerHeight } })()`)
    if (Math.abs(above.bottom - above.height) > 1 || above.height > PHONE.height - KEYBOARD + 1) t.fail(`the sheet ending at the keyboard: ${JSON.stringify(above)}`)
    await metrics(PHONE.height)
    await p.until(`!document.documentElement.hasAttribute('data-keyboard')`, 'the keyboard down')
    // A file attached: a swipe asks; Keep Editing keeps it, Discard Changes closes it.
    await p.run(`(() => {
      const picker = document.querySelector('.new-thread input[type=file]')
      const files = new DataTransfer()
      files.items.add(new File(['Pip, Biscuit, Mochi'], 'names.txt', { type: 'text/plain' }))
      picker.files = files.files
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await p.until(`document.querySelector('.superego-dialog--sheet')?.hasAttribute('data-unsaved')`, 'the sheet holding a file')
    await pull(await bar(), rest.height * 0.5, { release: false })
    const tugged = await sheet()
    if (!(tugged.top - rest.top < rest.height * 0.15)) t.fail(`the sheet only tugging, holding changes: ${JSON.stringify({ rest, tugged })}`)
    await release()
    await p.until(`Boolean(document.querySelector('.superego-action-sheet'))`, 'asked whether to discard')
    await both('new-thread-discard')
    await p.run(`document.querySelector('.superego-action-sheet__cancel').click()`)
    await p.until(`!document.querySelector('.superego-action-sheet') && document.querySelector('.new-thread .attachment__name')?.textContent === 'names.txt'`, 'kept editing')
    await pull(await bar(), rest.height * 0.5)
    await p.until(`Boolean(document.querySelector('.superego-action-sheet__button--danger'))`, 'asked again')
    await p.run(`document.querySelector('.superego-action-sheet__button--danger').click()`)
    await p.until(`!document.querySelector('.new-thread')`, 'New thread discarded')
    await p.run(`document.getElementById('phone-chrome')?.remove()`)
  }

  // The drawer: the desktop sidebar itself, a touch bigger, the thread peeking out beside it.
  const line = (text) => `[...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.textContent.includes(${JSON.stringify(text)}))`
  await p.until(`Boolean(document.querySelector('.app__mobilebar'))`, 'the bar')
  await p.run(`document.querySelector('.app__mobilebar button').click()`)
  await p.until(`Boolean(${line('Name the hamsters')})`, 'the drawer, its threads')
  await both('drawer')
  // Never scrolled sideways; 86% of the screen's width; a thread's line 32 high.
  const drawn = await p.run(`(() => {
    const side = document.querySelector('.app__drawer > .app__sidebar')
    const line = side.querySelector('.psb-other')
    return { spill: side.scrollWidth - side.clientWidth, left: side.scrollLeft, share: side.getBoundingClientRect().width / innerWidth, line: line.getBoundingClientRect().height }
  })()`)
  if (drawn.spill > 0 || drawn.left) t.fail(`the drawer spilling sideways: ${JSON.stringify(drawn)}`)
  if (Math.abs(drawn.share - 0.86) > 0.02) t.fail(`the drawer ${Math.round(drawn.share * 100)}% of the screen's width, not 86%`)
  if (Math.abs(drawn.line - 32) > 1) t.fail(`a thread's line ${drawn.line} high in the drawer, not 32`)
  // Swipe actions, by a finger: a row swiped left and let go, open on More and Archive; another swiped right, open on
  // Pin; one swiped most of the way across and held, Archive stretched over it (let go back where it began). Touch
  // pointer events dispatched in the page: a hidden window takes real touches only as it draws, slower than a long press.
  const drag = (text, by, { from = 0.5, release = true } = {}) => p.run(`(async () => {
    const li = ${line(text)}
    const box = li.getBoundingClientRect()
    const x = box.left + box.width * ${from}, y = box.top + box.height / 2
    const at = (type, clientX) => li.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 7, isPrimary: true, clientX, clientY: y }))
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    at('pointerdown', x)
    for (let i = 1; i <= 12; i++) { at('pointermove', x + ${by} * i / 12); await pause(16) }
    // Still a moment before letting go: no flick.
    await pause(120)
    at('pointermove', x + ${by})
    if (${release}) at('pointerup', x + ${by})
    await pause(600)
    // Held: let go of later back where it began (\`back\`).
    window.swipeBack = () => { at('pointermove', x); at('pointerup', x) }
  })()`)
  const tapHead = () => p.run(`(() => {
    const head = document.querySelector('.app__sidebar .psb__title')
    const box = head.getBoundingClientRect()
    const init = { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 8, isPrimary: true, clientX: box.left + 20, clientY: box.top + box.height / 2 }
    head.dispatchEvent(new PointerEvent('pointerdown', init))
    head.dispatchEvent(new PointerEvent('pointerup', init))
  })()`)
  await drag('Name the hamsters', -120, { from: 0.8 })
  await p.until(`Boolean(document.querySelector('.threads-swipe.is-swiped .threads-swipe__actions--trailing'))`, 'a row swiped open on its trailing actions')
  await both('swipe')
  await drag('Retry the save sync', 90, { from: 0.2 })
  await p.until(`document.querySelectorAll('.threads-swipe.is-swiped').length === 1 && Boolean(document.querySelector('.threads-swipe.is-swiped .threads-swipe__actions--leading'))`, 'a row swiped open on Pin, the other closed')
  await both('swipe-pin')
  await tapHead()
  await p.until(`!document.querySelector('.threads-swipe.is-swiped')`, 'the open row closed by a tap elsewhere')
  await drag('Name the hamsters', -300, { from: 0.9, release: false })
  await p.until(`Boolean(document.querySelector('.threads-swipe__actions.is-armed'))`, 'Archive stretched')
  await both('swipe-full')
  await p.run(`window.swipeBack()`)
  await p.until(`!document.querySelector('.threads-swipe.is-swiped')`, 'the row back where it was')
  await new Promise((resolve) => setTimeout(resolve, 700))
  // All threads, from the drawer's ⌕: a full-height sheet over it all (the drawer shut); its field focused with the
  // keyboard up, empty; then typed, with matches (the archived among them, ⌥A's chip on); then with none.
  await p.run(`document.querySelector('.app__drawer .psb__find').click()`)
  await p.until(`Boolean(document.querySelector('.superego-dialog--sheet.all-threads')) && !document.querySelector('.app__drawer')`, 'All threads, a sheet')
  await p.settled()
  const tall = await p.run(`(() => { const r = document.querySelector('.superego-dialog--sheet.all-threads').getBoundingClientRect(); return r.height / innerHeight })()`)
  if (tall < 0.85) t.fail(`All threads a sheet ${Math.round(tall * 100)}% of the screen's height, not its whole`)
  await both('all-threads')
  const field = `document.querySelector('.all-threads .palette__input')`
  const typeIn = (text) => `(() => {
    const input = ${field}
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`
  await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  await p.run(`${field}.focus()`)
  await metrics(PHONE.height - KEYBOARD)
  await p.until(`document.documentElement.hasAttribute('data-keyboard')`, 'the keyboard up under All threads')
  await p.run(`document.getElementById('phone-home')?.remove()`)
  await p.run(`document.querySelector('.all-threads .navigator__foot > .navigator__chip:last-child').click()`)
  await p.run(typeIn('hamster'))
  await p.until(`document.querySelectorAll('.all-threads .navigator__row').length >= 3 && Boolean(document.querySelector('.all-threads .navigator__row.is-archived'))`, 'the matches, the archived among them')
  await both('all-threads-search')
  await p.run(typeIn('zebra'))
  await p.until(`document.querySelector('.all-threads .palette__none')?.textContent === 'Nothing matches'`, 'nothing found')
  await both('all-threads-none')
  await p.run(`${field}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await p.until(`!document.querySelector('.all-threads')`, 'All threads put away')
  await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false })
  await metrics(PHONE.height)
  await p.until(`!document.documentElement.hasAttribute('data-keyboard')`, 'the keyboard down')
  await p.run(`document.getElementById('phone-chrome')?.remove()`)
  await p.run(`document.querySelector('.app__mobilebar button').click()`)
  await p.until(`Boolean(${line('Name the hamsters')})`, 'the drawer again')
  // A thread: a task opened with its tool calls (an edit, a command), the answer's code block under it; words in the composer.
  await p.run(`${line(title.slice(0, 12))}.click()`)
  await p.until(`!document.querySelector('.app__drawer') && document.querySelectorAll('.transcript .msg').length >= 2`, 'the thread')
  await p.run(`(() => { const task = [...document.querySelectorAll('details.task')].find((d) => d.textContent.includes('Fixing the offline seeds')); if (task) task.open = true })()`)
  await p.until(`[...document.querySelectorAll('details.task[open] .step')].length > 0`, 'the task’s steps')
  await p.run(`[...document.querySelectorAll('details.task[open] details.step:not(.step--thinking):not([open])')].forEach((d) => { d.open = true })`)
  const view = `(() => {
    const edit = [...document.querySelectorAll('details.task[open] details.step')].find((d) => d.textContent.includes('Edited'))
    edit?.scrollIntoView({ block: 'start' })
    edit?.closest('.thread__scroll')?.scrollBy(0, -120)
    const textarea = document.querySelector('.composer textarea')
    if (textarea && !textarea.value) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, 'Now repair the saves that already hold NaN seeds')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    }
    document.activeElement?.blur()
  })()`
  await both('thread', view)
  // The answer's end: markdown and its code block.
  await both('answer', `document.querySelector('.thread__scroll').scrollTop = 1e6`)
  // The keyboard up: the page shrunk to what's above it (viewport.ts), a stand-in for the keyboard under it.
  await metrics(PHONE.height - KEYBOARD)
  await p.until(`document.documentElement.hasAttribute('data-keyboard')`, 'the page above the keyboard')
  await both('keyboard', `(() => {
    document.getElementById('phone-home')?.remove()
    document.querySelector('.thread__scroll').scrollTop = 1e6
  })()`)
  await metrics(PHONE.height)
  await p.until(`!document.documentElement.hasAttribute('data-keyboard')`, 'the keyboard down')
  await p.run(`document.getElementById('phone-chrome')?.remove()`)
  // The thread's menu, from its title.
  await tap('button.app__mobiletitle')
  await p.until(`!!document.querySelector('.thread-sheet')`, 'the thread’s menu')
  await both('menu')
  await p.run(`document.querySelector('.app__scrim--sheet').click()`)
  await p.until(`!document.querySelector('.thread-sheet')`, 'the menu closed')
  // New thread: from the drawer's head (the bar's trailing button opens a pane while a thread's shown).
  await p.run(`document.querySelector('.app__mobilebar button').click()`)
  await p.until(`Boolean(document.querySelector('.app__drawer .psb__new-thread'))`, 'the drawer, its New thread')
  await p.run(`document.querySelector('.app__drawer .psb__new-thread').click()`)
  await p.until(`Boolean(document.querySelector('.new-thread .composer textarea'))`, 'the New thread sheet')
  await both('new-thread', `document.activeElement?.blur()`)
  await p.run(`document.querySelector('.new-thread__disclosure').click()`)
  await p.until(`Boolean(document.querySelector('.new-thread__advanced[data-open] .worktrees-check'))`, 'Advanced open')
  await both('new-thread-advanced', `document.activeElement?.blur()`)
  await p.run(`document.querySelector('.new-thread__disclosure').click()`)
  await p.until(`!document.querySelector('.new-thread__advanced[data-open]')`, 'Advanced shut')
  await swipes()
  // The Diff pane, from its tab.
  await p.run(`[...document.querySelectorAll('.strip__tab')].find((tab) => tab.dataset.pane)?.click()`)
  await p.until(`!!document.querySelector('.git-changes, .diffs-file')`, 'the Diff pane')
  await both('pane')
  await p.run(`document.querySelector('.strip__tab:not([data-pane])')?.click()`)
  // Open pane, from the bar: the pane menu; a pane picked from it opens as a card in the row, scrolled to, in the middle.
  // Focus as a phone in use has it (a hidden window's page never has it): the pane opened takes it, which scrolls to it.
  await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  await p.until(`!document.querySelector('.app__drawer')`, 'the drawer shut')
  await tap('.app__mobilebar [aria-label="Open pane"]')
  await p.until(`Boolean(document.querySelector('.pane-open-menu [data-view]'))`, 'the pane menu')
  await both('pane-open')
  const columns = await p.run(`document.querySelectorAll('.panes--narrow > .panes__column').length`)
  await p.mouse('.pane-open-menu [data-view]:not([data-view="diff"])')
  await p.until(`document.querySelectorAll('.panes--narrow > .panes__column').length > ${columns}`, 'the pane opened')
  const last = `[...document.querySelectorAll('.panes--narrow > .panes__column')].sort((a, b) => a.offsetLeft - b.offsetLeft).at(-1)`
  await p.until(`(() => { const box = ${last}.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth })()`, 'its card scrolled to')
  await both('pane-opened')
  // The cards: the ground showing around the one in view, and its neighbour's edge.
  const cards = await p.run(`[...document.querySelectorAll('.panes--narrow > .panes__column')].map((c) => { const b = c.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right)] })`)
  if (!cards.some(([left, right]) => left > 0 && right < PHONE.width)) t.fail(`no card in view inset from the screen's edges: ${JSON.stringify(cards)}`)
  if (!cards.some(([left, right]) => (left < 0 && right > 0) || (left < PHONE.width && right > PHONE.width))) t.fail(`no neighbouring card's edge peeking in: ${JSON.stringify(cards)}`)
  await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false })
  await p.run(`document.querySelector('.strip__tab:not([data-pane])')?.click()`)
  // Settings: from the drawer's foot.
  await p.run(`document.querySelector('.app__mobilebar button').click()`)
  await p.until(`!!document.querySelector('.app__drawer .app__settings')`, 'the drawer')
  await p.run(`document.querySelector('.app__drawer .app__settings').click()`)
  await p.until(`!!document.querySelector('.settings__groups')`, 'Settings’ list')
  await both('settings')
  // A page of it: Workspace's.
  await tap('.settings__row', 'Workspace')
  await p.until(`!!document.querySelector('.settings--list .settings-section .setting')`, 'Settings → Workspace')
  await both('settings-page')
  // The window crossing to a wide one and back (an iPad turned, a browser widened) moves Settings' page rather than
  // drawing it afresh: the same control, the tab's page in the pane and back in the sheet, still scrolled.
  step('Settings across the width')
  await p.run(`document.querySelector('.superego-dialog__back').click()`)
  await tap('.settings__row', 'Appearance')
  await p.until(`!!document.querySelector('.settings--list [data-key="app.theme"]')`, 'Settings → Appearance')
  await p.run(`(() => {
    document.querySelector('[data-key="app.theme"] :is(button, input, select, [tabindex])').dataset.kept = ''
    document.querySelector('.settings--list .superego-dialog__body').scrollTop = 60
  })()`)
  await p.until(`document.querySelector('.settings--list .superego-dialog__body').scrollTop === 60`, 'Settings scrolled')
  await cdp.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1000, height: PHONE.height, deviceScaleFactor: PHONE.scale, mobile: true })
  await p.until(`!!document.querySelector('.settings--pane .settings__content [data-kept]')`, 'the same control in the wide pane')
  await metrics(PHONE.height)
  await p.until(`!!document.querySelector('.settings--list .settings__content [data-kept]')`, 'the same control in the sheet again')
  const page = await p.run(`document.querySelector('.settings--list .superego-dialog__title').textContent`)
  if (page !== 'Appearance') t.fail(`back on a phone, Settings shows ${JSON.stringify(page)}, not Appearance's page`)
  const top = await p.run(`document.querySelector('.settings--list .superego-dialog__body').scrollTop`)
  // Not to the same pixel: the page reflows at each width, and the browser keeps what was in view in view as it does.
  if (top < 30) t.fail(`back on a phone, Settings scrolled to ${top}, back near its top`)
  // The thread in each iPhone host: the page fills the screen (a home-screen web app's short window too: viewport.ts)
  // and pads its bar's top once, the home-screen web app's a little more to clear its status-bar blur
  // (data-status-blur), the iPhone app's not (its web view adds no inset or blur of its own, so none is drawn in).
  for (const kind of ['standalone', 'wrapper']) {
    step(`the ${kind} host`)
    await host(kind)
    await p.run(`document.querySelector('.app__mobilebar button').click()`)
    await p.until(`Boolean(${line(title.slice(0, 12))})`, 'the drawer')
    await p.run(`${line(title.slice(0, 12))}.click()`)
    await p.until(`!document.querySelector('.app__drawer') && document.querySelectorAll('.transcript .msg').length >= 2`, 'the thread')
    // The thread's own tab, not the pane it was left on (once the page has put back what it shows).
    await p.settled()
    await p.until(`(() => { const tab = document.querySelector('.strip__tab:not([data-pane])'); tab?.click(); return tab?.classList.contains('is-focused') })()`, 'the thread’s tab')
    await p.run(`document.querySelector('.thread__scroll').scrollTop = 1e6`)
    await p.settled()
    if (!(await p.run(`document.querySelector('.strip__tab:not([data-pane])').classList.contains('is-focused')`))) t.fail(`in the ${kind} host, the thread's tab left for a pane`)
    const pad = PHONE.top + (kind === 'standalone' ? 12 : 0)
    for (const appearance of ['light', 'dark']) {
      await t.theme(appearance, [p])
      await p.settled()
      const at = await p.run(`(async () => {
        const app = document.querySelector('.app').getBoundingClientRect()
        const bar = document.querySelector('.app__mobilebar')
        const box = bar.getBoundingClientRect()
        const button = bar.querySelector('button').getBoundingClientRect()
        return {
          blur: document.documentElement.hasAttribute('data-status-blur'), ios: await window.superego.ios?.capabilities(),
          app: [app.top, app.bottom], bar: [box.top, box.bottom], pad: parseFloat(getComputedStyle(bar).paddingTop), button: (button.top + button.bottom) / 2,
        }
      })()`)
      const wrong = [
        at.blur !== (kind === 'standalone') && `data-status-blur ${at.blur ? 'set' : 'unset'}`,
        JSON.stringify(at.ios) !== JSON.stringify(kind === 'wrapper' ? ['externalLinks'] : undefined) && `window.superego.ios ${JSON.stringify(at.ios)}`,
        (at.app[0] !== 0 || at.app[1] !== PHONE.height) && `the page from ${at.app[0]} to ${at.app[1]}, not the screen's 0 to ${PHONE.height}`,
        (at.bar[0] !== 0 || at.pad !== pad || at.bar[1] !== pad + 52) && `the bar from ${at.bar[0]} to ${at.bar[1]}, padded ${at.pad}, not 0 to ${pad + 52}, padded ${pad}`,
        Math.abs(at.button - (pad + 26)) > 2 && `the bar's buttons centred at ${at.button}, not ${pad + 26}`,
      ].filter(Boolean)
      if (wrong.length) t.fail(`in the ${kind} host (${appearance}): ${wrong.join('; ')}`)
      await shot(`host-${kind}-${appearance}`)
    }
  }
  await host()
  phone.destroy()
  await run(`window.superego.call('local', 'settings.set', { key: 'web.access', value: 'off' })`)
})
