// Screenshots of an agent asking the user to dial in a look (run by `test/look.sh <dir> tuning`), with the real blocks:
// three looks of a release card as tiles side by side (`tuning-pick`); three lengths against a live preview, dragged and
// keyed (`tuning-lengths`); lengths, a colour, a switch and a choice, moved, then held for the original
// (`tuning-several`, `tuning-original`); and each answered, compactly in the transcript (`tuning-answered`). Light and
// dark. Into $SUPEREGO_SHOWCASE_OUT.
import { openApp, threadRow } from './harness.mjs'
import { writeFileSync } from 'node:fs'

const call = (id, name, args) => ({ type: 'toolCall', id, name, arguments: args })
const turn = (content) => ({ content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })

// Hamster Farm's release card, as a template: its looks come from the inputs.
const CARD = `<style>
.rc { margin: 0 auto; max-width: 300px; display: flex; flex-direction: column; align-items: flex-start; gap: 6px; padding: {{pad}}; border-radius: {{radius}};
  background: var(--superego-raised); color: var(--superego-text); font: 13px/1.45 var(--superego-font);
  box-shadow: 0 0 0 .5px var(--superego-border), 0 6px 16px -6px rgb(0 0 0 / .25); }
.rc.quiet { box-shadow: 0 0 0 .5px var(--superego-border); }
.rc.tinted { background: color-mix(in srgb, {{accent}} 11%, var(--superego-bg)); box-shadow: none; }
.tag { font-size: 11px; font-weight: 600; color: {{accent}}; background: color-mix(in srgb, {{accent}} 14%, transparent); padding: 1px 7px; border-radius: 999px; }
.title { font-size: {{size}}; font-weight: 600; letter-spacing: -.01em; line-height: 1.25; }
.body { color: var(--superego-muted); }
.more { color: {{accent}}; font-weight: 600; }
.more.show-false { display: none; }
</style>
<div class="rc {{surface}}"><span class="tag">0.10.0</span><span class="title">Offline seeds</span><span class="body">Hamsters keep planting while you’re away, up to a day’s worth.</span><span class="more show-{{link}}">Read the notes →</span></div>`
const LOOK = { accent: '--superego-accent', link: true }
const SPACE = [{ value: 4, label: 'space-1' }, { value: 8, label: 'space-2' }, { value: 12, label: 'space-3' }, { value: 16, label: 'space-4' }, { value: 24, label: 'space-5' }, { value: 32, label: 'space-6' }]
const ACCENTS = ['--superego-accent', { value: '--superego-machine-1', label: 'teal' }, { value: '--superego-machine-2', label: 'violet' }, { value: '--superego-machine-5', label: 'rose' }, { value: '--superego-machine-3', label: 'orange' }]

