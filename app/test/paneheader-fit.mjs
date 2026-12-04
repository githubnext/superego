// A pane's header short of room (run by `test/look.sh <dir> paneheader-fit`): the pull-request pane (an open one, from
// the stand-in gh: its tabs, repo, Ask to merge, Refresh, Open on GitHub, @, maximize, close) at widths from roomy to a
// phone's, light and dark, cropped to its tab; then its ··· open at the narrowest. At each width, checks that nothing in
// the tab overlaps anything else, spills out of it or wraps, that the title keeps its readable width (or all of itself)
// until everything else has gone, and that what's gone is in the ···. Into $SUPEREGO_SHOWCASE_OUT.
import { openApp, threadRow } from './harness.mjs'

const URL = 'https://github.com/acme/ledger/pull/420'
const WIDTHS = [760, 620, 520, 440, 380, 320, 260]

/** In the page: what the tab shows, and what's wrong with it. */
const INSPECT = `(() => {
  const tab = document.querySelector('.github-pane').closest('[data-column]').querySelector('.panes__tab')
  const b = tab.getBoundingClientRect()
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.closest('[data-out]') }
  const name = (el) => (el.getAttribute('aria-label') || el.textContent || el.className).trim().replace(/\\s+/g, ' ').slice(0, 40)
  const items = [...tab.querySelectorAll('.panes__label, .pane-item, .pane-action, .pane-header__note, .panes__more, .panes__maximize, .panes__close')].filter(shown)
  const problems = []
  for (let i = 0; i < items.length; i++) {
    const r = items[i].getBoundingClientRect()
    if (r.right > b.right + 0.5 || r.left < b.left - 0.5) problems.push('spills out: ' + name(items[i]))
    if (r.height > 30) problems.push('wraps: ' + name(items[i]))
    for (let j = i + 1; j < items.length; j++) {
      if (items[i].contains(items[j]) || items[j].contains(items[i])) continue
      const o = items[j].getBoundingClientRect()
      const x = Math.min(r.right, o.right) - Math.max(r.left, o.left)
      if (x > 0.5) problems.push('overlap: ' + name(items[i]) + ' / ' + name(items[j]))
    }
  }
  const label = tab.querySelector('.panes__label-text')
  const gone = [...tab.querySelectorAll('[data-out]:not(.panes__more)')].map(name)
  const cut = label.scrollWidth > label.getBoundingClientRect().width + 0.5 && label.getBoundingClientRect().width < 139.5
  if (cut && tab.querySelector('.pane-item:not([data-out]), .pane-action:not([data-out])')) problems.push('the title cut short while items stay')
  // Each item's width, shown or gone (one gone is still drawn, hidden, at its natural width).
  const widths = Object.fromEntries([...tab.querySelectorAll('.pane-item, .pane-action')].map((el) => [name(el), Math.round(el.getBoundingClientRect().width)]))
  return { problems, shown: items.map(name), gone, widths, title: Math.round(label.getBoundingClientRect().width) }
})()`

await openApp({ name: 'paneheader-fit', timeout: 240_000 }, async (t) => {
  const { run, until } = t
  await t.resize(2000, 760)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const id = await run(`window.superego.call('local', 'thread.start', ${JSON.stringify({ cwd: project, title: 'Resume programs after a restart' })}).then((t) => t.id)`)
  await t.call('action.run', { id: 'github.attach', params: { thread: id, url: URL } })
  await until(`Boolean(${threadRow('Resume programs after a restart')})`, 'listed')
  await run(`${threadRow('Resume programs after a restart')}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Resume programs after a restart'`, 'shown')
  await t.call('pane.open', { thread: id, kind: 'pull-request', params: { url: URL } })
  await until(`document.querySelector('.github-pane')?.textContent.includes('Checks')`, 'the pane', 60_000)
  await until(`[...document.querySelectorAll('.pane-action')].some((b) => b.textContent === 'Ask to merge')`, 'Ask to merge, for an open one', 30_000)

  const column = `document.querySelector('.github-pane').closest('[data-column]')`
  const head = `({ getBoundingClientRect: () => { const r = ${column}.querySelector('.panes__tab').getBoundingClientRect(); return { x: r.left - 8, y: r.top - 8, width: r.width + 16, height: r.height + 16 } } })`
  const results = []
  for (const width of WIDTHS) {
    await run(`${column}.style.width = '${width}px'; document.querySelector('.panes').scrollLeft = 1e6`)
    await t.settled()
    const seen = await run(INSPECT)
    results.push({ width, ...seen })
    for (const problem of seen.problems) t.fail(`${width}: ${problem}`)
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await t.shot(`paneheader-${width}-${theme}`, head)
    }
  }
  console.log(JSON.stringify(results, null, 1))
  // Roomy: all of it shown. Narrower, Open on GitHub goes first, the tabs last; what went before something wider comes
  // back in its room, as icons, so the rest can go in between: at no width does one shown go after one gone, unless
  // it's the narrower (back in its room). Which width each goes at depends on the fonts' widths.
  if (results[0].gone.length) t.fail(`at ${WIDTHS[0]}: nothing gone, not ${results[0].gone}`)
  const order = ['Open on GitHub', 'Refresh', 'Ask to merge', 'OverviewFiles']
  for (const { width, gone, widths } of results) {
    for (const [i, out] of order.entries()) {
      if (!gone.includes(out)) continue
      const kept = order.slice(0, i).filter((name) => !gone.includes(name) && !(widths[name] <= widths[out]))
      if (kept.length) t.fail(`at ${width}: ${kept.join(', ')} kept over ${out}, which goes after it and is no wider (${JSON.stringify(widths)})`)
    }
  }
  const goneAt = (name) => results.find((r) => r.gone.includes(name))?.width ?? 0
  const at = order.map(goneAt)
  if (!(at.every((w) => w > 0) && at[3] <= Math.min(...at))) t.fail(`each gone by the narrowest, the tabs last, not at ${at}`)

  // The ··· at the narrowest: what's gone, in the header's order.
  await run(`${column}.querySelector('.panes__more button').click()`)
  await until(`!!document.querySelector('.overflow-menu')`, 'the ···')
  const rows = await run(`[...document.querySelectorAll('.overflow-menu [role^="menuitem"]')].map((i) => (i.querySelector('.overflow-row__label') ?? i.querySelector('.superego-menu__text') ?? i).textContent)`)
  console.log('··· at', WIDTHS.at(-1), JSON.stringify(rows))
  for (const name of ['Overview', 'Files', 'Ask to merge']) if (!rows.includes(name)) t.fail(`the ···: ${name} in it, not ${rows}`)
  const open = `({ getBoundingClientRect: () => { const r = ${column}.querySelector('.panes__tab').getBoundingClientRect(); const m = document.querySelector('.overflow-menu').getBoundingClientRect(); return { x: Math.min(r.left, m.left) - 8, y: r.top - 8, width: Math.max(r.right, m.right) - Math.min(r.left, m.left) + 16, height: m.bottom - r.top + 16 } } })`
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`paneheader-${WIDTHS.at(-1)}-menu-${theme}`, open)
  }
})
