// The agent using a Browser pane's page (run by `test/look.sh <dir> browser-drive`): a dev server here (the scene's
// own: Hamster Farm's seed shop), opened and searched by the agent, its steps as rows; then bought from, read, refused a password, its steps as a
// filmstrip; meanwhile the bar under the page, the user taking the page over with a click, minimizing it, and handing it back. Then a
// site beyond this computer (the docs, served inside the app): the agent asks first, the user allows it, and a confirm
// there the agent answers; its ask waits in the thread with a question of the agent's. Light and dark, into $SUPEREGO_SHOWCASE_OUT. On the way it checks what only the app can:
// the agent's typing reaches the page (its search asked the server), its pointer is drawn there and stays while it has
// the page, a real click takes the page from it, the password field is refused, handed back it drives again, the other
// site isn't touched until allowed, its confirm is answered by the agent in the pane, and one the user opens they answer
// there by hand (the page's dialogs are the pane's, not native sheets). Last, the dev server's Farm page, framing the
// docs' review widget: another site's frame, run apart from the page (in a process of its own), read with refs of its
// own once its site is allowed, clicked into and screenshotted. Then out of sight: the user on another thread, the agent
// searches the page no window shows (its thread's row says so); back on the thread, the same page comes to its pane,
// as the agent left it.
import { net, session, webContents } from 'electron'
import { createServer } from 'node:http'
import { openApp, threadRow } from './harness.mjs'
import { DOCS, FIFTH, FIRST, FOURTH, PORT, SECOND, THIRD } from './showcase/browser-drive-setup.mjs'

