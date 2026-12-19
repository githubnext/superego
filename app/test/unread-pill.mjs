// A phone's count of what's unread elsewhere (run by `test/look.sh <dir> unread-pill`): a thread shown at a phone's
// width with others answered and not seen, a ghost button at the right end of the composer's footer counting them; with
// the thread's suggestions over the box, without, and with the agent working (Queue and Stop before it); then tapped,
// the next unread shown (a headless window marks nothing seen, so the counts stay). Light and dark, into
// $SUPEREGO_SHOWCASE_OUT as unread-pill-suggestions-, unread-pill-, unread-pill-working- and
// unread-pill-tapped-<light|dark>.png.
import { writeFileSync } from 'node:fs'
import { openApp } from './harness.mjs'

// Its own recorded agent, for the one working: a step that runs long. The echo model for the rest: what's sent comes
// back, and a "What next? [...]" comes back as suggestions.
const turns = [{ content: [{ type: 'text', text: 'Running the whole suite now.' }, { type: 'toolCall', id: 'w1', name: 'bash', arguments: { command: 'sleep 600' } }], stopReason: 'toolUse' }]
process.env.SUPEREGO_REPLAY = process.env.SUPEREGO_MODEL.slice('replay:'.length)
process.env.SUPEREGO_MODEL = 'faux'
writeFileSync(process.env.SUPEREGO_REPLAY, turns.map((message) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', ...message } })).join('\n') + '\n')

await openApp({ name: 'unread-pill', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  const state = (id) => `window.superego.call('local', 'thread.list', {}).then((list) => list.find((s) => s.id === '${id}')?.status.state)`
  const start = async (title, text, until_ = 'done') => {
    const id = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: ${JSON.stringify(title)} }).then((t) => t.id)`)
    await run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(text)} })`)
    await until(`${state(id)}.then((s) => s === '${until_}')`, `${title} ${until_}`)
    return id
  }
  const open = (title) => until(`(() => { const li = [...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.textContent.includes(${JSON.stringify(title)})); li?.click(); return Boolean(li) && document.querySelector('.thread__title')?.textContent === ${JSON.stringify(title)} })()`, `${title} shown`)
  const type = (text) => run(`(() => {
    const ta = document.querySelector('.composer textarea')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, ${JSON.stringify(text)})
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)

  for (const title of ['Name the hamsters', 'Retry the save sync with backoff', 'Count the wheel’s laps']) await start(title, `Go: ${title}.`)
  await start('Beta players lose seeds', 'What next? ["Run the tests", "Fix the beta saves", "Write a test for a save left overnight"]')
  await start('Plain answer', 'Read the save loader and say what it does with leftAt.')

  const emulation = t.contents().debugger
  if (!emulation.isAttached()) emulation.attach()
  const toPhone = async () => {
    await emulation.sendCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 2, mobile: true })
    await until(`innerWidth === 390 && Boolean(document.querySelector('.app.is-narrow'))`, 'a phone’s width')
  }
  const phone = async (name) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
      await t.shot(`${name}-${theme}`)
    }
  }
  // At the footer's right end, whatever else is in it.
  const pill = `document.querySelector('.dock__footer-end > .unread-next:last-child')`

  await open('Beta players lose seeds')
  await until(`document.querySelectorAll('.suggestions__item').length === 3`, 'its suggestions')
  await toPhone()
  // The other four answered and not seen (the one opened first in the sidebar, Plain answer, among them).
  await until(`${pill}?.textContent === '4 unread'`, 'the count, of four')
  await phone('unread-pill-suggestions')
  await emulation.sendCommand('Emulation.clearDeviceMetricsOverride')

  await open('Plain answer')
  await toPhone()
  await until(`/^\\d unread$/.test(${pill}?.textContent ?? '') && !document.querySelector('.suggestions__item')`, 'the count alone')
  await phone('unread-pill')
  await emulation.sendCommand('Emulation.clearDeviceMetricsOverride')

  // The agent working, words typed: Queue and Stop, then the count.
  await run(`window.superego.call('local', 'settings.set', { key: 'agent.model', value: 'replay/replay' })`)
  await start('Run the suite', 'Run the whole suite.', 'working')
  await open('Run the suite')
  await toPhone()
  await type('then the smoke test')
  await until(`Boolean(document.querySelector('.dock__footer-end > .composer__queue + .composer__stop + .unread-next'))`, 'Queue, Stop, then the count')
  await phone('unread-pill-working')
  await type('')

  // Tapped: the next unread, as ⌘. goes.
  const before = await run(`document.querySelector('.app__mobiletitle-text')?.textContent`)
  await run(`${pill}.click()`)
  await until(`(() => { const now = document.querySelector('.app__mobiletitle-text')?.textContent; return Boolean(now) && now !== ${JSON.stringify(before)} })()`, 'the next unread shown')
  await phone('unread-pill-tapped')
})