const PICK = [
  { type: 'markdown', text: 'Three takes for the changelog page, each the real card at its own values.' },
  { type: 'choice', id: 'look', style: 'side', options: [
    { label: 'Quiet', value: 'quiet', description: 'Hairline, small title', preview: { type: 'preview', id: 'card', html: CARD, values: { ...LOOK, pad: '12px', radius: '8px', size: '14px', surface: 'quiet' } } },
    { label: 'Roomy', value: 'roomy', description: 'More air, raised', preview: { type: 'preview', of: 'card', values: { ...LOOK, pad: '22px', radius: '16px', size: '18px', surface: 'raised' } } },
    { label: 'Tinted', value: 'tinted', description: 'Accent wash, no frame', preview: { type: 'preview', of: 'card', values: { ...LOOK, pad: '16px', radius: '12px', size: '15px', surface: 'tinted' } } },
  ] },
]
const LENGTHS = [
  { type: 'preview', html: CARD, values: { ...LOOK, surface: 'raised' } },
  { type: 'length', id: 'pad', label: 'Padding', stops: SPACE, default: 16 },
  { type: 'length', id: 'radius', label: 'Radius', max: 24, default: 12 },
  { type: 'length', id: 'size', label: 'Title size', min: 11, max: 28, default: 15 },
]
const SEVERAL = [
  { type: 'preview', html: CARD, values: { size: '16px' } },
  { type: 'length', id: 'pad', label: 'Padding', stops: SPACE, default: 16 },
  { type: 'length', id: 'radius', label: 'Radius', max: 24, default: 12 },
  { type: 'color', id: 'accent', label: 'Accent', swatches: ACCENTS, free: true },
  { type: 'switch', id: 'link', label: 'Read more link', default: true },
  { type: 'choice', id: 'surface', label: 'Surface', options: [{ label: 'Quiet', value: 'quiet' }, { label: 'Raised', value: 'raised' }, { label: 'Tinted', value: 'tinted' }], default: 'raised' },
]
const turns = [
  turn([call('a', 'ask_ui', { title: 'Which release card?', blocks: PICK })]),
  turn([{ type: 'text', text: 'Roomy it is.' }]),
  turn([call('b', 'ask_ui', { title: 'Tune the release card', blocks: LENGTHS, submit: 'Use these' })]),
  turn([{ type: 'text', text: 'Writing those into `release-card.css`.' }]),
  turn([call('c', 'ask_ui', { title: 'Finish the release card', blocks: SEVERAL, submit: 'Use these' })]),
  turn([{ type: 'text', text: 'Padding `--space-5`, the teal accent, no read-more link: in `release-card.css`.' }]),
]
writeFileSync(process.env.SUPEREGO_MODEL.slice('replay:'.length), turns.map((message) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', ...message } })).join('\n') + '\n')

await openApp({ name: 'tuning', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 900)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const toEnd = () => run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
  // Frames laid out, and their pages drawn (a preview tells its size once drawn).
  const frames = () => until(`[...document.querySelectorAll('.thread iframe.blocks-html')].every((f) => f.getBoundingClientRect().height > 40)`, 'the previews drawn')
  const both = async (name, before = toEnd) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await before()
      await frames()
      await new Promise((r) => setTimeout(r, 300))
      await t.shot(`${name}-${theme}`)
    }
  }
  const create = (title) => run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: ${JSON.stringify(title)} }).then((t) => t.id)`)
  const submit = (id, text) => run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(text)} })`)
  const open = (title) => until(`(() => { const li = ${threadRow(title)}; li?.click(); return Boolean(li) && document.querySelector('.thread__title')?.textContent === ${JSON.stringify(title)} })()`, `${title} shown`)
  const at = (selector) => run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
  const input = (event) => t.contents().sendInputEvent(event)
  const keys = async (selector, key, times) => { await run(`document.querySelector(${JSON.stringify(selector)}).focus()`); for (let i = 0; i < times; i++) t.key(key, []) }
  const ask = '.thread .ask'
  const field = (name) => `${ask} input[aria-label="${name}"]`

  const thread = await create('Release card')
  await submit(thread, 'Redo the release card for the changelog')
  await open('Release card')
  // (a) Three looks side by side, the pointer on one.
  await until(`document.querySelectorAll('${ask} .blocks-tile').length === 3`, 'three tiles')
  await t.hover(`${ask} .blocks-tile`, undefined)
  await both('tuning-pick')
  await t.click(`${ask} .blocks-tile .blocks-option__label`, 'Roomy')
  await until(`document.querySelector('.transcript').textContent.includes('Roomy it is.')`, 'picked')
  await both('tuning-pick-answered')

  // (b) Three lengths: padding dragged through its stops by a real mouse, radius and size by keys, the preview kept.
  await submit(thread, 'Tune it')
  await until(`Boolean(document.querySelector('${ask} .blocks-length'))`, 'the lengths')
  await frames()
  await run(`document.querySelector('${ask} iframe.blocks-html').dataset.kept = 'yes'`)
  const thumb = await at(`${ask} .blocks-length .superego-slider__thumb`)
  // To the fifth of its six stops, 24px.
  const to = await run(`(() => { const r = document.querySelector('${ask} .blocks-length .superego-slider__track').getBoundingClientRect(); return Math.round(r.left + r.width * 4 / 5) })()`)
  input({ type: 'mouseMove', ...thumb })
  input({ type: 'mouseDown', button: 'left', clickCount: 1, ...thumb })
  for (let x = thumb.x; x <= to; x += 8) input({ type: 'mouseMove', x, y: thumb.y, button: 'left', modifiers: ['leftButtonDown'] })
  input({ type: 'mouseMove', x: to, y: thumb.y, button: 'left', modifiers: ['leftButtonDown'] })
  input({ type: 'mouseUp', button: 'left', clickCount: 1, x: to, y: thumb.y })
  await until(`document.querySelector(${JSON.stringify(field('Padding, px'))}).value === '24'`, 'padding dragged to 24px')
  await keys(`${ask} .blocks-field:nth-of-type(3) input[type=range]`, 'Right', 4)
  await t.type(field('Title size, px'), '18')
  await until(`document.querySelector(${JSON.stringify(field('Radius, px'))}).value === '16' && document.querySelector('${ask} iframe.blocks-html').dataset.kept === 'yes'`, 'radius keyed to 16px, the preview not loaded again')
  await both('tuning-lengths')
  await t.click(`${ask} .blocks-actions button`, 'Use these')
  await until(`document.querySelector('.transcript').textContent.includes('release-card.css')`, 'the lengths answered')

  // (c) Several values and a choice: moved, then held for the original.
  await submit(thread, 'Finish it')
  await until(`Boolean(document.querySelector('${ask} .blocks-color'))`, 'the several')
  await keys(`${ask} .blocks-length input[type=range]`, 'Right', 1)
  await t.type(field('Radius, px'), '16')
  await t.click(`${ask} [aria-label="teal"]`)
  await t.click(`${ask} .blocks-field.is-inline .superego-switch, ${ask} [role=switch]`)
  await t.click(`${ask} .blocks-choice__buttons button`, 'Tinted')
  await until(`Boolean(document.querySelector('${ask} .blocks-tune'))`, 'Reset all and Hold for original')
  await both('tuning-several')
  const hold = `[...document.querySelectorAll('${ask} .blocks-tune button')].find((b) => b.textContent === 'Hold for original')`
  await both('tuning-original', async () => { await toEnd(); await run(`${hold}.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`) })
  await run(`${hold}.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))`)
  // (d) Answered: compactly in the transcript, the agent carrying on.
  await t.click(`${ask} .blocks-actions button`, 'Use these')
  await until(`document.querySelector('.transcript').textContent.includes('no read-more link') && document.querySelectorAll('.agent-ui-blocks.is-answered .blocks-tuned').length === 3`, 'answered, compactly')
  await both('tuning-answered')
  await run(`window.superego.call('local', 'thread.stop', { thread: '${thread}' })`)
})