const ROWS = [
  ['Sunflower seeds', 'Food', 'A day of food', '20'], ['Carrot sticks', 'Treats', '+10% laps', '35'],
  ['Pumpkin seeds', 'Treats', '+20% laps', '40'], ['Wooden wheel', 'Wheels', '1 seed a lap', '50'],
  ['Yoghurt drops', 'Treats', 'A happy hamster', '60'], ['Hamster', 'Hamsters', 'Runs, breeds', '250'],
  ['Silver wheel', 'Wheels', '2 seeds a lap', '400'], ['Golden wheel', 'Wheels', '4 seeds a lap', '2,500'],
]
const SEEDS = 1240
const STYLE = `<style>
  body { margin: 0; font: 15px/1.4 -apple-system, system-ui, sans-serif; color: #3b2f2a; background: #fdf6ec; }
  header { display: flex; align-items: center; gap: 16px; padding: 22px 28px; font-size: 14px; }
  header strong { font-size: 17px; margin-right: auto; white-space: nowrap; }
  header a { color: #8a7766; text-decoration: none; } header a[aria-current] { color: #3b2f2a; font-weight: 600; }
  main { padding: 8px 28px 40px; } h1 { font-size: 30px; margin: 10px 0 20px; letter-spacing: -.01em; }
  .bar { display: flex; gap: 10px; margin-bottom: 18px; align-items: center; }
  .seeds { padding: 6px 12px; border-radius: 999px; background: #f6e3c4; font-weight: 600; white-space: nowrap; }
  input { font: inherit; padding: 9px 12px; border: 1px solid #e3d5c2; border-radius: 9px; background: white; }
  input[type=search] { flex: 1; }
  button { font: inherit; padding: 9px 16px; border: 0; border-radius: 999px; background: #f1e6d6; color: #3b2f2a; white-space: nowrap; }
  button.primary { background: #c46a2b; color: white; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; } th { text-align: left; font-weight: 500; color: #9a8573; font-size: 13px; padding: 8px; border-bottom: 1px solid #eadfcf; }
  td { padding: 10px 8px; border-bottom: 1px solid #f1e8dc; white-space: nowrap; } td:last-child, th:last-child { text-align: right; }
  .tag { padding: 2px 8px; border-radius: 6px; background: #f8e7d3; color: #a2541d; font-size: 13px; }
  .foot { color: #9a8573; font-size: 13px; margin-top: 14px; } [role=status] { color: #a2541d; margin-top: 10px; min-height: 1.4em; }
  .cage { display: flex; gap: 14px; align-items: end; max-width: 420px; padding: 18px 20px; margin-bottom: 18px; font-size: 34px;
    border: 3px solid #d8c3a5; border-radius: 14px; background: repeating-linear-gradient(90deg, transparent 0 22px, #eadcc6 22px 24px), #fbf1e2; }
  .cage small { font-size: 13px; color: #8a7766; margin-left: auto; }
  form { display: grid; gap: 12px; max-width: 320px; }
</style>`
const nav = (here) => `<header><strong>🐹 Hamster Farm</strong>${['Farm', 'Shop', 'Leaderboard'].map((n) => `<a href="/${n.toLowerCase()}"${n === here ? ' aria-current="page"' : ''}>${n}</a>`).join('')}</header>`
const rows = (q) => ROWS.filter((r) => !q || r.join(' ').toLowerCase().includes(q.toLowerCase()))
const tbody = (list) => list.map((r) => `<tr><td>${r[0]}</td><td><span class="tag">${r[1]}</span></td><td>${r[2]}</td><td>${r[3]}</td></tr>`).join('')
const SHOP = `<!doctype html><title>Shop · Hamster Farm</title>${STYLE}${nav('Shop')}<main>
  <h1>Seed shop</h1>
  <div class="bar"><span class="seeds" id="seeds">${SEEDS.toLocaleString('en')} seeds</span><input type="search" aria-label="Search" placeholder="Search"><button>All kinds</button><button class="primary" id="buy">Buy all shown</button></div>
  <table aria-label="Shop"><thead><tr><th>Item</th><th>Kind</th><th>Does</th><th>Price</th></tr></thead><tbody>${tbody(ROWS)}</tbody></table>
  <p class="foot">${ROWS.length} of ${ROWS.length} items</p><p role="status"></p>
  <script>
    const search = document.querySelector('input'), body = document.querySelector('tbody'), foot = document.querySelector('.foot')
    let seeds = ${SEEDS}
    search.addEventListener('input', async () => {
      const found = await (await fetch('/api/search?q=' + encodeURIComponent(search.value))).json()
      body.innerHTML = found.html
      foot.textContent = found.count + ' of ${ROWS.length} items'
    })
    document.querySelector('#buy').addEventListener('click', () => {
      const prices = [...body.querySelectorAll('tr td:last-child')].map((td) => Number(td.textContent.replace(',', '')))
      const cost = prices.reduce((sum, price) => sum + price, 0)
      const status = document.querySelector('[role=status]')
      if (cost > seeds) { status.textContent = 'Not enough seeds: that costs ' + cost; return }
      seeds -= cost
      document.querySelector('#seeds').textContent = seeds.toLocaleString('en') + ' seeds'
      status.textContent = 'Bought ' + prices.length + ' items for ' + cost + ' seeds'
    })
  </script></main>`
const LEADERBOARD = `<!doctype html><title>Leaderboard · Hamster Farm</title>${STYLE}${nav('Leaderboard')}<main>
  <h1>Leaderboard</h1><p>Sign in to see where your farm ranks.</p>
  <form onsubmit="event.preventDefault()"><label>Email <input type="email" name="email" autocomplete="email"></label>
  <label>Password <input type="password" name="password" autocomplete="current-password"></label><button class="primary">Sign in</button></form></main>`

const FARM = `<!doctype html><title>Farm · Hamster Farm</title>${STYLE}${nav('Farm')}<main>
  <h1>Your farm</h1>
  <div class="cage" aria-label="Cage"><span>🐹</span><span>🐹</span><span>🐹</span><small>Cage 1 · 3 of 4</small></div>
  <p>3 hamsters on their wheels, ${SEEDS.toLocaleString('en')} seeds in the bowl.</p>
  <iframe title="Shop review" src="https://docs.hamsterfarm.example/widget" style="width: 100%; max-width: 420px; height: 200px; border: 1px solid #eadfcf; border-radius: 12px; background: white"></iframe></main>`
const WIDGET = `<!doctype html><title>Shop review</title>${STYLE}<main style="padding: 14px 18px">
  <strong>Shop review</strong><p class="foot">From the Hamster Farm docs</p>
  <button class="primary" id="review">Mark reviewed</button><p role="status"></p>
  <script>document.querySelector('#review').addEventListener('click', () => { document.querySelector('[role=status]').textContent = 'Reviewed' })</script></main>`
