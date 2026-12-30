// Web access: the daemon serves the same window to a browser, to devices paired from Settings → Remote & Access → Web access, by their
// cookie: a phone's layout there, images and artifacts over it, a framed page's Back, another origin refused, a code typed in, a device revoked.
import { createServer } from 'node:http'
import { BrowserWindow } from 'electron'
import { fitted } from './common.mjs'

export default async function web(t, s) {
  const port = 20000 + Math.floor(Math.random() * 20000)
  await t.call('settings.set', { key: 'web.port', value: port })
  await t.call('settings.set', { key: 'web.access', value: 'local' })
  await t.click('.app__settings')
  await t.click('.settings__nav button', 'Remote & Access')
  await t.until(`[...document.querySelectorAll('.web-access button')].some((b) => b.textContent === 'Pair a device')`, 'Pair a device')
  await t.click('.web-access button', 'Pair a device')
  await t.until(`Boolean(document.querySelector('.web-pair__qr svg'))`, 'a pairing link and its QR code')
  const url = await t.run(`document.querySelector('.web-pair__link').textContent`)
  if (!new RegExp(`^http://127\\.0\\.0\\.1:${port}/#pair=`).test(url)) t.fail(`pairing link ${url}`)
  const main = t.win()
  const desktop = t.on(() => main.webContents, 'desktop')
  // As wide as the whole desktop (Electron's 800 would collapse the sidebar: media.ts).
  const browser = new BrowserWindow({ show: false, width: 1280, height: 760, webPreferences: { sandbox: true, contextIsolation: true } })
  const b = t.on(() => browser.webContents, 'browser')
  await browser.loadURL(url)
  await b.until(`window.superego.web === true && location.href === 'http://127.0.0.1:${port}/'`, 'web bridge, the ticket out of the address bar')
  // Paired: the device is listed, and the ticket is spent.
  await desktop.until(`!document.querySelector('.web-pair') && document.querySelectorAll('.web-device').length === 1`, 'the paired device listed')
  desktop.key('Escape', [])
  await desktop.until(`!document.querySelector('.settings')`, 'Settings closed')
  const helloRow = `[...document.querySelectorAll('.superego-list-item')].find((li) => li.textContent.includes('hello from smoke'))`
  await b.until(`Boolean(${helloRow})`, 'threads in the browser')
  await b.run(`${helloRow}.click()`)
  await b.until(`document.querySelector('.transcript')?.textContent.includes('echo: hello from smoke')`, 'a transcript in the browser')

  // A phone: one column, the threads in a drawer from the bar at the top.
  browser.setContentSize(390, 844)
  await b.until(`Boolean(document.querySelector('.app__mobilebar')) && !document.querySelector('.app__sidebar')`, 'phone layout')
  await b.click('.app__mobilebar button')
  await b.until(`Boolean(document.querySelector('.app__drawer > .app__sidebar'))`, 'drawer open')
  await b.run(`${helloRow}.click()`)
  await b.until(`!document.querySelector('.app__sidebar')`, 'drawer closes on picking a thread')
  // A thread finishing while another is shown: Commands, from ⌘ at the drawer's Settings row (no ⌘K on a phone), has
  // Unread threads, which has it, and goes there. Finished first: with nothing else unread (the areas before may have
  // seen them all), Unread threads only says "Nothing unread" while it's still working.
  await b.call('thread.start', { title: 'unread on the phone', prompt: 'finish while away' })
  await b.until(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((x) => x.title === 'unread on the phone')?.status.state === 'done')`, 'the thread finished while away')
  await b.click('.app__mobilebar button')
  await b.until(`Boolean(document.querySelector('.app__drawer .psb-settings .psb-commands')) && Boolean(document.querySelector('.app__drawer .psb-superego'))`, 'Superego and Settings, ⌘ at its end, at the foot of the drawer on a phone')
  await b.click('.app__drawer .psb-commands')
  await b.until(`Boolean(document.querySelector('.palette .palette__input'))`, 'Commands on a phone')
  await b.type('.palette .palette__input', 'Unread threads')
  await b.until(`[...document.querySelectorAll('.palette .palette__title')].some((i) => i.textContent === 'Unread threads…')`, 'Unread threads in Commands')
  await b.run(`[...document.querySelectorAll('.palette .palette__list li')].find((i) => i.querySelector('.palette__title')?.textContent === 'Unread threads…').click()`)
  await b.until(`[...document.querySelectorAll('.unread-list .palette__list li')].some((i) => i.textContent.includes('unread on the phone'))`, 'the finished thread in Unread')
  await b.run(`[...document.querySelectorAll('.unread-list .palette__list li')].find((i) => i.textContent.includes('unread on the phone')).click()`)
  await b.until(`document.querySelector('.app__mobilebar')?.textContent.includes('unread on the phone') && !document.querySelector('.app__sidebar')`, 'Unread went to the thread')
  await b.until(`!document.querySelector('.unread-list')`, 'the unread list closed')
  // A data view on a phone: the skills, placed beside the thread, in its sheet and drawn from data.
  await b.call('app.settings.set', { key: 'app.layout', value: { place: { 'skills.view': 'beside' } } }, 'app')
  await b.click('button.app__mobiletitle')
  await b.until(`document.querySelector('.thread-sheet .data-view--beside')?.textContent.includes('$smoke-skill') && document.querySelector('.thread-sheet .data-view--beside')?.textContent.includes('Checks the smoke.')`, "the skills data view in the thread's sheet")
  await b.click('.app__scrim--sheet')
  await b.until(`!document.querySelector('.thread-sheet')`, 'the sheet closed')
  await b.click('.app__mobilebar button')
  await b.until(`Boolean(document.querySelector('.app__drawer > .app__sidebar'))`, 'drawer open again')
  // Superego from the drawer's Superego row: its thread shown, and its Clear in the thread's sheet (the title bar's, on a phone).
  // The drawer closes at the click, but the thread shows only once the daemon hands it over (made, the first time): a
  // sheet opened before then is the previous thread's, and goes as the selection moves.
  await b.click('.app__drawer .psb-superego')
  await b.until(`!document.querySelector('.app__sidebar') && document.querySelector('button.app__mobiletitle .app__mobiletitle-text')?.textContent === 'Superego'`, "Superego's thread shown on a phone")
  await b.click('button.app__mobiletitle')
  await b.until(`Boolean(document.querySelector('.thread-sheet .thread-sheet__hosted:not([hidden]) [data-item="view:superego-agent.clear"]')) && !document.querySelector('.thread-sheet [data-item="archive"]')`, "Superego's Clear in the thread's sheet")
  // The model's row there shows the details (beside the thread, wide) in the sheet.
  await b.click('.thread-sheet [data-item="view:threads.model"]')
  await b.until(`Boolean(document.querySelector('.thread-sheet .threads-details'))`, 'thread details in the sheet')
  await b.click('.thread-sheet [data-item="view:threads.model"]')
  await b.click('.app__scrim--sheet')
  await b.until(`!document.querySelector('.thread-sheet')`, 'the sheet closed')
  // Settings, from the drawer's foot, has the layout to edit (in a browser, in a dialog) back to the defaults.
  await b.click('.app__mobilebar button')
  await b.until(`Boolean(document.querySelector('.app__drawer .app__settings'))`, 'Settings at the foot of the drawer')
  await b.click('.app__drawer .app__settings')
  // As iOS's Settings: a list of its pages in two groups, a row opening its page.
  await b.until(`Boolean(document.querySelector('.settings__groups .settings__row')) && [...document.querySelectorAll('.settings__group-title')].map((g) => g.textContent).join() === 'This app,Machine'`, 'Settings on a phone, its list')
  await b.click('.settings__row', 'Workspace')
  await b.until(`[...document.querySelectorAll('.setting[data-key="app.layout"] button')].some((b) => b.textContent === 'Edit layout…')`, 'the layout in Settings')
  await b.click('.setting[data-key="app.layout"] button', 'Edit layout…')
  await b.until(`Boolean(document.querySelector('.layout-editor__text')) && !document.querySelector('.settings')`, "the browser's layout in a dialog")
  await b.type('.layout-editor__text', '{ "place": { "threads.details": "dock" } }')
  await b.click('.layout-editor button', 'Save')
  await b.until(`document.querySelector('.layout-editor .layout-note.is-problem')?.textContent.includes('no place "dock"')`, 'a layout that does not read, noted')
  await b.type('.layout-editor__text', '{}')
  await b.click('.layout-editor button', 'Save')
  await b.until(`!document.querySelector('.layout-editor') && Boolean(document.querySelector('.app__mobilebar [aria-label="Projects"]'))`, 'the layout back from the dialog')
  await b.call('app.settings.set', { key: 'app.layout', value: {} }, 'app')

  // Images over the WebSocket, on a phone: the thread's images load, and the lightbox fills the screen.
  await b.click('.app__mobilebar button')
  await b.until(`Boolean(document.querySelector('.app__drawer > .app__sidebar'))`, 'drawer open again')
  await b.run(`[...document.querySelectorAll('.superego-list-item')].find((li) => li.textContent.includes('show me the screens')).click()`)
  // Each is read as it nears the screen: scrolled to in turn.
  await b.until(`(() => { document.querySelector('.images--single')?.scrollIntoView({ block: 'center' }); return Boolean(document.querySelector('.images--single .images__frame.is-ready')) })()`, 'an image read over the web')
  await b.until(`(() => { document.querySelector('.images--carousel')?.scrollIntoView({ block: 'center' }); return Boolean(document.querySelector('.images--carousel .images__frame.is-ready')) })()`, 'images read over the web')
  await b.click('.images--single .images__frame')
  await b.until(`document.querySelector('.lightbox .lightbox__image.is-ready') && document.querySelector('.lightbox').getBoundingClientRect().width === innerWidth`, 'lightbox on a phone')
  await b.click('.lightbox__bar button[aria-label="Close"]')
  await b.until(`!document.querySelector('.lightbox')`, 'lightbox closed on a phone')
  await b.run(`(() => { const f = document.querySelectorAll('.images--single')[1]; f.scrollIntoView({ block: 'center' }); f.querySelector('.images__frame').click() })()`)
  await b.until(fitted, 'a tall image fitted on a phone')
  await b.click('.lightbox__bar button[aria-label="Close"]')
  await b.until(`!document.querySelector('.lightbox')`, 'tall lightbox closed on a phone')

  // An artifact over the web, by the device's cookie: the page, and a file it links to (from its sandbox's own origin).
  await desktop.call('file.write', { thread: s.paned, path: 'pic.html', content: `<img src="dot.svg" onload="parent.postMessage('loaded', '*')" onerror="parent.postMessage('failed', '*')">` })
  await desktop.call('file.write', { thread: s.paned, path: 'dot.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>' })
  await b.run(`(() => {
    addEventListener('message', (event) => { window.smokeArtifact = event.data }, { once: true })
    const frame = document.createElement('iframe')
    frame.sandbox = 'allow-scripts'
    frame.src = window.superego.artifactUrl('local', '${s.paned}', 'pic.html')
    document.body.append(frame)
  })()`)
  const artifact = await b.until(`window.smokeArtifact`, "an artifact's file over the web", 5000)
  if (artifact !== 'loaded') t.fail(`an artifact's file over the web: ${artifact}`)
  // Another origin's WebSocket is refused, cookie or not (localhost is this computer, but not this page's origin).
  const crossSite = await b.run(`new Promise((resolve) => { const ws = new WebSocket('ws://localhost:' + location.port + '/rpc'); ws.onopen = () => resolve('open'); ws.onerror = () => resolve('refused') })`)
  if (crossSite !== 'refused') t.fail(`a WebSocket from another origin got in: ${crossSite}`)

  // Wide again: panes side by side.
  browser.setContentSize(1280, 760)
  // Back in a framed page: from another site a link led to, to where the pane sent it, and on along the pane's addresses.
  // The window's own history is every frame's in it: the other pane's page, which went on last, and the window stay put.
  const site = async (html) => {
    const server = createServer((_request, response) => { response.setHeader('content-type', 'text/html'); response.end(html) })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    return { server, url: `http://127.0.0.1:${server.address().port}/` }
  }
  const example = await site('<title>example</title>')
  const docs = await site(`<title>docs</title><a href="${example.url}">Example</a>`)
  const framing = (await b.call('thread.start', { title: 'framed pages' })).id
  const framingRow = `[...document.querySelectorAll('.superego-list-item')].find((li) => li.textContent.includes('framed pages'))`
  await b.until(`Boolean(${framingRow})`, 'the thread of framed pages')
  await b.run(`${framingRow}.click()`)
  const paged = []
  for (const name of ['one', 'two']) {
    await b.call('pane.open', { thread: framing, kind: 'browser', params: { url: `${docs.url}?${name}` } })
    paged.push((await b.call('thread.list')).find((x) => x.id === framing).panes.at(-1).id)
  }
  const pages = browser.webContents.mainFrame
  const framed = () => pages.frames.map((f) => f.url).filter((url) => url.startsWith(docs.url) || url.startsWith(example.url)).sort()
  const shows = (urls, what) => b.until(() => framed().join() === [...urls].sort().join(), what)
  const button = (at, label) => `[...document.querySelectorAll('.browser-frame')].find((f) => f.querySelector('iframe')?.src === ${JSON.stringify(at)})?.querySelector('button[aria-label="${label}"]')`
  const press = async (at, label) => {
    await b.until(`${button(at, label)}?.disabled === false`, `${label} from ${at}`)
    await b.run(`${button(at, label)}.click()`)
  }
  const [one, two] = [`${docs.url}?one`, `${docs.url}?two`]
  await shows([one, two], 'two framed pages')
  for (const url of [one, two]) {
    await b.until(`${button(url, 'Back')}?.disabled === true && !${button(url, 'Back')}.closest('[aria-busy="true"]')`, `no Back yet at ${url}`)
    await pages.frames.find((f) => f.url === url).executeJavaScript(`document.querySelector('a').click()`)
    await b.until(`${button(url, 'Back')}?.disabled === false`, `Back once a link led off ${url}`)
  }
  await shows([example.url, example.url], 'both at the other site')
  const lengthBefore = await b.run('history.length')
  await press(one, 'Back')
  await shows([one, example.url], 'Back in one pane only')
  await b.call('pane.update', { thread: framing, pane: paged[0], params: { url: example.url } })
  await shows([example.url, example.url], 'the pane pointed on')
  await press(example.url, 'Back')
  await shows([one, example.url], 'Back to the address before')
  await press(one, 'Forward')
  await shows([example.url, example.url], 'Forward again')
  if (await b.run('history.length') !== lengthBefore || await b.run('location.href') !== `http://127.0.0.1:${port}/`) t.fail("a pane's Back moved the window's history")
  for (const { server } of [docs, example]) { server.close(); server.closeAllConnections() }

  // A page on the home screen keeps its own cookies: a browser of its own. The link again is spent; it asks for a code.
  const phone = new BrowserWindow({ show: false, width: 1280, height: 760, webPreferences: { sandbox: true, contextIsolation: true, partition: 'smoke-phone' } })
  const p = t.on(() => phone.webContents, 'phone')
  await phone.loadURL(url)
  await p.until(`document.activeElement?.classList.contains('pair-gate__input') && document.querySelector('.pair-gate__error')?.textContent.includes('used already') && location.hash === ''`, 'a spent link refused, the code form focused')
  const submitCode = (value) => p.run(`(() => { document.querySelector('.pair-gate__input').value = ${JSON.stringify(value)}; document.querySelector('.pair-gate').requestSubmit() })()`)
  await submitCode('AAAA-AAAA')
  await p.until(`document.querySelector('.pair-gate__error')?.textContent.includes('isn’t right')`, 'a wrong code refused')
  const { code } = await desktop.call('web.pair')
  await submitCode(code.toLowerCase())
  await p.until(`!document.querySelector('.pair-gate')`, 'the code form gone')
  await p.until(`[...document.querySelectorAll('.superego-list-item')].some((li) => li.textContent.includes('hello from smoke'))`, 'threads after typing the code')
  // Revoked: its connection closes at once, and it asks to be paired again; the other browser stays.
  const devices = await desktop.call('web.devices')
  if (devices.length !== 2) t.fail(`devices: ${JSON.stringify(devices)}`)
  const newest = devices.reduce((a, b) => a.created > b.created ? a : b)
  await desktop.call('web.revoke', { id: newest.id })
  await p.until(`Boolean(document.querySelector('.pair-gate'))`, 'a revoked device asked to pair again')
  await b.until(`!document.querySelector('.pair-gate') && [...document.querySelectorAll('.superego-list-item')].length > 0`, 'the other device still in')
  phone.destroy()
  // Over plain http from another computer, the page is no secure context (no randomUUID, no locks): it loads, and sends.
  await desktop.call('settings.set', { key: 'web.host', value: `http://plain.test:${port}` })
  const plain = new BrowserWindow({ show: false, width: 1280, height: 760, webPreferences: { sandbox: true, contextIsolation: true, partition: 'smoke-plain' } })
  const h = t.on(() => plain.webContents, 'plain http')
  const { link } = await desktop.call('web.pair')
  await plain.loadURL(link)
  await h.until(`location.origin === 'http://plain.test:${port}' && !isSecureContext && Boolean(${helloRow})`, 'the window over plain http')
  await h.run(`${helloRow}.click()`)
  await h.until(`Boolean(document.querySelector('.dock .composer textarea'))`, 'its composer')
  await h.type('.dock .composer textarea', 'hello over plain http', { enter: true })
  await h.until(`document.querySelector('.transcript')?.textContent.includes('echo: hello over plain http')`, 'an answer over plain http')
  plain.destroy()
  await desktop.call('settings.set', { key: 'web.host', value: '' })
  browser.destroy()
  await t.call('settings.set', { key: 'web.access', value: 'off' })
}
