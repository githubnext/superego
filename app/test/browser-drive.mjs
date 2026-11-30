// The agent using a Browser pane's page (run by `test/look.sh <dir> browser-drive`): a dev server here (the scene's
// own), opened and searched by the agent, its steps as rows; then exported, read, refused a site elsewhere and a
// password, its steps as a filmstrip; meanwhile the bar over the page, the user taking the page over with a click and
// handing it back. Light and dark, into $SUPEREGO_SHOWCASE_OUT. On the way it checks what only the app can: the agent's
// typing reaches the page (its search asked the server), its pointer is drawn there, a real click takes the page from
// it, the agent is refused another site and the password field, and handed back it drives again.
import { webContents } from 'electron'
import { createServer } from 'node:http'
import { openApp } from './harness.mjs'
import { FIRST, PORT, SECOND } from './showcase/browser-drive-setup.mjs'

const ROWS = [
  ['Nov 28', 'Netto', 'Groceries', '−214.50'], ['Nov 27', 'DSB', 'Transport', '−48.00'], ['Nov 26', 'Irma', 'Groceries', '−89.95'],
  ['Nov 24', 'Cinemaxx', 'Fun', '−130.00'], ['Nov 21', 'Lidl', 'Groceries', '−312.00'], ['Nov 19', 'Salary', 'Income', '+28,400.00'],
  ['Nov 17', 'Elgiganten', 'Home', '−1,299.00'], ['Nov 12', 'Netto Pay', 'Fees', '−9.00'],
]
const STYLE = `<style>
  body { margin: 0; font: 15px/1.4 -apple-system, system-ui, sans-serif; color: #1d1d1b; background: #faf9f6; }
  header { display: flex; align-items: center; gap: 28px; padding: 22px 40px; }
  header strong { font-size: 19px; margin-right: auto; }
  header a { color: #6b6b66; text-decoration: none; } header a[aria-current] { color: #1d1d1b; font-weight: 600; }
  main { padding: 8px 40px 40px; } h1 { font-size: 30px; margin: 10px 0 20px; letter-spacing: -.01em; }
  .bar { display: flex; gap: 10px; margin-bottom: 18px; }
  input { font: inherit; padding: 9px 12px; border: 1px solid #d9d7d0; border-radius: 9px; background: white; }
  input[type=search] { flex: 1; }
  button { font: inherit; padding: 9px 16px; border: 0; border-radius: 999px; background: #ecebe5; color: #1d1d1b; }
  button.primary { background: #2f6b4f; color: white; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; } th { text-align: left; font-weight: 500; color: #7b7b75; font-size: 13px; padding: 8px; border-bottom: 1px solid #e6e4dd; }
  td { padding: 10px 8px; border-bottom: 1px solid #efede7; } td:last-child, th:last-child { text-align: right; }
  .tag { padding: 2px 8px; border-radius: 6px; background: #e7f1ea; color: #2f6b4f; font-size: 13px; }
  .foot { color: #8a8a84; font-size: 13px; margin-top: 14px; } [role=status] { color: #2f6b4f; margin-top: 10px; min-height: 1.4em; }
  form { display: grid; gap: 12px; max-width: 320px; }
</style>`
const nav = (here) => `<header><strong>Ledger</strong>${['Overview', 'Transactions', 'Reports'].map((n) => `<a href="/${n.toLowerCase()}"${n === here ? ' aria-current="page"' : ''}>${n}</a>`).join('')}</header>`
const rows = (q) => ROWS.filter((r) => !q || r.join(' ').toLowerCase().includes(q.toLowerCase()))
const tbody = (list) => list.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td><span class="tag">${r[2]}</span></td><td>${r[3]}</td></tr>`).join('')
const TRANSACTIONS = `<!doctype html><title>Transactions · Ledger</title>${STYLE}${nav('Transactions')}<main>
  <h1>Transactions</h1>
  <div class="bar"><input type="search" aria-label="Search" placeholder="Search"><button>November</button><button class="primary" id="export">Export CSV</button></div>
  <table aria-label="Transactions"><thead><tr><th>Date</th><th>Payee</th><th>Category</th><th>Amount</th></tr></thead><tbody>${tbody(ROWS)}</tbody></table>
  <p class="foot">${ROWS.length} of ${ROWS.length} transactions</p><p role="status"></p>
  <script>
    const search = document.querySelector('input'), body = document.querySelector('tbody'), foot = document.querySelector('.foot')
    let shown = ${ROWS.length}
    search.addEventListener('input', async () => {
      const found = await (await fetch('/api/search?q=' + encodeURIComponent(search.value))).json()
      shown = found.count
      body.innerHTML = found.html
      foot.textContent = found.count + ' of ${ROWS.length} transactions'
    })
    document.querySelector('#export').addEventListener('click', () => { document.querySelector('[role=status]').textContent = 'Exported ' + shown + ' rows' })
  </script></main>`
const REPORTS = `<!doctype html><title>Reports · Ledger</title>${STYLE}${nav('Reports')}<main>
  <h1>Reports</h1><p>Sign in to see your reports.</p>
  <form onsubmit="event.preventDefault()"><label>Email <input type="email" name="email" autocomplete="email"></label>
  <label>Password <input type="password" name="password" autocomplete="current-password"></label><button class="primary">Sign in</button></form></main>`

const asked = []
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (url.pathname === '/api/search') {
    asked.push(url.searchParams.get('q'))
    const found = rows(url.searchParams.get('q'))
    response.setHeader('content-type', 'application/json')
    return response.end(JSON.stringify({ count: found.length, html: tbody(found) }))
  }
  response.setHeader('content-type', 'text/html; charset=utf-8')
  response.end(url.pathname === '/reports' ? REPORTS : TRANSACTIONS)
}).listen(PORT)

await openApp({ name: 'browser-drive', timeout: 300_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1400, 860)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: 'Check search and export' })`)
  await until(`[...document.querySelectorAll('.superego-list-item')].some((li) => li.textContent.includes('Check search and export'))`, 'the thread listed')
  await run(`[...document.querySelectorAll('.superego-list-item')].find((li) => li.textContent.includes('Check search and export')).click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Check search and export'`, 'the thread shown')
  await t.emulateFocus()

  const pageUrl = `http://localhost:${PORT}/transactions`
  /** The pane's page: its view, once the agent opened it. */
  const viewOf = () => webContents.getAllWebContents().find((w) => w.getURL().startsWith(`http://localhost:${PORT}/`) && !w.isLoading())
  // A headless window is never on the screen, so its pages count as hidden, and a hidden page takes no input: on the
  // screen, the user's is shown. Kept drawing, as a shown one is.
  const shown = setInterval(() => { for (const w of webContents.getAllWebContents()) if (w.getURL().startsWith(`http://localhost:${PORT}/`)) w.setBackgroundThrottling(false) }, 20)

  const send = (text) => run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(text)} })`)
  const results = () => t.call('thread.history', { thread: id, before: Number.MAX_SAFE_INTEGER, limit: 200 }).then((h) => JSON.stringify(h))
  const pane = `document.querySelector('.panes__column:has(.browser-frame)')`
  /** The page drawn into its box for a screenshot: it's a view of its own over the window, not in the window's. */
  const drawPage = async () => {
    const view = viewOf()
    const debug = view.debugger
    const mine = !debug.isAttached()
    if (mine) debug.attach()
    const { data } = await debug.sendCommand('Page.captureScreenshot', { format: 'png' })
    if (mine) debug.detach()
    await run(`document.querySelector('.browser-frame .web-view').style.background = 'url(data:image/png;base64,${data}) 0 0 / 100% 100%'`)
  }
  const window = `document.querySelector('.app')`

  // The first run: the agent opens the page itself, searches it and looks at it. Three steps: rows.
  await send(FIRST)
  await until(() => viewOf(), "the agent's page", 30_000)
  await until(`[...document.querySelectorAll('.step')].some((s) => s.textContent.includes('Took a screenshot'))`, 'its screenshot row', 60_000)
  await until(`document.body.textContent.includes('Search works')`, 'the run done', 30_000)
  if (!asked.includes('groceries')) t.fail(`the page's search wasn't asked for "groceries" (asked: ${JSON.stringify(asked)})`)
  if (await viewOf().executeJavaScript(`document.querySelector('input[type=search]').value`) !== 'groceries') t.fail('the search field doesn\'t hold what the agent typed')
  if (!await viewOf().executeJavaScript(`Boolean(document.querySelector('superego-agent'))`)) t.fail("the agent's pointer isn't in the page")
  await until(`document.querySelector('.browser-shot__img')?.naturalWidth > 0`, 'the screenshot shown')
  await until(`[...document.querySelectorAll('.step')].some((s) => s.textContent.includes('Typed') && s.querySelector('.browser-crop'))`, "the typing row's crop")
  if (await run(`Boolean(document.querySelector('.browser-strip'))`)) t.fail('three steps drawn as a filmstrip, not rows')
  // The run over, the page is the user's alone again.
  await until(`!document.querySelector('.browser-driving')`, 'the bar gone with the run')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await drawPage()
    await t.shot(`browser-drive-rows-${theme}`, window)
  }

  // The second run: export, Reports, a site elsewhere refused, then a question, holding the page.
  await send(SECOND)
  await until(`document.querySelector('.agent-ui-waiting')?.textContent.includes('Reports needs you signed in')`, 'the question', 60_000)
  if (!(await viewOf().executeJavaScript(`location.pathname`)).startsWith('/reports')) t.fail('the agent didn\'t go to Reports')
  if (!(await results()).includes('Not yet: only pages on this computer or its network can be driven')) t.fail('the site elsewhere wasn\'t refused')
  await until(`document.querySelector('.browser-driving')?.textContent.includes('Agent is using this page')`, 'the bar')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await drawPage()
    await t.shot(`browser-drive-bar-${theme}`, pane)
  }
  // A real click in the page takes it over; Hand back gives it back.
  const pageDriver = t.on(viewOf, 'page')
  await pageDriver.mouse('input[type=email]')
  await until(`document.querySelector('.browser-driving')?.textContent.includes('You have the page')`, 'the page taken over')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await drawPage()
    await t.shot(`browser-drive-taken-${theme}`, pane)
  }
  await t.click('.browser-driving button', 'Hand back')
  await until(`!document.querySelector('.browser-driving')`, 'the page handed back')
  // Answered: it goes on, and is refused the password; more than three steps, a filmstrip.
  await run(`[...document.querySelectorAll('.agent-ui-waiting button')].find((b) => b.textContent.includes('Go on')).click()`)
  await until(`document.body.textContent.includes('Export works')`, 'the second run done', 60_000)
  if (!(await results()).includes("which the agent doesn't type")) t.fail('the password field wasn\'t refused')
  // Export sits past the narrow pane's edge: clicked where it shows, the page scrolled to it.
  if (!(await results()).includes('Clicked button \\"Export CSV\\"')) t.fail("the export wasn't clicked")
  if (await viewOf().executeJavaScript(`document.querySelector('input[type=password]').value`)) t.fail('something was typed into the password field')
  await until(`document.querySelectorAll('.browser-strip__img').length >= 3`, 'the filmstrip with its stills')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await run(`document.querySelector('.browser-strip')?.scrollIntoView({ block: 'center' })`)
    await drawPage()
    await t.shot(`browser-drive-strip-${theme}`, window)
  }
  clearInterval(shown)
  server.close()
})
