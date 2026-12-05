// Screenshots of what the agent waits on, in the thread (run by `test/look.sh <dir> questions`): a question with a long
// context at the end of the transcript and the line above the composer about it, scrolled up to read it, then answered;
// three waiting at once (a form among them), and shown read-only beside another thread; a form alone; and on a phone. Light and dark. Into $SUPEREGO_SHOWCASE_OUT.
import { openApp, threadRow } from './harness.mjs'
import { writeFileSync } from 'node:fs'

const call = (id, name, args) => ({ type: 'toolCall', id, name, arguments: args })
const turn = (content) => ({ content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })
const CONTEXT = `I traced the lost seeds to how the two save formats write the time you left, and they disagree:

- **Beta saves** write \`leftAt\` in seconds since 1970. Loading reads it as milliseconds, so time away comes out as about fifty years, and the cap of a day hides it: every beta player gets exactly a day's seeds, however long they were gone.
- **New saves** write \`leftAt\` as an ISO time with no zone. It's read as local time and comes out right today, but it shifts by an hour across the summer-time change, which takes an hour of seeds from anyone who left the night the clocks went forward.

Fixing either is a few lines in \`src/save.mjs\`, but loading reads the beta save to seed the farm and the new one to fill it in, so whichever goes first decides which fix the other depends on. I'd rather not guess.`
const LAYOUT = [
  { type: 'choice', id: 'target', label: 'Where to', options: [{ label: 'Staging', value: 'staging', description: 'staging.hamsterfarm.dev' }, { label: 'Production', value: 'production', description: 'hamsterfarm.dev' }] },
  { type: 'switch', id: 'migrate', label: 'Migrate old saves first', default: true },
  { type: 'text', id: 'note', label: 'Note for the changelog', placeholder: 'Optional' },
]
const turns = [
  // One question with a long context, then the agent's answer once it's answered.
  turn([{ type: 'text', text: 'Looked into the lost seeds.' }, call('q1', 'ask_user', { question: `${CONTEXT}\n\nWhich save format should loading read first?`, options: [
    { label: 'Beta saves', description: 'Fix the seconds first; new saves add nothing' },
    { label: 'New saves', description: 'Seed from new saves, fix their summer-time shift first' },
    { label: 'Neither', description: 'Read both, keep the later one' },
  ] })]),
  turn([{ type: 'text', text: 'New saves first, then. Fixing the summer-time shift in `src/save.mjs`.' }]),
  // Three at once: a question, a form, a question.
  turn([
    { type: 'text', text: 'Three things before I cut the release.' },
    call('m1', 'ask_user', { question: 'The changelog has two entries about offline seeds. Merge them into one?', options: ['Merge them', 'Keep both'] }),
    call('m2', 'ask_ui', { title: 'Where should it deploy?', blocks: LAYOUT, submit: 'Deploy' }),
    call('m3', 'ask_user', { question: 'Tag it 0.9.1 or 0.10.0?', options: [{ label: '0.9.1', description: 'Only fixes' }, { label: '0.10.0', description: 'The save format changed shape' }] }),
  ]),
  // A form alone.
  turn([call('f1', 'ask_ui', { title: 'Where should it deploy?', blocks: LAYOUT, submit: 'Deploy' })]),
]
// Its own recorded agent, in place of the showcase's, written before the daemon starts and reads it.
writeFileSync(process.env.SUPEREGO_MODEL.slice('replay:'.length), turns.map((message) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', ...message } })).join('\n') + '\n')

await openApp({ name: 'questions', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  const [width, height] = (process.env.LOOK_SIZE ?? '1100x760').split('x').map(Number)
  await t.resize(width, height)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const toEnd = () => run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
  const both = async (name, before = toEnd) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await before()
      await t.shot(`${name}-${theme}`)
    }
  }
  const emulation = t.contents().debugger
  if (!emulation.isAttached()) emulation.attach()
  const phone = async (name) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await emulation.sendCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 2, mobile: true })
      await until(`innerWidth === 390`, 'a phone’s width')
      await until(`document.querySelector('.panes__column--thread').getBoundingClientRect().width <= innerWidth`, 'the thread laid out at the phone’s width')
      await toEnd()
      await t.shot(`${name}-${theme}`)
      await emulation.sendCommand('Emulation.clearDeviceMetricsOverride')
      await until(`innerWidth === ${width}`, 'the window’s width again')
    }
  }
  const create = (title) => run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: ${JSON.stringify(title)} }).then((t) => t.id)`)
  const submit = (id, text) => run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(text)} })`)
  const open = (title) => until(`(() => { const li = ${threadRow(title)}; li?.click(); return Boolean(li) && document.querySelector('.thread__title')?.textContent === ${JSON.stringify(title)} })()`, `${title} shown`)
  const cards = (n) => `document.querySelectorAll('.thread .ask').length === ${n}`

  // One question with a long context: at the end of the transcript, the line above the composer.
  const long = await create('Beta players lose seeds')
  await submit(long, 'Beta players lose seeds when they come back. Find out why.')
  await open('Beta players lose seeds')
  await until(`${cards(1)} && Boolean(document.querySelector('.dock .answering'))`, 'the question in the transcript')
  await both('question-long')
  // Scrolled up to read its context: nothing over it but the line.
  await both('question-long-reading', () => run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 420 })`))
  await phone('question-long-phone')
  // ↑ from the box highlights an option on the card.
  await run(`document.querySelector('.composer textarea').focus()`)
  t.key('Up', [])
  await until(`Boolean(document.querySelector('.ask-option.is-active'))`, 'an option highlighted')
  await both('question-long-highlighted')
  t.key('Escape', [])
  await until(`!document.querySelector('.ask-option.is-active')`, 'the highlight dropped')
  // Answered: it stays where it was asked, the answer marked, and the agent goes on.
  await run(`[...document.querySelectorAll('.ask .ask-option')].find((b) => b.querySelector('.ask-option__label').textContent === 'New saves').click()`)
  await until(`${cards(0)} && document.querySelector('.agent-ui-asked .is-picked')?.textContent.includes('New saves') && document.querySelector('.transcript').textContent.includes('New saves first, then.')`, 'answered')
  await both('question-answered')

  // Three at once: in the order asked, the composer answering the first.
  const three = await create('Cut the 0.9 release')
  await submit(three, 'Cut the release')
  await open('Cut the 0.9 release')
  await until(cards(3), 'three waiting')
  await both('question-three')
  await both('question-three-first', () => run(`document.querySelector('.answering__line').click()`).then(() => new Promise((r) => setTimeout(r, 600))))
  await phone('question-three-phone')
  // Shown read-only in a pane beside another thread (as a ⌘-clicked link shows it): the questions answerable there,
  // no composer; the bar says so, with its own pane (shown when it's opened) and Open thread.
  await run(`window.superego.call('local', 'pane.open', { thread: '${three}', kind: 'editor', params: { path: 'README.md' } })`)
  await open('Beta players lose seeds')
  const beside = await run(`window.superego.call('local', 'pane.open', { thread: '${long}', kind: 'thread', params: { thread: '${three}' } }).then((p) => p.id)`)
  await until(`document.querySelectorAll('.thread-pane .ask').length === 3 && document.querySelector('.thread-pane__panes')?.textContent.includes('Its pane shows')`, 'three waiting, beside, read-only')
  await both('question-beside')
  await run(`window.superego.call('local', 'pane.close', { thread: '${long}', pane: '${beside}' })`)

  // A form alone.
  const form = await create('Deploy it')
  await submit(form, 'Deploy it')
  await open('Deploy it')
  await until(`${cards(1)} && Boolean(document.querySelector('.ask .blocks'))`, 'the form in the transcript')
  await both('question-form')
  await phone('question-form-phone')

  await run(`window.superego.call('local', 'thread.stop', { thread: '${three}' })`)
  await run(`window.superego.call('local', 'thread.stop', { thread: '${form}' })`)
})
