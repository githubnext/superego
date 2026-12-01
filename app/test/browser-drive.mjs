// The agent using a Browser pane's page (run by `test/look.sh <dir> browser-drive`): a dev server here (the scene's
// own), opened and searched by the agent, its steps as rows; then exported, read, refused a password, its steps as a
// filmstrip; meanwhile the bar over the page, the user taking the page over with a click and handing it back. Then a
// site beyond this computer (the docs, served inside the app): the agent asks first, the user allows it, and a confirm
// there the agent answers; its ask waits in the thread with a question of the agent's. Light and dark, into $SUPEREGO_SHOWCASE_OUT. On the way it checks what only the app can:
// the agent's typing reaches the page (its search asked the server), its pointer is drawn there and stays while it has
// the page, a real click takes the page from it, the password field is refused, handed back it drives again, the other
// site isn't touched until allowed, its confirm is answered by the agent in the pane, and one the user opens they answer
// there by hand (the page's dialogs are the pane's, not native sheets). Last, the dev server's Overview, framing the
// docs' review widget: another site's frame, run apart from the page (in a process of its own), read with refs of its
// own once its site is allowed, clicked into and screenshotted. Then out of sight: the user on another thread, the agent
// searches the page no window shows (its thread's row says so); back on the thread, the same page comes to its pane,
// as the agent left it.
import { net, session, webContents } from 'electron'
import { createServer } from 'node:http'
import { openApp } from './harness.mjs'
import { DOCS, FIFTH, FIRST, FOURTH, PORT, SECOND, THIRD } from './showcase/browser-drive-setup.mjs'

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

const OVERVIEW = `<!doctype html><title>Overview · Ledger</title>${STYLE}${nav('Overview')}<main>
  <h1>Overview</h1><p>November: 8 transactions, 3 exported.</p>
  <iframe title="Export review" src="https://docs.ledger.example/widget" style="width: 100%; max-width: 420px; height: 220px; border: 1px solid #e6e4dd; border-radius: 12px; background: white"></iframe></main>`
const WIDGET = `<!doctype html><title>Export review</title>${STYLE}<main style="padding: 14px 18px">
  <strong>Export review</strong><p class="foot">From the Ledger docs</p>
  <button class="primary" id="review">Mark reviewed</button><p role="status"></p>
  <script>document.querySelector('#review').addEventListener('click', () => { document.querySelector('[role=status]').textContent = 'Reviewed' })</script></main>`
const DOCS_PAGE = `<!doctype html><title>Export · Ledger docs</title>${STYLE}<header><strong>Ledger docs</strong></header><main>
  <h1>Exporting</h1><p>Export CSV writes date, payee, category and amount, one row per transaction shown.</p>
  <button class="primary" id="reset">Reset sample data</button><p role="status"></p>
  <script>document.querySelector('#reset').addEventListener('click', () => { document.querySelector('[role=status]').textContent = confirm('Reset the sample data? Your 8 transactions go.') ? 'Sample data reset' : 'Kept your data' })</script></main>`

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
  response.end(url.pathname === '/reports' ? REPORTS : url.pathname === '/overview' ? OVERVIEW : TRANSACTIONS)
}).listen(PORT)

