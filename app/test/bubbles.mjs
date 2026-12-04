// The user's own bubbles (run by `test/look.sh <dir> bubbles`): a message naming a skill (its chip under it) and a
// thread with a long title, the same mention without a chip, a long URL and a long unbroken word, each with a chip;
// checked that each bubble holds all it draws (a long mention truncated inside it), wide and on a phone, light and dark,
// into $SUPEREGO_SHOWCASE_OUT.
import { writeFileSync } from 'node:fs'
import { openApp, threadRow } from './harness.mjs'

// Its own recorded agent: a short answer to each message.
const home = process.env.SUPEREGO_HOME
const turns = `${home}/bubbles-turns.jsonl`
const turn = (text) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' } })
writeFileSync(turns, ['On it.', 'Told it.', 'Looked.', 'Noted.'].map(turn).join('\n') + '\n')
process.env.SUPEREGO_MODEL = `replay:${turns}`

const long = 'Consider this https://marc.md/design-agent-surfaces/ and the learnings we could take from it for the panes, the composer and the way a thread reports back'
const messages = (other) => [
  `$commit here then tell @thread:${other} to rebase on main`,
  `tell @thread:${other} to rebase on main`,
  `$review https://example.com/a/very/long/path/that/goes/on/and/on/without/a/single/space/in/it/anywhere/at/all?with=query&and=more`,
  `$release Supercalifragilisticexpialidociouslylongwordwithnobreaksanywhereinitwhatsoeveritjustkeepsgoingandgoing`,
]

// Every user bubble holds all it draws: each element in it inside its box (to half a pixel), and inside the transcript.
const contained = `(() => {
  const bubbles = [...document.querySelectorAll('.msg--user:not(.msg--by), .msg--by > .msg__bubble')]
  const out = []
  for (const bubble of bubbles) {
    const b = bubble.getBoundingClientRect()
    const column = bubble.closest('.transcript')?.getBoundingClientRect()
    if (column && (b.left < column.left - 0.5 || b.right > column.right + 0.5)) out.push(\`a bubble (\${bubble.textContent.slice(0, 40)}) spills out of the transcript\`)
    for (const el of bubble.querySelectorAll('*')) {
      const r = el.getBoundingClientRect()
      if (!r.width || !r.height) continue
      if (r.left < b.left - 0.5 || r.right > b.right + 0.5) out.push(\`\${el.className || el.tagName} (\${el.textContent.slice(0, 40)}) from \${Math.round(r.left)} to \${Math.round(r.right)}, outside its bubble's \${Math.round(b.left)}–\${Math.round(b.right)}\`)
    }
  }
  return { count: bubbles.length, out }
})()`

await openApp({ name: 'bubbles', timeout: 180_000, size: [1100, 760] }, async (t) => {
  const { run, until } = t
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const { id: other } = await t.call('thread.start', { cwd: project, title: long })
  const { id } = await t.call('thread.start', { cwd: project, title: 'Bubbles' })
  const done = `window.superego.call('local', 'thread.list', {}).then((list) => list.find((t) => t.id === '${id}')?.status.state === 'done')`
  for (const text of messages(other)) {
    await t.call('thread.send', { thread: id, text })
    await until(done, `an answer to "${text.slice(0, 30)}"`, 30_000)
  }
  await t.call('thread.seen', { thread: id })
  await until(`Boolean(${threadRow('Bubbles')})`, 'the thread listed')
  await run(`${threadRow('Bubbles')}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Bubbles'`, 'the thread shown')
  await until(`document.querySelectorAll('.msg--user').length === 4 && document.querySelectorAll('.msg--user .thread-ref').length === 2 && document.querySelectorAll('.msg--user .msg__files').length === 3`, 'the four messages, their mentions and chips drawn')
  const check = async (where) => {
    const { count, out } = await run(contained)
    if (count !== 4) t.fail(`${where}: ${count} bubbles, not 4`)
    if (out.length) t.fail(`${where}: ${out.join('; ')}`)
    // The long title truncated within it, not drawn whole.
    await t.check(`[...document.querySelectorAll('.msg--user .thread-ref__title')].every((el) => el.scrollWidth > el.clientWidth)`, `${where}: the long mention isn't truncated`)
  }
  const top = `document.querySelector('.msg--user').scrollIntoView({ block: 'start' })`
  await check('wide')
  await t.both('bubbles', top)
  // A phone's width (the window goes no narrower than 600: zoomed, its page is a phone's 375).
  await t.resize(600, 760)
  await t.zoom(1.6)
  await check('phone')
  await t.both('phone-bubbles', top)
  await t.both('phone-bubbles-end', `document.querySelectorAll('.msg--user')[3].scrollIntoView({ block: 'center' })`)
})
