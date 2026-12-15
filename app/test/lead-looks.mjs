// A lead's decision about something visual (run by `test/look.sh <dir> lead-looks`): which of four bulk-select
// directions to build, asked with an overview screenshot, each direction's own and the mockup page. Its row on the
// board (`lead-looks-board`), a direction opened in the lightbox from there (`lead-looks-lightbox`), and its card at the
// end of the lead's thread (`lead-looks-card`); light and dark, into $SUPEREGO_SHOWCASE_OUT. The screenshots are the
// mockups as drawn here first, into the project's `looks/` (the turns are test/showcase/lead-looks.mjs's).
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { openApp } from './harness.mjs'
import { DIRECTIONS, QUESTION, REQUEST } from './showcase/lead-looks.mjs'

const project = process.env.SUPEREGO_SHOWCASE_PROJECT

/** A sidebar of threads, as each direction would draw bulk select. */
const rows = (mark) => ['Fix the offline earnings', 'Seed shop prices', 'Breeding: litters', 'Publish to itch.io', 'Sound effects', 'Save sync']
  .map((title, i) => `<div class="row${i === 1 || i === 2 || i === 4 ? ' on' : ''}">${mark(i)}<span>${title}</span></div>`).join('')
const page = (body, extra = '') => `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; font: 13px -apple-system, system-ui, sans-serif; background: #f6f5f2; color: #222; }
  .side { width: 300px; height: 100vh; box-sizing: border-box; padding: 14px 10px; background: #fff; border-right: 1px solid #e3e0da; position: relative; }
  .head { font-weight: 600; margin: 0 6px 10px; display: flex; justify-content: space-between; }
  .row { display: flex; gap: 8px; align-items: center; padding: 7px 8px; border-radius: 7px; margin-bottom: 2px; }
  .row.on { background: #e8eefc; }
  .box { width: 13px; height: 13px; border: 1.5px solid #9aa3b5; border-radius: 3px; }
  .on .box { background: #3b6ef5; border-color: #3b6ef5; }
  .bar { background: #222; color: #fff; border-radius: 8px; padding: 8px 10px; display: flex; justify-content: space-between; margin-bottom: 10px; }
  ${extra}
</style>${body}`
const MOCKS = {
  overview: page(`<div class="side"><div class="head">Hamster Farm <span>⋯</span></div>${rows(() => '')}</div>`),
  a: page(`<div class="side"><div class="bar"><span>3 selected</span><span>Archive · Snooze</span></div>${rows(() => '<span class="box"></span>')}</div>`),
  b: page(`<div class="side"><div class="head">Hamster Farm</div>${rows(() => '')}<div class="lasso"></div></div>`,
    '.lasso { position: absolute; left: 18px; top: 70px; width: 250px; height: 120px; border: 1.5px dashed #3b6ef5; background: #3b6ef512; border-radius: 6px; }'),
  c: page(`<div class="side"><div class="head">Hamster Farm</div>${rows(() => '')}</div><div class="mat"><b>3 threads held</b><div>Seed shop prices</div><div>Breeding: litters</div><div>Sound effects</div></div>`,
    'body { display: flex } .mat { margin: 24px; padding: 14px; background: #fff; border-radius: 12px; box-shadow: 0 6px 24px #0002; height: fit-content; display: grid; gap: 6px; }'),
  d: page(`<div class="side"><div class="q">is:working project:farm</div>${rows(() => '')}</div>`,
    '.q { border: 1.5px solid #3b6ef5; border-radius: 7px; padding: 7px 9px; margin-bottom: 10px; font-family: ui-monospace, monospace; font-size: 12px; }'),
}

/** Each mockup drawn, at 560×360, into `looks/<name>.png`; the page with them all as `looks/index.html`. */
async function drawMocks() {
  const dir = join(project, 'looks')
  mkdirSync(dir, { recursive: true })
  const win = new BrowserWindow({ show: false, width: 560, height: 360, webPreferences: { offscreen: true } })
  for (const [name, html] of Object.entries(MOCKS)) {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    await new Promise((r) => setTimeout(r, 150))
    writeFileSync(join(dir, `${name}.png`), (await win.webContents.capturePage()).toPNG())
  }
  win.destroy()
  writeFileSync(join(dir, 'index.html'), `<!doctype html><meta charset="utf-8"><title>Bulk select</title><body style="font: 14px system-ui; padding: 20px">
    <h1>Bulk select: four directions</h1>${DIRECTIONS.map((d) => `<h2>${d.label}</h2><p>${d.description}</p><img src="${d.key}.png" width="560">`).join('')}`)
}

await openApp({ name: 'lead-looks', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1400, 900)
  await drawMocks()
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  const lead = await t.call('thread.start', { cwd: project, title: 'Bulk select', profile: 'lead' })
  await t.call('thread.send', { thread: lead.id, text: REQUEST })
  await until(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((x) => x.id === ${JSON.stringify(lead.id)})?.status.state !== 'working')`, 'the lead asked', 60_000)
  await run(`document.querySelector('.psb-row[data-project]').click()`)
  await until(`Boolean(document.querySelector('.lead-board'))`, 'the board open', 30_000)
  const row = `[...document.querySelectorAll('.lead-board__row')].find((r) => r.textContent.includes(${JSON.stringify(QUESTION)}))`
  await until(`(() => { const r = ${row}; return Boolean(r && r.querySelectorAll('.lead-board__shot img').length === 5) })()`, "the decision's screenshots drawn", 30_000)
  const card = `document.querySelector('.thread__scroll [data-ask^="decision:"]')`
  await until(`Boolean(${card}) && ${card}.querySelectorAll('.blocks-image img').length === 5`, "its card's screenshots drawn", 30_000)
  await run(`document.activeElement?.blur()`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-looks-board-${theme}`, row)
    await run(`(() => { const s = document.querySelector('.thread__scroll'); s.scrollTop = s.scrollHeight })()`)
    await t.shot(`lead-looks-card-${theme}`, card)
  }
  await run(`${row}.querySelectorAll('.lead-board__look .lead-board__shot')[2].click()`)
  await until(`Boolean(document.querySelector('.lightbox img.lightbox__image'))`, 'the lightbox')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-looks-lightbox-${theme}`)
  }
  console.log(`lead-looks: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
