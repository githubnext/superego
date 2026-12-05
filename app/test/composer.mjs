// Screenshots of the composer and what's around it (run by `test/look.sh <dir> composer`): idle with suggestions, a
// file waiting, more typed than the box holds (scrolled to its end: the scrollbar down the box's edge, above Send and
// Steer), the agent working with messages queued and one typed to steer, ↑ reaching a queued message then a sent one, questions waiting (two options and five), archived, @ mentions
// offered and sent, and the narrow layout; light and dark. Into $SUPEREGO_SHOWCASE_OUT.
import { openApp } from './harness.mjs'
import { writeFileSync } from 'node:fs'

// Its own recorded agent, in place of the showcase's, written before the daemon starts and reads it.
const call = (id, name, args) => ({ type: 'toolCall', id, name, arguments: args })
const turn = (content) => ({ content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })
const turns = [
  // Working: a few steps, then one that runs long.
  turn([{ type: 'text', text: 'Searching for where the focus is set.' }, call('w1', 'bash', { command: 'grep -rn Date src | head -5' }), call('w2', 'read', { path: 'package.json' })]),
  turn([{ type: 'text', text: 'Running the whole suite now.' }, call('w3', 'bash', { command: 'sleep 600' })]),
  // A question with two options, then one with five, their descriptions long enough to wrap.
  turn([call('q1', 'ask_user', { question: 'Which save format should loading read first?', options: ['Beta saves', 'New saves'] })]),
  turn([call('q2', 'ask_user', { question: 'Local `main` is 29 commits ahead of `origin/main`, and only 7 are mine. What should I push?', options: [
    { label: 'All of local main', description: 'Merge the last tweak, run the full test suite (and smoke) on main, then push main to origin' },
    { label: 'Only mine', description: 'Put my commits onto origin/main in a branch of their own, test, and push just those, leaving the other threads\' merges for their batch' },
    { label: "Don't push yet", description: 'Merge to local main only' },
    { label: 'Ask the lead' },
    { label: 'Something else', description: 'Say what in your own words' },
  ] })]),
]
// The echo model by default (suggestions come from it: it echoes them back), the recording offered beside it.
process.env.SUPEREGO_REPLAY = process.env.SUPEREGO_MODEL.slice('replay:'.length)
process.env.SUPEREGO_MODEL = 'faux'
writeFileSync(process.env.SUPEREGO_REPLAY, turns.map((message) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', ...message } })).join('\n') + '\n')

// More than the box holds.
const LONG = Array.from({ length: 14 }, (_, i) => `Paragraph ${i + 1}: loading reads a beta save's leftAt as milliseconds, but the beta wrote seconds.`).join('\n\n')

await openApp({ name: 'composer', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  const [width, height] = (process.env.LOOK_SIZE ?? '1100x760').split('x').map(Number)
  await t.resize(width, height)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  // A project of its folder: the sidebar lists its threads.
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  const both = async (name) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
      await t.shot(`${name}-${theme}`)
    }
  }
  // The phone layout: the page laid out at a phone's width, as a browser on one would (the window can't get that narrow).
  const emulation = t.contents().debugger
  if (!emulation.isAttached()) emulation.attach()
  const phone = async (name) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await emulation.sendCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 2, mobile: true })
      await until(`innerWidth === 390`, 'a phone’s width')
      await run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
      await t.shot(`${name}-${theme}`)
      await emulation.sendCommand('Emulation.clearDeviceMetricsOverride')
      await until(`innerWidth === ${width}`, 'the window’s width again')
    }
  }
  const state = (id) => `window.superego.call('local', 'thread.list', {}).then((list) => list.find((s) => s.id === '${id}')?.status.state)`
  const create = (title) => run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: ${JSON.stringify(title)} }).then((t) => t.id)`)
  const submit = (id, text, whenBusy) => run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(text)}${whenBusy ? `, whenBusy: '${whenBusy}'` : ''} })`)
  const open = (title) => until(`(() => { const li = [...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.textContent.includes(${JSON.stringify(title)})); li?.click(); return Boolean(li) && document.querySelector('.thread__title')?.textContent === ${JSON.stringify(title)} })()`, `${title} shown`)
  const type = (text) => run(`(() => {
    const ta = document.querySelector('.composer textarea')
    ta.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, ${JSON.stringify(text)})
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)

  // Idle, with what to send next offered.
  const idle = await create('Beta players lose seeds')
  // A busy transcript first, to run behind the suggestions when scrolled.
  await submit(idle, Array.from({ length: 12 }, (_, i) => `Line ${i + 1}: loading reads a beta save's leftAt as milliseconds, but the beta wrote seconds, so every beta player comes back to exactly a day's seeds.`).join('\n\n'))
  await until(`${state(idle)}.then((s) => s === 'done')`, 'busy transcript answered')
  // One runs a skill (look.sh's `commit`), written as a model may: it's offered as `$commit`.
  await submit(idle, 'What next? ["Run the tests", "/commit the offline fix", "Write a test for a save left the night the clocks go forward, and check a beta save too"]')
  await until(`${state(idle)}.then((s) => s === 'done')`, 'idle thread answered')
  await open('Beta players lose seeds')
  await until(`document.querySelectorAll('.suggestions__item').length === 3 && Boolean(document.querySelector('.superego-context:nth-child(2) > .suggestions__item .suggestions__skill'))`, 'suggestions, one a skill')
  await both('idle-suggestions')
  // One hovered, the transcript scrolled to run behind them: the pill stays solid over it.
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.hover('.superego-context:nth-child(2) > .suggestions__item')
    await run(`document.querySelectorAll('.thread__scroll').forEach((el) => el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true })))`)
    await run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 150 })`)
    await until(`Boolean(document.querySelector('.suggestions__item:hover'))`, 'a suggestion hovered')
    await t.shot(`idle-suggestion-hover-${theme}`)
  }
  await t.hover('.composer textarea')
  // A file waiting to go, with words typed.
  await run(`(() => {
    const input = document.querySelector('.dock input[type=file]')
    const files = new DataTransfer()
    files.items.add(new File(['# plan\\n'], 'plan.md', { type: 'text/markdown' }))
    input.files = files.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await until(`Boolean(document.querySelector('.composer__files .attachment'))`, 'file waiting')
  await type('Also read this plan')
  await both('idle-file')
  await type('')
  await run(`document.querySelector('.attachment__remove')?.click()`)
  await type(LONG)
  await run(`document.querySelector('.composer textarea').scrollTop = 1e6`)
  await both('idle-long')
  await type('')

  // The echo model, to go back to for the mentions below once the recording is used up.
  const echo = await run(`window.superego.call('local', 'settings.watch', {}).then((s) => s.value.values['agent.model'] ?? null)`)
  await run(`window.superego.call('local', 'settings.set', { key: 'agent.model', value: 'replay/replay' })`)
  // Working, a follow-up queued (to send now), a steer waiting for the step, and words typed to steer with.
  const working = await create('Focus ring disappears')
  await submit(working, 'The focus ring disappears when a pane opens beside. Find out why and fix it')
  await until(`window.superego.call('local', 'thread.list', {}).then(async (list) => list.find((s) => s.id === '${working}')?.status.state === 'working')`, 'working')
  await open('Focus ring disappears')
  // Its steps folded into one line, the long one among them: what it said along the way is under the fold, not drawn.
  await until(`document.querySelector('.transcript .steps--run .row__summary')?.textContent === 'Ran 2 commands and read a file'`, 'long step running')
  await submit(working, 'Then run the smoke test on main', 'followUp')
  await submit(working, 'Leave the e2e suite out of it', 'steer')
  await until(`document.querySelectorAll('.queued-row').length === 2`, 'a follow-up and a steer waiting')
  await type('also check split panes, not just beside')
  await both('working-queued')
  await phone('working-queued-narrow')
  // ↑ from the empty composer: the queued message at the bottom reached, its keys in its row; then your sent message, its keys under it.
  await type('')
  // As a window in front has it: the ring and keys show on what holds the focus.
  await t.emulateFocus()
  const up = async (n) => { for (let i = 0; i < n; i++) { t.key('Up', []); await new Promise((r) => setTimeout(r, 50)) } }
  await run(`document.querySelector('.composer textarea').focus()`)
  await until(`document.activeElement === document.querySelector('.composer textarea')`, 'the composer focused')
  await up(1)
  await until(`document.querySelector('.queued-row[data-reached]:focus') === document.querySelectorAll('.queued-row')[1]`, 'the bottom queued message reached')
  await both('working-queued-reached')
  await up(2)
  await until(`Boolean(document.querySelector('.msg--user[data-reached]:focus'))`, 'your sent message reached')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`working-sent-reached-${theme}`)
  }
  t.key('Escape', [])
  await until(`document.activeElement === document.querySelector('.composer textarea')`, 'back in the composer')
  await type(LONG)
  await run(`document.querySelector('.composer textarea').scrollTop = 1e6`)
  await both('working-long')
  await phone('working-long-narrow')
  await type('')
  await both('working')

  // A question waiting for an answer.
  const asking = await create('Pick an export')
  await submit(asking, 'Which export first?')
  await open('Pick an export')
  await until(`Boolean(document.querySelector('.ask'))`, 'question')
  await both('question')
  await phone('question-narrow')
  const asking5 = await create('Push what')
  await submit(asking5, 'Push it')
  await open('Push what')
  await until(`document.querySelectorAll('.ask .ask-option').length === 5`, 'five options')
  await both('question-five')
  await phone('question-five-narrow')

  // Archived: read only, with the way back.
  await run(`window.superego.call('local', 'thread.archive', { thread: '${idle}' })`)
  await run(`window.superego.call('local', 'thread.stop', { thread: '${working}' })`)
  await run(`window.superego.call('local', 'thread.stop', { thread: '${asking}' })`)
  await run(`window.superego.call('local', 'thread.stop', { thread: '${asking5}' })`)
  // Found in All threads with the archived (⌘L, then its Archived chip, ⌥A).
  t.key('l')
  await until(`Boolean(document.querySelector('.all-threads'))`, 'All threads')
  await run(`document.querySelector('.all-threads .navigator__foot > .navigator__chip:last-child').click()`)
  await until(`Boolean(document.querySelector('.all-threads .navigator__row.is-archived'))`, 'All threads, the archived in it')
  await run(`[...document.querySelectorAll('.all-threads .navigator__row.is-archived')].find((li) => li.textContent.includes('Beta players lose seeds')).click()`)
  await until(`!document.querySelector('.all-threads') && document.querySelector('.titlebar__archived')?.closest('.app__titlebar')?.textContent.includes('Beta players lose seeds')`, 'archived thread shown')
  await both('archived')
  await phone('archived-narrow')

  // Mentions: @ offers other threads, then the thread's files; sent, they show as links and the agent is told of them.
  await run(`window.superego.call('local', 'settings.set', { key: 'agent.model', value: ${JSON.stringify(echo)} })`)
  await create('Mention a thread')
  await open('Mention a thread')
  await type('Compare with @')
  await until(`document.querySelectorAll('.completions__item').length > 3`, 'threads and files offered')
  await both('mention-menu')
  await type('Compare with @whe')
  await until(`document.querySelector('.completions__item.is-active')?.textContent.startsWith('wheel.mjs')`, 'the file offered')
  await both('mention-file')
  await type(`Why does @thread:${working} keep failing in @src/wheel.mjs?`)
  await run(`document.querySelector('.composer__send').click()`)
  await until(`Boolean(document.querySelector('.transcript .thread-ref')) && Boolean(document.querySelector('.transcript .md__file'))`, 'the mentions drawn as links')
  await both('mention-sent')
})