const DOCS_PAGE = `<!doctype html><title>Shop · Hamster Farm docs</title>${STYLE}<header><strong>Hamster Farm docs</strong></header><main>
  <h1>The seed shop</h1><p>Buy all shown buys every item the list shows, as it's searched, if the bowl has the seeds.</p>
  <button class="primary" id="reset">Reset sample farm</button><p role="status"></p>
  <script>document.querySelector('#reset').addEventListener('click', () => { document.querySelector('[role=status]').textContent = confirm('Reset the sample farm? Its 3 hamsters go.') ? 'Sample farm reset' : 'Kept your farm' })</script></main>`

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
  response.end(url.pathname === '/leaderboard' ? LEADERBOARD : url.pathname === '/farm' ? FARM : SHOP)
}).listen(PORT)

await openApp({ name: 'browser-drive', timeout: 300_000 }, async (t) => {
  const { run, until } = t
  // The docs, a site beyond this computer: served here, so the scene needs no network (and asked for, it's seen).
  const docsAsked = []
  session.fromPartition('persist:browser').protocol.handle('https', (request) => {
    if (!request.url.startsWith('https://docs.hamsterfarm.example/')) return net.fetch(request, { bypassCustomProtocolHandlers: true })
    docsAsked.push(request.url)
    return new Response(request.url.endsWith('/widget') ? WIDGET : DOCS_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } })
  })
  await t.resize(1400, 860)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  // The farm a project, as a user's would be: its row in the sidebar, its name in the title bar (not its folder).
  await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: 'Check search and buying' })`)
  await until(`Boolean(${threadRow('Check search and buying')})`, 'the thread listed')
  await run(`${threadRow('Check search and buying')}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Check search and buying'`, 'the thread shown')
  await t.emulateFocus()
  // The window's buttons drawn in (`browser-drive-strip` is on the site: ../site/shots.sh); not on the phone, no window's.
  await t.lights()

  const pageUrl = `http://localhost:${PORT}/shop`
  /** The pane's page: its view, once the agent opened it. */
  const ours = (w) => w.getURL().startsWith(`http://localhost:${PORT}/`) || w.getURL().startsWith('https://docs.hamsterfarm.example/')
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
  if (!asked.includes('treats')) t.fail(`the page's search wasn't asked for "treats" (asked: ${JSON.stringify(asked)})`)
  if (await viewOf().executeJavaScript(`document.querySelector('input[type=search]').value`) !== 'treats') t.fail('the search field doesn\'t hold what the agent typed')
  await until(`document.querySelector('.browser-shot__img')?.naturalWidth > 0`, 'the screenshot shown')
  await until(`[...document.querySelectorAll('.step')].some((s) => s.textContent.includes('Typed') && s.querySelector('.browser-crop'))`, "the typing row's crop")
  if (await run(`Boolean(document.querySelector('.browser-strip'))`)) t.fail('three steps drawn as a filmstrip, not rows')
  // The run over, the page is the user's alone again, the agent's pointer gone with it (it stayed until then: drawn).
  await until(`document.querySelector('.browser-hand')?.textContent.includes('No one is driving')`, 'nobody has it after the run')
  for (let i = 0; i < 50 && await viewOf().executeJavaScript(`Boolean(document.querySelector('superego-agent'))`); i++) await new Promise((resolve) => setTimeout(resolve, 50))
  if (await viewOf().executeJavaScript(`Boolean(document.querySelector('superego-agent'))`)) t.fail("the agent's pointer stayed after its run")
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await drawPage()
    await t.shot(`browser-drive-rows-${theme}`, window)
  }

  // The second run: buying, the Leaderboard, a site elsewhere refused, then a question, holding the page.
  await send(SECOND)
  await until(`document.querySelector('.ask')?.textContent.includes('The Leaderboard needs you signed in')`, 'the question', 60_000)
  if (!(await viewOf().executeJavaScript(`location.pathname`)).startsWith('/leaderboard')) t.fail('the agent didn\'t go to the Leaderboard')
  await until(`document.querySelector('.browser-hand')?.textContent.includes('The Leaderboard needs you signed in')`, 'the bar, with the question')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await drawPage()
    await t.shot(`browser-drive-bar-${theme}`, pane)
  }
  // A real click in the page takes it over; Hand back gives it back.
  const pageDriver = t.on(viewOf, 'page')
  await pageDriver.mouse('input[type=email]')
  await until(`document.querySelector('.browser-hand')?.textContent.includes('You’re driving')`, 'the page taken over')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await drawPage()
    await t.shot(`browser-drive-taken-${theme}`, pane)
  }
  // Minimized: its card over the composer, the page no window's now; expanded, it's in its pane again, still the user's.
  await t.click('button[aria-label="Minimize the browser"]')
  await until(`document.querySelector('.browser-mini')?.textContent.includes('You’re driving') && !document.querySelector('.browser-frame')`, 'the card')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`browser-drive-minimized-${theme}`, window)
  }
  await t.click('button[aria-label="Expand the browser"]')
  await until(`document.querySelector('.browser-frame .browser-hand')?.textContent.includes('You’re driving')`, 'expanded, the page still theirs')
  // Handed back alone, the agent isn't told: its question waits.
  await t.click('.browser-hand button', 'Hand back')
  await until(`document.querySelector('.browser-hand')?.textContent.includes('You handed the page back')`, 'the page handed back')
  // Answered: it goes on, and is refused the password; more than three steps, a filmstrip.
  await run(`[...document.querySelectorAll('.ask button')].find((b) => b.textContent.includes('Go on')).click()`)
  await until(`document.body.textContent.includes('Buying works')`, 'the second run done', 60_000)
  if (!(await results()).includes("which the agent doesn't type")) t.fail('the password field wasn\'t refused')
  // Buy all shown sits past the narrow pane's edge: clicked where it shows, the page scrolled to it.
  if (!(await results()).includes('Clicked button \\"Buy all shown\\"')) t.fail("Buy all shown wasn't clicked")
  if (await viewOf().executeJavaScript(`document.querySelector('input[type=password]').value`)) t.fail('something was typed into the password field')
  await until(`document.querySelectorAll('.browser-strip__img').length >= 3`, 'the filmstrip with its stills')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await run(`document.querySelector('.browser-strip')?.scrollIntoView({ block: 'center' })`)
    await drawPage()
    await t.shot(`browser-drive-strip-${theme}`, window)
  }
  // Its run over, its pointer goes with it.
  await until(`document.querySelector('.browser-hand')?.textContent.includes('No one is driving')`, 'nobody has it after the second run')
  for (let i = 0; i < 50 && await viewOf().executeJavaScript(`Boolean(document.querySelector('superego-agent'))`); i++) await new Promise((resolve) => setTimeout(resolve, 50))
  if (await viewOf().executeJavaScript(`Boolean(document.querySelector('superego-agent'))`)) t.fail("the agent's pointer stayed after its run")

  // The third run: the docs, a site beyond this computer. Asked first, in the thread with the agent's question (in the
  // order asked, the line above the composer counting both): nothing of it loads until then.
  const siteCard = `[...document.querySelectorAll('.thread .ask')].find((c) => c.textContent.includes('Let the agent use hamsterfarm.example?'))`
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
  await run(`document.getElementById('lights').style.visibility = 'hidden'`)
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
  await run(`document.getElementById('lights').style.visibility = ''`)
  // The pane's page placed in the window again (narrowed to a phone, it wasn't): the agent uses it once allowed.
  await until(`document.querySelector('.browser-frame .web-view')?.getBoundingClientRect().width > 0`, 'the page beside the thread again')
  await new Promise((resolve) => setTimeout(resolve, 800))
  await run(`[...${siteCard}.querySelectorAll('.ask-option')].find((b) => b.textContent.includes('Allow') && !b.textContent.includes('Always')).click()`)
  await until(`!(${siteCard})`, 'the ask answered')
  await run(`[...document.querySelectorAll('.thread .ask .ask-option')].find((b) => b.textContent.includes('Reset it')).click()`)
  await until(`!document.querySelector('.thread .ask')`, 'the question answered')
  // Allowed: it goes there, reads it, and its click opens a confirm, which it answers.
  await until(`document.body.textContent.includes('Sample farm reset.')`, 'the third run done', 60_000)
  if (!docsAsked.length) t.fail("the docs weren't loaded once allowed")
  if (await viewOf().executeJavaScript(`document.querySelector('[role=status]')?.textContent`) !== 'Sample farm reset') t.fail("the docs' confirm wasn't accepted")
  const said = await results()
  if (!said.includes('A confirm dialog is open: \\"Reset the sample farm? Its 3 hamsters go.\\"')) t.fail("the click's outcome didn't say a confirm opened")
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
  await until(`document.querySelector('.browser-hand')?.textContent.includes('No one is driving')`, 'nobody has it after the third run')
  await t.on(viewOf, 'page').mouse('#reset')
  await until(`document.querySelector('.browser-dialog')?.textContent.includes('Reset the sample farm? Its 3 hamsters go.')`, "the page's confirm in the pane")
  if (!await run(`document.querySelector('.browser-dialog__sheet') && document.activeElement?.textContent === 'OK'`)) t.fail("the confirm's OK doesn't have the keyboard")
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`browser-drive-page-dialog-${theme}`, pane)
  }
  await run(`[...document.querySelectorAll('.browser-dialog button')].find((b) => b.textContent === 'Cancel').click()`)
  await until(`!document.querySelector('.browser-dialog')`, 'the confirm answered')
  for (let i = 0; i < 50 && await viewOf()?.executeJavaScript(`document.querySelector('[role=status]')?.textContent`) !== 'Kept your farm'; i++) await new Promise((resolve) => setTimeout(resolve, 50))
  if (await viewOf()?.executeJavaScript(`document.querySelector('[role=status]')?.textContent`) !== 'Kept your farm') t.fail("the user's Cancel didn't reach the page")

  // The fourth run: the Farm page frames the docs' widget, another site's frame run apart from the page (the docs allowed
  // in this thread): read with refs of its own, clicked into, looked at.
  await send(FOURTH)
  await until(`document.body.textContent.includes('Marked the shop reviewed')`, 'the fourth run done', 60_000)
  const widget = () => viewOf()?.mainFrame.framesInSubtree.find((f) => f.url.endsWith('/widget'))
  if (!widget()) t.fail("the Farm page's docs widget isn't framed")
  else if (widget().processId === viewOf().mainFrame.processId) t.fail("the docs widget runs in the page's process: not a frame run apart, so this doesn't check those")
  if (await widget()?.executeJavaScript(`document.querySelector('[role=status]').textContent`) !== 'Reviewed') t.fail("the agent's click didn't reach the widget's button")
  const fourth = await results()
  if (!/frame \\"docs\.hamsterfarm\.example\\"/.test(fourth)) t.fail("the widget wasn't read into the snapshot")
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
  await until(`Boolean(${threadRow('Something else')})`, 'the other thread listed')
  await run(`${threadRow('Something else')}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Something else'`, 'the other thread shown')
  const pagesBefore = webContents.getAllWebContents().filter(ours).length
  await send(FIFTH)
  const row = `${threadRow('Check search and buying')}`
  await until(`Boolean(${row}?.querySelector('.browser-unseen-badge'))`, "the thread's row saying its page is used out of sight", 60_000)
  await until(() => asked.includes('golden'), "the agent's search, out of sight", 30_000).catch(async (error) => {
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
  await until(`document.querySelector('.thread__title')?.textContent === 'Check search and buying'`, 'the thread shown again')
  await until(`!${row}?.querySelector('.browser-unseen-badge')`, 'the mark gone, the page in sight')
  if (webContents.getAllWebContents().filter(ours).length !== pagesBefore) t.fail('showing the thread opened another page, not the one the agent used')
  if (await viewOf().executeJavaScript(`document.querySelector('input[type=search]').value`) !== 'golden') t.fail("the pane doesn't show the page as the agent left it")
  await run(`[...document.querySelectorAll('.thread .ask .ask-option')].find((b) => b.textContent.includes('Leave it')).click()`)
  await until(`document.body.textContent.includes('Left it as it is.')`, 'the fifth run done', 60_000)

  clearInterval(shown)
  server.close()
})
