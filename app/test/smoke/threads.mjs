// A fresh home: no setup page with a model that works, a first thread with the user's profile UI, typing, skills, a web link in a pane,
// and a replayed agent that asks, with follow-ups queued meanwhile.
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { asProject, copyRef, home, openRow, pageAt, row } from './common.mjs'

/**
 * Files from disk dropped on the message box: with ⌥ held, their paths typed (the preload's `pathForFile`, which only a
 * real file on disk has: put in a file field of the test's own through the debugger); without, attached.
 */
async function dropFiles(t) {
  const dir = join(process.env.SUPEREGO_HOME, 'drop here')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'a.txt'), 'dropped\n')
  await t.run(`document.body.append(Object.assign(document.createElement('input'), { type: 'file', multiple: true, id: 'smoke-drop', hidden: true }))`)
  // Its own debugger, let go after: the profile area attaches one of its own.
  const debug = t.contents().debugger
  debug.attach()
  const { root } = await debug.sendCommand('DOM.getDocument', {})
  const { nodeId } = await debug.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#smoke-drop' })
  await debug.sendCommand('DOM.setFileInputFiles', { nodeId, files: [join(dir, 'a.txt'), dir] })
  debug.detach()
  const drop = (alt) => t.run(`(() => {
    const files = new DataTransfer()
    for (const file of document.querySelector('#smoke-drop').files) files.items.add(file)
    document.querySelector('.composer textarea').dispatchEvent(new DragEvent('drop', { dataTransfer: files, altKey: ${alt}, bubbles: true, cancelable: true }))
  })()`)
  await t.type('.composer textarea', 'see')
  await drop(true)
  const typed = `see ${JSON.stringify(join(dir, 'a.txt'))} ${JSON.stringify(dir)} `
  await t.until(`document.querySelector('.composer textarea').value === ${JSON.stringify(typed)} && !document.querySelector('.composer__files .attachment:not(.composer-item)')`, 'paths typed for files dropped with ⌥')
  await t.run(`document.querySelector('#smoke-drop').remove()`)
  await t.type('.composer textarea', '')
}

/**
 * A thread link: ⌘-click shows it in a pane beside, read-only (its question there, answerable; no composer; a bar
 * saying so); Open thread there shows it in full, a step back/forward goes over; a plain click shows it in full.
 * Left as it was found: `asking` shown, `from` with no pane.
 */
async function besideReadOnly(t, from, asking) {
  // Answered by the scripted model, not the recorded one: its turns are the asking thread's.
  await t.call('settings.set', { key: 'agent.model', value: 'faux/faux-1' })
  await openRow(t, 'hello from smoke')
  await t.call('thread.send', { thread: from, text: `See [the asking one](thread:${asking})` })
  await t.until(`document.querySelector('[data-column="thread"] .transcript')?.textContent.includes('echo: See')`, 'the link sent, answered')
  await t.call('settings.set', { key: 'agent.model', value: 'replay/replay' })
  const link = `document.querySelector('[data-column="thread"] .transcript a.thread-ref[href="thread:${asking}"]')`
  await t.until(`Boolean(${link})`, 'a link to the asking thread')
  await t.run(`${link}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))`)
  const pane = `document.querySelector('.thread-pane')`
  await t.until(`${pane}?.querySelector('.ask')?.textContent.includes('Which colour?') && ${pane}.querySelector('.thread-pane__bar')?.textContent.includes('Shown here, read-only')`, '⌘-click: the thread beside, read-only, its question there')
  await t.check(`!${pane}.querySelector('.dock, .composer') && ${pane}.querySelectorAll('.ask-option:not(:disabled)').length === 2 && !${pane}.querySelector('.ask-option__key')?.textContent`, 'the pane has a composer, or its options no buttons (or ⌃ keys)')
  await t.check(`!document.querySelector('[data-column="thread"] .dock .answering')`, '⌘-click showed the thread itself')
  await t.click('.thread-pane__open', 'Open thread')
  await t.until(`document.querySelector('.dock .answering')?.textContent.includes('Which colour?') && !${pane}`, 'Open thread: shown in full, its composer answering')
  t.key('[')
  await t.until(`!document.querySelector('.dock .answering') && Boolean(${pane})`, 'back: the thread it was beside, the pane still there')
  await t.run(`${link}.click()`)
  await t.until(`Boolean(document.querySelector('.dock .answering')) && !${pane}`, 'a plain click: shown in full')
  const panes = (await t.call('thread.list')).find((x) => x.id === from).panes ?? []
  for (const p of panes.filter((p) => p.kind === 'thread')) await t.call('pane.close', { thread: from, pane: p.id })
}