await openApp({ name: 'browser-drive', timeout: 300_000 }, async (t) => {
  const { run, until } = t
  // The docs, a site beyond this computer: served here, so the scene needs no network (and asked for, it's seen).
  const docsAsked = []
  session.fromPartition('persist:browser').protocol.handle('https', (request) => {
    if (!request.url.startsWith('https://docs.ledger.example/')) return net.fetch(request, { bypassCustomProtocolHandlers: true })
    docsAsked.push(request.url)
    return new Response(request.url.endsWith('/widget') ? WIDGET : DOCS_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } })
  })
  await t.resize(1400, 860)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: 'Check search and export' })`)
  await until(`[...document.querySelectorAll('.superego-list-item')].some((li) => li.textContent.includes('Check search and export'))`, 'the thread listed')
  await run(`[...document.querySelectorAll('.superego-list-item')].find((li) => li.textContent.includes('Check search and export')).click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Check search and export'`, 'the thread shown')
  await t.emulateFocus()

  const pageUrl = `http://localhost:${PORT}/transactions`
  /** The pane's page: its view, once the agent opened it. */
  const ours = (w) => w.getURL().startsWith(`http://localhost:${PORT}/`) || w.getURL().startsWith('https://docs.ledger.example/')
  const viewOf = () => webContents.getAllWebContents().find((w) => ours(w) && !w.isLoading())
  // A headless window is never on the screen, so its pages count as hidden, and a hidden page takes no input: on the
  // screen, the user's is shown. Kept drawing, as a shown one is.
  const shown = setInterval(() => { for (const w of webContents.getAllWebContents()) if (ours(w)) w.setBackgroundThrottling(false) }, 20)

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
  await until(`document.querySelector('.browser-shot__img')?.naturalWidth > 0`, 'the screenshot shown')
  await until(`[...document.querySelectorAll('.step')].some((s) => s.textContent.includes('Typed') && s.querySelector('.browser-crop'))`, "the typing row's crop")
  if (await run(`Boolean(document.querySelector('.browser-strip'))`)) t.fail('three steps drawn as a filmstrip, not rows')
  // The run over, the page is the user's alone again, the agent's pointer gone with it (it stayed until then: drawn).
  await until(`!document.querySelector('.browser-driving')`, 'the bar gone with the run')
  for (let i = 0; i < 50 && await viewOf().executeJavaScript(`Boolean(document.querySelector('superego-agent'))`); i++) await new Promise((resolve) => setTimeout(resolve, 50))
  if (await viewOf().executeJavaScript(`Boolean(document.querySelector('superego-agent'))`)) t.fail("the agent's pointer stayed after its run")
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await drawPage()
    await t.shot(`browser-drive-rows-${theme}`, window)
  }

  // The second run: export, Reports, a site elsewhere refused, then a question, holding the page.
  await send(SECOND)
  await until(`document.querySelector('.ask')?.textContent.includes('Reports needs you signed in')`, 'the question', 60_000)
  if (!(await viewOf().executeJavaScript(`location.pathname`)).startsWith('/reports')) t.fail('the agent didn\'t go to Reports')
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
  await run(`[...document.querySelectorAll('.ask button')].find((b) => b.textContent.includes('Go on')).click()`)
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
  // Its run over, its pointer goes with it.
  await until(`!document.querySelector('.browser-driving')`, 'the bar gone with the second run')
  for (let i = 0; i < 50 && await viewOf().executeJavaScript(`Boolean(document.querySelector('superego-agent'))`); i++) await new Promise((resolve) => setTimeout(resolve, 50))
  if (await viewOf().executeJavaScript(`Boolean(document.querySelector('superego-agent'))`)) t.fail("the agent's pointer stayed after its run")

  // The third run: the docs, a site beyond this computer. Asked first, in the thread with the agent's question (in the
  // order asked, the line above the composer counting both): nothing of it loads until then.
  const siteCard = `[...document.querySelectorAll('.thread .ask')].find((c) => c.textContent.includes('Let the agent use ledger.example?'))`
  await send(THIRD)
  await until(`Boolean(${siteCard}) && document.querySelectorAll('.thread .ask').length === 2`, 'the ask and the question', 60_000)
  await until(`document.querySelector('.dock .answering')?.textContent.includes('1 of 2')`, 'the line above the composer counting both')
  if (await run(`${siteCard}.getAttribute('aria-label')`) !== 'Permission') t.fail("the site's ask isn't a permission")
  if (await run(`Boolean(document.querySelector('.browser-site-ask'))`)) t.fail('the old card over the composer is back')
  if (docsAsked.length) t.fail(`the docs loaded before the user allowed the site (${docsAsked.join(', ')})`)
  if ((await t.call('thread.list', {})).find((th) => th.id === id)?.status?.state !== 'blocked') t.fail("the thread doesn't wait on the user")
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
    await drawPage()
    await t.shot(`browser-drive-ask-${theme}`, window)
  }
  // On a phone: the same two, in the thread.
  const emulation = t.contents().debugger
  if (!emulation.isAttached()) emulation.attach()
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await emulation.sendCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 2, mobile: true })
    await until(`innerWidth === 390`, 'a phone’s width')
    await run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
    await t.shot(`browser-drive-ask-phone-${theme}`)
    await emulation.sendCommand('Emulation.clearDeviceMetricsOverride')
    await until(`innerWidth === 1400`, 'the window’s width again')
  }
  // The pane's page placed in the window again (narrowed to a phone, it wasn't): the agent uses it once allowed.
  await until(`document.querySelector('.browser-frame .web-view')?.getBoundingClientRect().width > 0`, 'the page beside the thread again')
  await new Promise((resolve) => setTimeout(resolve, 800))
  await run(`[...${siteCard}.querySelectorAll('.ask-option')].find((b) => b.textContent.includes('Allow') && !b.textContent.includes('Always')).click()`)
  await until(`!(${siteCard})`, 'the ask answered')
  await run(`[...document.querySelectorAll('.thread .ask .ask-option')].find((b) => b.textContent.includes('Reset it')).click()`)
  await until(`!document.querySelector('.thread .ask')`, 'the question answered')
  // Allowed: it goes there, reads it, and its click opens a confirm, which it answers.
  await until(`document.body.textContent.includes('Sample data reset.')`, 'the third run done', 60_000)
  if (!docsAsked.length) t.fail("the docs weren't loaded once allowed")
  if (await viewOf().executeJavaScript(`document.querySelector('[role=status]')?.textContent`) !== 'Sample data reset') t.fail("the docs' confirm wasn't accepted")
  const said = await results()
  if (!said.includes('A confirm dialog is open: \\"Reset the sample data? Your 8 transactions go.\\"')) t.fail("the click's outcome didn't say a confirm opened")
  if (!said.includes('Accepted the confirm dialog')) t.fail("the confirm wasn't answered with browser_dialog")
  // The run's steps open, its dialog answered among them.
  await run(`document.querySelectorAll('.browser-strip__head')[1]?.click()`)
  await until(`[...document.querySelectorAll('.step')].some((s) => s.textContent.includes('Accepted a dialog'))`, "the dialog's row")
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await run(`[...document.querySelectorAll('.step')].find((s) => s.textContent.includes('Accepted a dialog'))?.scrollIntoView({ block: 'center' })`)
    await drawPage()
    await t.shot(`browser-drive-dialog-${theme}`, window)
  }
  // The user's own: a click in the page opens the confirm, drawn in the pane over the page (nothing native), and they
  // answer it there.
  await until(`!document.querySelector('.browser-driving')`, 'the bar gone with the third run')
  await t.on(viewOf, 'page').mouse('#reset')
  await until(`document.querySelector('.browser-dialog')?.textContent.includes('Reset the sample data? Your 8 transactions go.')`, "the page's confirm in the pane")
  if (!await run(`document.querySelector('.browser-dialog__sheet') && document.activeElement?.textContent === 'OK'`)) t.fail("the confirm's OK doesn't have the keyboard")
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`browser-drive-page-dialog-${theme}`, pane)
  }
  await run(`[...document.querySelectorAll('.browser-dialog button')].find((b) => b.textContent === 'Cancel').click()`)
  await until(`!document.querySelector('.browser-dialog')`, 'the confirm answered')
  for (let i = 0; i < 50 && await viewOf()?.executeJavaScript(`document.querySelector('[role=status]')?.textContent`) !== 'Kept your data'; i++) await new Promise((resolve) => setTimeout(resolve, 50))
  if (await viewOf()?.executeJavaScript(`document.querySelector('[role=status]')?.textContent`) !== 'Kept your data') t.fail("the user's Cancel didn't reach the page")

  // The fourth run: Overview frames the docs' widget, another site's frame run apart from the page (the docs allowed
  // in this thread): read with refs of its own, clicked into, looked at.
  await send(FOURTH)
  await until(`document.body.textContent.includes('Marked the export reviewed')`, 'the fourth run done', 60_000)
  const widget = () => viewOf()?.mainFrame.framesInSubtree.find((f) => f.url.endsWith('/widget'))
  if (!widget()) t.fail("Overview's docs widget isn't framed")
  else if (widget().processId === viewOf().mainFrame.processId) t.fail("the docs widget runs in the page's process: not a frame run apart, so this doesn't check those")
  if (await widget()?.executeJavaScript(`document.querySelector('[role=status]').textContent`) !== 'Reviewed') t.fail("the agent's click didn't reach the widget's button")
  const fourth = await results()
  if (!/frame \\"docs\.ledger\.example\\"/.test(fourth)) t.fail("the widget wasn't read into the snapshot")
  if (!/button \\"Mark reviewed\\" \[ref=f\d+e\d+\]/.test(fourth)) t.fail("the widget's button has no ref of its frame's")
  if (!fourth.includes('Clicked button \\"Mark reviewed\\"')) t.fail("the widget's button wasn't clicked")
  if (/screenshot would show/.test(fourth)) t.fail('the screenshot was refused over the allowed frame')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
    await drawPage()
    await t.shot(`browser-drive-frame-${theme}`, window)
  }

  // The fifth run, out of sight: the user looks at another thread, so no window shows the page; the agent searches it
  // there, and its thread's row says it uses a page out of sight while it holds it (it asks meanwhile).
  await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: 'Something else' })`)
  await until(`[...document.querySelectorAll('.superego-list-item')].some((li) => li.textContent.includes('Something else'))`, 'the other thread listed')
  await run(`[...document.querySelectorAll('.superego-list-item')].find((li) => li.textContent.includes('Something else')).click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Something else'`, 'the other thread shown')
  const pagesBefore = webContents.getAllWebContents().filter(ours).length
  await send(FIFTH)
  const row = `[...document.querySelectorAll('.superego-list-item')].find((li) => li.textContent.includes('Check search and export'))`
  await until(`Boolean(${row}?.querySelector('.browser-unseen-badge'))`, "the thread's row saying its page is used out of sight", 60_000)
  await until(() => asked.includes('fees'), "the agent's search, out of sight", 30_000).catch(async (error) => {
    console.error('the fifth run so far:', (await results()).slice(-6000))
    throw error
  })
  if (!(await results()).includes('"unseen":true')) t.fail("the steps out of sight don't say so")
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`browser-drive-unseen-${theme}`, window)
  }
  // Back on its thread: the same page comes to its pane, as the agent left it (not a new one), now in sight.
  await run(`${row}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Check search and export'`, 'the thread shown again')
  await until(`!${row}?.querySelector('.browser-unseen-badge')`, 'the mark gone, the page in sight')
  if (webContents.getAllWebContents().filter(ours).length !== pagesBefore) t.fail('showing the thread opened another page, not the one the agent used')
  if (await viewOf().executeJavaScript(`document.querySelector('input[type=search]').value`) !== 'fees') t.fail("the pane doesn't show the page as the agent left it")
  await run(`[...document.querySelectorAll('.thread .ask .ask-option')].find((b) => b.textContent.includes('Leave it')).click()`)
  await until(`document.body.textContent.includes('Left it as it is.')`, 'the fifth run done', 60_000)

  clearInterval(shown)
  server.close()
})
