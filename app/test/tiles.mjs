// Screenshots of options as tiles side by side (run by `test/look.sh <dir> tiles`), each preview a page drawn about
// 300px wide (a Settings window's mock, as `width` says): an ask in the thread in a wide window (`tiles-wide`), a
// narrower one (`tiles-narrow`) and a phone's width (`tiles-phone`), the tiles breaking into rows rather than squeezing
// their pages; then the same in a pane beside the thread (open_ui, `tiles-pane`). Each checked that no tile is narrower
// than its page. Light and dark. Into $SUPEREGO_SHOWCASE_OUT. `TILES_NO_WIDTH=1` leaves `width` out (before it existed).
import { openApp, threadRow } from './harness.mjs'
import { writeFileSync } from 'node:fs'

const call = (id, name, args) => ({ type: 'toolCall', id, name, arguments: args })
const turn = (content) => ({ content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })

// A Settings window, drawn for about 300px: its pages down the side, the one picked, and a section of it.
const settings = (picked, section, rows) => `<style>
body { margin: 0; font: 12px/1.35 var(--superego-font); color: var(--superego-text); }
.win { display: flex; height: 170px; border-radius: 8px; overflow: hidden; box-shadow: 0 0 0 .5px var(--superego-border); background: var(--superego-surface); }
.side { flex: 0 0 auto; padding: 10px 8px; border-right: .5px solid var(--superego-border); }
.side b { display: block; font-size: 10px; letter-spacing: .06em; color: var(--superego-muted); margin: 0 6px 6px; }
.side div { padding: 3px 6px; border-radius: 5px; color: var(--superego-muted); }
.side .on { background: color-mix(in srgb, var(--superego-accent) 18%, transparent); color: var(--superego-text); }
.main { flex: 1; padding: 10px 12px; }
.main h4 { margin: 0 0 6px; font-size: 13px; }
.main b { display: block; font-size: 10px; letter-spacing: .06em; color: var(--superego-muted); margin: 8px 0 4px; }
.row { display: flex; justify-content: space-between; gap: 8px; padding: 3px 0; border-bottom: .5px solid var(--superego-border); }
.row span:last-child { color: var(--superego-muted); }
</style>
<div class="win"><div class="side"><b>MACHINE</b>${['Models & Providers', 'Agents & Profiles', 'Extensions & MCP', 'Remote & Access'].map((p) => `<div class="${p === picked ? 'on' : ''}">${p}</div>`).join('')}</div>
<div class="main"><h4>${picked}</h4><b>${section}</b>${rows.map(([k, v]) => `<div class="row"><span>${k}</span><span>${v}</span></div>`).join('')}</div></div>`
const width = process.env.TILES_NO_WIDTH ? {} : { width: 300 }
const page = (html) => ({ type: 'html', html, ...width })
const PICK = [
  { type: 'markdown', text: 'The four lane settings sit under **Extensions & MCP** today. Three homes for them:' },
  { type: 'choice', id: 'home', style: 'side', options: [
    { label: 'Today', value: 'today', description: 'Projects under Extensions & MCP', preview: page(settings('Extensions & MCP', 'PROJECTS', [['Lanes at once', '4'], ['Stalled after', '15 min']])) },
    { label: 'Agents & Profiles', value: 'agents', description: 'A Lanes section beside the profiles', preview: page(settings('Agents & Profiles', 'LANES', [['Lanes at once', '4'], ['Lanes run on', 'Every machine']])) },
    { label: 'Split', value: 'split', description: 'Machine-wide limits there; the rest per project', preview: page(settings('Agents & Profiles', 'LANES', [['Lanes at once', '4'], ['Run as', "Folder's default"]])) },
  ] },
]
const turns = [
  turn([call('a', 'ask_ui', { title: "Where the lead's settings go", blocks: PICK })]),
  turn([call('b', 'open_ui', { id: 'homes', title: 'Homes', blocks: PICK })]),
  turn([{ type: 'text', text: 'Open beside.' }]),
]
writeFileSync(process.env.SUPEREGO_MODEL.slice('replay:'.length), turns.map((message) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', ...message } })).join('\n') + '\n')

await openApp({ name: 'tiles', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const toEnd = () => run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
  const frames = (where) => until(`(() => { const f = [...document.querySelectorAll('${where} .blocks-tile iframe.blocks-html')]; return f.length === 3 && f.every((el) => el.classList.contains('is-drawn')) })()`, 'the previews drawn')
  // Each tile's page as wide as it's drawn for (but where the tiles are as wide as they can be: one to a row).
  const roomy = (where) => until(`[...document.querySelectorAll('${where} .blocks-tile')].every((tile) => {
    const frame = tile.querySelector('iframe').getBoundingClientRect().width
    return frame >= 299 || tile.getBoundingClientRect().width >= tile.parentElement.getBoundingClientRect().width - 1
  })`, 'each page at its width, or its tile the full width')
  const emulation = t.contents().debugger
  if (!emulation.isAttached()) emulation.attach()
  const check = !process.env.TILES_NO_WIDTH
  const both = async (name, where, before = toEnd) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await before()
      await frames(where)
      if (check) await roomy(where)
      await new Promise((r) => setTimeout(r, 300))
      await t.shot(`${name}-${theme}`)
    }
  }
  const create = (title) => run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: ${JSON.stringify(title)} }).then((t) => t.id)`)
  const submit = (id, text) => run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(text)} })`)
  const open = (title) => until(`(() => { const li = ${threadRow(title)}; li?.click(); return Boolean(li) && document.querySelector('.thread__title')?.textContent === ${JSON.stringify(title)} })()`, `${title} shown`)
  const ask = '.thread .ask'

  await t.resize(1400, 1300)
  const thread = await create('Lead settings')
  await submit(thread, "Where should the lead's settings go?")
  await open('Lead settings')
  await until(`document.querySelectorAll('${ask} .blocks-tile').length === 3`, 'three tiles')
  await both('tiles-wide', ask)
  await t.resize(900, 1300)
  await both('tiles-narrow', ask)
  await t.resize(1400, 1300)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await emulation.sendCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 1400, deviceScaleFactor: 2, mobile: true })
    await until(`innerWidth === 390`, 'a phone’s width')
    await until(`document.querySelector('.panes__column--thread').getBoundingClientRect().width <= innerWidth`, 'the thread laid out at the phone’s width')
    await toEnd()
    await frames(ask)
    if (check) await roomy(ask)
    await new Promise((r) => setTimeout(r, 300))
    await t.shot(`tiles-phone-${theme}`)
    await emulation.sendCommand('Emulation.clearDeviceMetricsOverride')
    await until(`innerWidth === 1400`, 'the window’s width again')
  }

  // In a pane beside the thread: the ask answered, the agent opens the same tiles there.
  await t.click(`${ask} .blocks-tile .blocks-option__label`, 'Split')
  await until(`Boolean(document.querySelector('.panes__column:not(.panes__column--thread) .blocks-tile'))`, 'the tiles in a pane')
  await both('tiles-pane', '.panes__column:not(.panes__column--thread)')
  await run(`window.superego.call('local', 'thread.stop', { thread: '${thread}' })`)
})