export default async function threads(t, s) {
  // A model works (the scripted one): first-run setup (setup.test.ts) doesn't show, and counts as done for good (see
  // the reopen).
  await t.until(`window.superego.call('local', 'settings.watch', {}).then((r) => r.value.values['onboarding.seen'] === true)`, 'setup done on a fresh home with a model')
  await t.until(`!document.querySelector('.setup') && Boolean(document.querySelector('.app__empty'))`, 'no setup page')
  await t.check(`!document.querySelector('.thread__copy-ref')`, 'Copy ref in the title bar with no thread open')
  // Threads start in the home folder (smoke.sh): a project, so the sidebar lists them.
  await asProject(t, home)

  s.hello = (await t.call('thread.start', { title: '' })).id
  await t.call('thread.send', { thread: s.hello, text: 'hello from smoke' })
  await openRow(t, 'hello from smoke')
  await t.until(`document.querySelector('.transcript')?.textContent.includes('echo: hello from smoke')`, 'answer rendered')
  // The title bar's @ copies the thread's ref, as an @ mention writes it, with a check for a moment.
  await t.check(async () => await copyRef(t) === `@thread:${s.hello}`, `Copy ref copies @thread:${s.hello}`)
  // ⌘L: All threads, one flat list over the window, newest first under a day's header, each row ending with where it
  // lives; typing finds one, ⏎ opens it, Escape closes it with the sidebar as it was.
  t.key('l')
  await t.until(`document.querySelector('.all-threads .palette__group')?.textContent === 'Today'
    && [...document.querySelectorAll('.all-threads .navigator__row')].some((li) => li.querySelector('.palette__title')?.textContent === 'hello from smoke' && Boolean(li.querySelector('.all-threads__place')))`, 'All threads, by day, each saying where it lives')
  await t.type('.all-threads .palette__input', 'hello from')
  await t.until(`document.querySelector('.all-threads .navigator__row.is-active .palette__title')?.textContent === 'hello from smoke'`, 'found by its title')
  t.key('Escape', [])
  await t.until(`!document.querySelector('.all-threads') && Boolean(document.querySelector('.app__sidebar .psb'))`, 'All threads closed, the sidebar as it was')
  await t.until(`document.querySelector('.thread__profile')?.textContent === 'default'`, "the user's default profile, shown in the header")
  await t.until(`document.querySelector('.smoke-badge')?.textContent === 'profile ui: hello from smoke'`, "the profile's own UI, loaded at runtime")
  // A thread of another profile, never shown: its profile's UI marks its row in the sidebar all the same.
  await t.call('thread.start', { title: 'marked thread', profile: 'marked' })
  await t.until(`${row('marked thread')}?.querySelector('.smoke-mark')?.textContent === 'marked: marked thread'`, "a listed thread's profile UI, loaded without opening it")
  await t.until(`[...document.querySelectorAll('.extension-failed')].some((e) => e.textContent.includes('badge failed to draw') && e.textContent.includes('smoke crash'))`, 'a view that throws, contained in its place')
  await t.run(`globalThis.__smokeFixed = true; [...document.querySelectorAll('.extension-failed')].find((e) => e.textContent.includes('badge failed')).querySelector('button').click()`)
  await t.until(`document.querySelector('.smoke-fixed') && !document.querySelector('.extension-failed')`, 'drawn again on Retry')
  await t.type('.composer textarea', 'typed message', { enter: true })
  await t.until(`document.querySelector('.transcript')?.textContent.includes('echo: typed message')`, 'typed answer rendered')
  // The native menu is for content, as selection is (the preload's): a right-click on a message or in the composer goes
  // through to it; one on the chrome around them is cancelled, so it never shows there.
  const menu = await t.run(`['.msg--user', '.composer textarea', '.transcript', '.app__sidebar'].map((selector) => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    document.querySelector(selector).dispatchEvent(event)
    return event.defaultPrevented
  }).join()`)
  if (menu !== 'false,false,true,true') t.fail(`native menu on content only, not chrome: ${menu}`)

  // Naming a skill: $ offers this machine's skills as you type; ⇥ takes one, and the message carries it.
  await t.type('.composer textarea', 'try $smo')
  await t.until(`document.querySelector('.completions')?.textContent.includes('$smoke-skill') && document.querySelector('.completions').textContent.includes('Checks the smoke.')`, 'skills offered')
  await t.run(`document.querySelector('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))`)
  await t.until(`document.querySelector('.composer textarea').value === 'try $smoke-skill ' && !document.querySelector('.completions')`, 'skill taken')
  await t.run(`document.querySelector('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`)
  await t.until(`[...document.querySelectorAll('.attachment--chip')].some((chip) => chip.textContent.includes('smoke-skill'))`, 'skill sent with the message')
  await dropFiles(t)

  // A web link in the thread: the button beside it opens the page in a pane, not the browser, even a page that refuses
  // to be framed (as most sites do).
  const site = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'; default-src 'self'" })
    res.end('<title>framed page</title><p>hello')
  })
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve))
  const page = `http://127.0.0.1:${site.address().port}/page`
  await t.call('thread.send', { thread: s.hello, text: `see ${page}` })
  await t.until(`Boolean(document.querySelector('.md a[href="${page}"] + .md__pane-link'))`, 'pane button beside a web link')
  await t.click(`.md a[href="${page}"] + .md__pane-link`)
  await t.until(`Boolean(document.querySelector('.browser-frame .web-view'))`, 'link opened in a Browser pane')
  await t.until(() => pageAt(page)?.isLoading() === false && pageAt(page).getTitle() === 'framed page', 'a page that refuses framing, loaded in its pane')
  site.close()
  // ⌃O lists the links the thread drew (each claimed by what opens it): the web page and the thread it names.
  await t.call('thread.send', { thread: s.hello, text: `From [this thread](thread:${s.hello})` })
  // Listed as the transcript is as the list opens: once the link is drawn.
  await t.until(`Boolean(document.querySelector('.md a[href="thread:${s.hello}"]'))`, 'the thread link drawn')
  t.key('o', ['control'])
  await t.until(`(() => { const items = [...document.querySelectorAll('.links .palette__list li')].map((li) => li.textContent); return items.some((t) => t.includes('127.0.0.1')) && items.some((t) => t.includes('this thread')) })()`, 'links listed')
  t.key('Escape', [])
  await t.until(`!document.querySelector('.links')`, 'links closed')

  // agent-ui: a replayed agent asks; the question shows at the end of the transcript, a line about it above the
  // composer, and the thread as needing you; an answer from the card reaches it, and it carries on.
  await t.call('settings.set', { key: 'agent.model', value: 'replay/replay' })
  const asking = (await t.call('thread.start', {})).id
  await t.call('thread.send', { thread: asking, text: 'pick a colour' })
  await openRow(t, 'pick a colour')
  await t.until(`document.querySelector('.thread .ask')?.textContent.includes('Which colour?') && document.querySelector('.dock .answering')?.textContent.includes('Which colour?')`, 'question in the transcript, a line above the composer')
  await t.until(`Boolean(${row('pick a colour')}?.querySelector('.superego-status--question'))`, 'thread marked as asking')
  await besideReadOnly(t, s.hello, asking)
  // Sent while it's busy, a follow-up shows at once as waiting over the composer, and goes in when the agent is done;
  // one taken back with its × never does.
  const queued = (text) => `[...document.querySelectorAll('.queued-row')].find((r) => r.textContent.includes(${JSON.stringify(text)}))`
  await t.call('thread.send', { thread: asking, text: 'then paint it', whenBusy: 'followUp' })
  await t.until(`${queued('then paint it')}?.textContent.includes('Queued')`, 'follow-up shown as queued')
  await t.call('thread.send', { thread: asking, text: 'never mind this', whenBusy: 'followUp' })
  await t.until(`document.querySelectorAll('.queued-row').length === 2`, 'second follow-up queued')
  await t.run(`${queued('never mind this')}.querySelector('.queued-row__remove').click()`)
  await t.until(`document.querySelectorAll('.queued-row').length === 1`, 'follow-up taken back')
  // One sent now steers: it goes in after the step (the question answered), ahead of the follow-up.
  await t.call('thread.send', { thread: asking, text: 'make it bold', whenBusy: 'followUp' })
  await t.until(`Boolean(${queued('make it bold')}?.querySelector('.queued-row__now'))`, 'follow-up offered to send now')
  await t.run(`${queued('make it bold')}.querySelector('.queued-row__now').click()`)
  await t.until(`${queued('make it bold')}?.textContent.includes('Steers after this step') && !${queued('make it bold')}.querySelector('.queued-row__now')`, 'sent now: steers')
  await t.run(`[...document.querySelectorAll('.ask button')].find((b) => b.querySelector('.ask-option__label')?.textContent === 'blue').click()`)
  await t.until(`!document.querySelector('.ask') && !document.querySelector('.answering') && document.querySelector('.agent-ui-asked')?.textContent.includes('blue') && document.querySelector('.transcript').textContent.includes('Blue it is.')`, 'answered, agent carried on')
  await t.until(`(() => { const text = document.querySelector('.transcript').textContent; return text.includes('make it bold') && text.indexOf('make it bold') < text.indexOf('Blue it is.') })()`, 'the one sent now went in after the step, before the answer')
  await t.until(`!document.querySelector('.queued-row') && document.querySelector('.transcript').textContent.includes('then paint it') && document.querySelector('.transcript').textContent.includes('Noted for later.') && !document.querySelector('.transcript').textContent.includes('never mind this')`, 'queued follow-up went in, the one taken back not')
  // Left on the scripted model, as found: what runs after answers with it (images replays the agent's next turns itself).
  await t.call('settings.set', { key: 'agent.model', value: 'faux/faux-1' })
}
