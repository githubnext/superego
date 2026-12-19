// A phone's thread sheet (run by `test/look.sh <dir> thread-sheet`), from a stand-in gh for its pull request: a lane on
// Superego's Lead profile, started from another thread, a pull request attached and a schedule, its cost dressed in
// ($22.68, a scripted model spends nothing), on a 390-wide phone: the sheet opened from the title, scrolled to its end,
// and the pull request's page. Light and dark, into $SUPEREGO_SHOWCASE_OUT as thread-sheet-, thread-sheet-end- and
// thread-sheet-pr-<light|dark>.png.
import { openPhone, PHONE } from './phone.mjs'
import { openApp } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

const PR = 'https://github.com/acme/hamster-farm/pull/420'
const TITLE = 'Seed shop: price ceiling and the 40th hamster'

await openApp({ name: 'thread-sheet', timeout: 300_000 }, async (t) => {
  const { run, until } = t
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  const parent = await t.call('thread.start', { cwd: project, title: 'Ship the seed shop' })
  const { id } = await t.call('thread.start', { cwd: project, title: TITLE, profile: 'lead', parent: parent.id })
  await t.call('thread.send', { thread: id, text: threads[0].prompt })
  await until(`window.superego.call('local', 'thread.list', {}).then((l) => ['done', 'error'].includes(l.find((t) => t.id === '${id}')?.status.state))`, 'an answer', 120_000)
  await t.call('thread.seen', { thread: id })
  await t.call('action.run', { id: 'github.attach', params: { thread: id, url: PR } })

  const { p, cdp, both } = await openPhone(t, { script: `(() => {
    const dress = (value) => {
      if (Array.isArray(value)) return value.map(dress)
      if (value && typeof value === 'object') {
        const out = Object.fromEntries(Object.entries(value).map(([key, each]) => [key, dress(each)]))
        if (out.title === ${JSON.stringify(TITLE)} && out.status) out.cost = 22.68
        return out
      }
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
  })()` })
  await cdp.sendCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: PHONE.height, deviceScaleFactor: PHONE.scale, mobile: true })
  const line = `[...document.querySelectorAll('.app__sidebar .psb-other')].find((li) => li.textContent.includes(${JSON.stringify(TITLE.slice(0, 12))}))`
  await p.run(`document.querySelector('.app__mobilebar button').click()`)
  await p.until(`Boolean(${line})`, 'the drawer')
  await p.run(`${line}.click()`)
  await p.until(`!document.querySelector('.app__drawer') && document.querySelectorAll('.transcript .msg').length >= 1`, 'the thread')
  await p.run(`document.querySelector('button.app__mobiletitle').click()`)
  await p.until(`!!document.querySelector('.thread-sheet [data-item="parent"]') && /#420/.test(document.querySelector('.thread-sheet')?.textContent ?? '')`, 'the sheet, its parent and pull request')
  await both('thread-sheet', `document.querySelector('.thread-sheet').scrollTop = 0`)
  await both('thread-sheet-end', `document.querySelector('.thread-sheet').scrollTop = 1e6`)
  // The pull request's row: its menu as a page of the sheet.
  const chip = `[...document.querySelectorAll('.thread-sheet [data-item^="chip:"]')].find((row) => row.textContent.startsWith('Pull request'))`
  await p.run(`${chip}.click()`)
  await p.until(`[...document.querySelectorAll('.thread-sheet__page')].some((page) => !page.hidden && page.textContent.includes('Detach'))`, 'the pull request’s page')
  await both('thread-sheet-pr', `document.querySelector('.thread-sheet').scrollTop = 0`)
})
