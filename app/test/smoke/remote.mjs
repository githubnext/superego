// The second machine's profile UI: the thread works without it, and the window asks; it runs once allowed here, stops
// when its sources change, and is taken out when revoked, with a reload offered. A browser on Web access, a phone's width:
// it waits there too, said in a pane it would fill and on the machine's row, allowed there for that browser alone. A
// Browser pane at its localhost, forwarded here, its width kept there. Then Superego on each machine.
import { BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { asProject, copyRef, home, notice, openNotice, openRow, pageAt } from './common.mjs'

export default async function remote(t, s) {
  // Its threads start in its home folder too: a project there, so the sidebar lists them.
  await asProject(t, home, s.second)
  const onSecond = (await t.call('thread.start', { title: '' }, s.second)).id
  await t.call('thread.send', { thread: onSecond, text: 'over on second' }, s.second)
  await t.until(`[...document.querySelectorAll('.superego-list-item')].some((li) => li.textContent.includes('over on second'))`, 'the remote thread in the sidebar', 30_000)
  await openRow(t, 'over on second')
  await t.until(`document.querySelector('.transcript')?.textContent.includes('echo: over on second')`, 'the remote thread works')
  // Its ref names its machine: what an @ mention of it from a thread here writes.
  await t.check(async () => await copyRef(t) === `@thread:Second/${onSecond}`, `Copy ref copies @thread:Second/${onSecond}`)
  // A dev server on the second machine's localhost (this computer's too, here): its port is taken here, so the page is
  // forwarded at another, and loads in the Browser pane's own view through the machine's link.
  const devServer = await new Promise((resolve) => { const server = createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end(_q.url === '/opened' ? '<title>opened on second</title>' : '<title>on second</title><a id="out" href="/opened" target="_blank">out</a>') }).listen(0, '127.0.0.1', () => resolve(server)) })
  const devUrl = `http://127.0.0.1:${devServer.address().port}/`
  await t.call('pane.open', { thread: onSecond, kind: 'browser', params: { url: devUrl } }, s.second)
  await t.until(`document.querySelector('.panes__column:has(.web-view) .browser-address')?.textContent.includes('here at 127.0.0.1:')`, 'the page forwarded at another port')
  const forwarded = await t.run(`document.querySelector('.panes__column:has(.web-view) a[aria-label="Open in browser"]').href`)
  await t.until(() => pageAt(forwarded)?.isLoading() === false && pageAt(forwarded).getTitle() === 'on second', "the second machine's page, through the forward")
  const previewPane = (await t.call('thread.list', {}, s.second)).find((x) => x.id === onSecond).panes.find((p) => p.kind === 'browser').id
  // A link to a new window there: a pane of the same thread's, at its address on the second machine, forwarded too.
  await pageAt(forwarded).executeJavaScript(`document.getElementById('out').click()`, true)
  const openedPane = async () => (await t.call('thread.list', {}, s.second)).find((x) => x.id === onSecond).panes.find((p) => p.kind === 'browser' && p.id !== previewPane)
  await t.until(async () => (await openedPane())?.params.url === `${devUrl}opened`, "a pane at the second machine's address")
  await t.until(() => pageAt(`${forwarded}opened`)?.getTitle() === 'opened on second', 'its page, through the forward')
  await t.call('pane.close', { thread: onSecond, pane: (await openedPane()).id }, s.second)
  await t.until(`document.querySelectorAll('.web-view').length === 1`, 'the opened pane closed')
  await t.call('app.settings.set', { key: 'app.panes.layout', value: 'scroll' }, 'app')
  await t.until(`!!document.querySelector('.panes--keep')`, 'scroll layout for pane resizing')
  // Its width, dragged at its end, is kept with the thread on the second machine.
  await t.run(`(() => {
    const gap = document.querySelector('.panes__gap:not(.panes__gap--thread)')
    const x = gap.getBoundingClientRect().left + 4
    gap.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x, clientY: 300 }))
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: x - 80, clientY: 300 }))
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: x - 80, clientY: 300 }))
  })()`)
  await t.until(async () => (await t.call('thread.list', {}, s.second)).find((x) => x.id === onSecond).panes.find((p) => p.id === previewPane).width > 0, "the pane's width kept on the second machine")
  await t.call('pane.close', { thread: onSecond, pane: previewPane }, s.second)
  devServer.close()
  await t.until(`document.querySelector('.profile-ui-notice')?.textContent.includes('Second’s profile default has UI code')`, 'asked to allow the remote profile UI')
  await t.check(`!document.querySelector('.remote-badge')`, 'remote profile UI ran before it was allowed')
  await t.run(`[...document.querySelectorAll('.profile-ui-notice button')].find((b) => /files?,/.test(b.textContent)).click()`)
  await t.until(`document.querySelector('.profile-ui-notice__files')?.textContent.includes('ui/label.ts')`, 'its files listed')
  await t.click('.profile-ui-notice__file', 'ui/label.ts')
  await t.until(`document.querySelector('.profile-source')?.textContent.includes("remote ui")`, 'its source shown, read-only, in a pane')
  await t.click('.profile-ui-notice button', 'Allow')
  await t.until(`document.querySelector('.remote-badge')?.textContent === 'remote ui' && !document.querySelector('.profile-ui-notice')`, 'the remote profile UI runs once allowed')
  // The same profile on both machines, each styling one class its way: each one's rule reaches only its own threads.
  const scopedColours = `[...document.querySelectorAll('.app__sidebar .superego-list-item')].flatMap((li) => [...li.querySelectorAll('.smoke-scoped')].map((el) => (li.textContent.includes('over on second') ? 'second ' : 'local ') + getComputedStyle(el).color))`
  await t.until(`(() => { const seen = ${scopedColours}; return seen.includes('second rgb(255, 0, 0)') && seen.some((c) => c.startsWith('local ')) && seen.every((c) => c === 'second rgb(255, 0, 0)' || c === 'local rgb(0, 128, 0)') })()`, "each machine's profile styles only its own threads")
  // Changed there: it stops, and the window asks again.
  writeFileSync(`${home}/second/profiles/default/ui/label.ts`, "export const label: string = 'changed ui'\n")
  await t.call('thread.send', { thread: onSecond, text: 'after the change' }, s.second)
  await t.until(`!document.querySelector('.remote-badge') && Boolean(document.querySelector('.profile-ui-notice'))`, 'a changed profile UI stops until allowed again')
  await t.check(`!document.querySelector('style[data-extension="remote-badge"]')`, "a stopped profile UI's styles stayed")
  // Not now: remembered on this computer for these sources, and the header says so quietly; a click asks again.
  await t.click('.profile-ui-notice button', 'Not now')
  await t.until(`!document.querySelector('.profile-ui-notice') && document.querySelector('.profile-ui-marker')?.textContent === 'UI not allowed'`, 'put off: a marker in the header')
  if (!readFileSync(`${home}/ui-declined.json`, 'utf8').includes('"default"')) t.fail('"Not now" not kept in ui-declined.json')
  await t.click('.profile-ui-marker')
  await t.until(`Boolean(document.querySelector('.profile-ui-notice')) && !document.querySelector('.profile-ui-marker')`, 'the marker asks again')
  await t.click('.profile-ui-notice button', 'Allow')
  await t.until(`document.querySelector('.remote-badge')?.textContent === 'changed ui'`, 'the changed UI runs once allowed')
  // Settings lists it under its machine; Revoke takes it out.
  await t.click('.app__settings')
  await t.click('.settings__nav button', 'Manage machines…')
  await t.until(`document.querySelector('.machine-row__ui-summary')?.textContent === 'UI from 1 profile runs here'`, 'allowed profile UI summed up in Settings')
  await t.click('.machine-row__ui-summary')
  await t.until(`document.querySelector('.machine-row__ui')?.textContent.includes('default')`, 'allowed profile UI listed in Settings')
  await t.click('.machine-row__ui button', 'Revoke')
  await t.until(`!document.querySelector('.remote-badge') && !document.querySelector('style[data-extension="remote-badge"]')`, 'revoked: the remote profile UI stops')
  // Fetched by this window and no longer allowed: waiting again, to allow from its row.
  await t.until(`(() => { const rows = [...document.querySelectorAll('.machine-row__ui')]; return rows.length === 1 && rows[0].textContent.includes('default · waiting') && [...rows[0].querySelectorAll('button')].map((b) => b.textContent).join() === 'Allow' })()`, 'revoked: listed as waiting, with Allow')
  // Its code ran here: a reload is offered, to stop anything it left going.
  await t.until(`document.querySelector('.machine-row__revoked')?.textContent.includes('Reload the window')`, 'revoked: a reload offered in Settings')
  t.key('Escape', [])
  await t.until(`!document.querySelector('.settings')`, 'settings closed')
  await t.until(`Boolean(document.querySelector('.profile-ui-notice')) && !document.querySelector('.profile-ui-marker')`, 'revoked: asked again')
  await openNotice(t, 'revoked-ui', 'revoked UI')
  await t.until(`[...document.querySelectorAll('${notice('revoked-ui')} button')].some((b) => b.textContent === 'Reload')`, 'revoked: a reload offered in the window')
  await t.click(`${notice('revoked-ui')} button`, 'Later')
  await t.until(`!document.querySelector('.revoked-ui-notice')`, 'revoked: the reload put off')

  // A browser on Web access, a phone's width: the same UI waits there, said where it's missed, allowed there for that
  // browser alone (kept by this machine's daemon for its device; the desktop's list is its own).
  const port = 20000 + Math.floor(Math.random() * 20000)
  await t.call('settings.set', { key: 'web.port', value: port })
  await t.call('settings.set', { key: 'web.access', value: 'local' })
  const before = (await t.call('web.devices', {})).map((d) => d.id)
  const { link } = await t.until(`window.superego.call('local', 'web.pair', {}).catch(() => undefined)`, 'a pairing link')
  // The run's own window, while the phone's is open too.
  const main = t.win()
  const desktop = t.on(() => main.webContents, 'desktop')
  // A session of its own: a device of its own, not one paired before on these cookies (they go to every port).
  const phone = new BrowserWindow({ show: false, width: 390, height: 844, webPreferences: { partition: 'smoke-remote-phone', sandbox: true, contextIsolation: true, backgroundThrottling: false } })
  const p = t.on(() => phone.webContents, 'phone')
  await phone.loadURL(link)
  await p.until(`window.superego?.web === true && Boolean(document.querySelector('.app__mobilebar'))`, 'the phone’s page')
  const pane = (await desktop.call('pane.open', { thread: onSecond, kind: 'smoke-board' }, s.second)).id
  await p.click('.app__mobilebar button')
  await p.until(`[...document.querySelectorAll('.app__drawer .superego-list-item')].some((li) => li.textContent.includes('over on second'))`, 'the remote thread in the phone’s drawer')
  await p.run(`[...document.querySelectorAll('.app__drawer .superego-list-item')].find((li) => li.textContent.includes('over on second')).click()`)
  // The bar's title says which machine it's on, by its mark: whole beside a long title, between the bar's buttons, on a
  // narrow phone too.
  await t.call('thread.rename', { thread: onSecond, title: 'over on second, with a title far too long for the bar of a phone' }, s.second)
  for (const width of [320, 390]) {
    phone.setContentSize(width, 844)
    await p.until(`(() => {
      const title = document.querySelector('button.app__mobiletitle')
      const [text, mark, caret] = ['.app__mobiletitle-text', '.psb-chip', ':scope > svg'].map((each) => title?.querySelector(each)?.getBoundingClientRect())
      const [first, last] = [...document.querySelectorAll('.app__mobilebar > .app__barbutton')].map((each) => each.getBoundingClientRect())
      return innerWidth === ${width} && title.querySelector('.app__mobiletitle-text').textContent.includes('far too long') && title.querySelector('.psb-chip').textContent === 'Se'
        && first.width === 44 && last.width === 44 && last.right <= innerWidth && first.right <= text.left && text.width >= 100
        && text.right <= mark.left && mark.width >= 24 && mark.right <= caret.left && caret.width === 11 && caret.right <= last.left
    })()`, `the machine's mark in the title, ${width} wide`)
    await p.shot(`remote-title-${width}`)
  }
  for (const width of [390, 1024]) {
    phone.setContentSize(width, 844)
    if (width === 390) await p.click('.app__mobilebar button')
    else {
      await p.until(`Boolean(document.querySelector('[aria-label="Expand sidebar"]'))`, 'collapsed sidebar on a tablet')
      await p.click('.app__sidebar-button')
    }
    await p.until(`Boolean(document.querySelector('[aria-label="Projects options"]'))`, 'Projects options')
    await p.click('[aria-label="Projects options"]')
    await p.until(`Boolean(document.querySelector('[role="menuitemcheckbox"]'))`, 'the Projects menu')
    await p.shot(`projects-${width}`)
    await p.run(`window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' }))`)
    await p.click('[role="menuitem"] .superego-menu__text', 'Commands')
    await p.until(`document.querySelector('.palette__input[placeholder="Commands"]') && !document.querySelector('.app__drawer, [role="menu"]') && document.querySelector('.palette__list').textContent.includes('Rename thread')`, 'Commands for the selected thread')
    await p.shot(`commands-${width}`)
    await p.until(`!document.activeElement.matches('.palette__input')`, 'no automatic keyboard after a tap')
    await p.click('.palette__title', 'All threads')
    await p.until(`Boolean(document.querySelector('.all-threads'))`, 'a command runs')
    p.key('Escape', [])
    await p.until(`!document.querySelector('.palette')`, 'All threads closed')
    p.key('k')
    await p.until(`document.activeElement.matches('.palette__input[placeholder="Commands"]')`, 'keyboard Commands focuses search')
    p.key('Escape', [])
    await p.until(`!document.querySelector('.palette')`, 'Commands closed')
  }
  phone.setContentSize(390, 844)
  await p.until(`Boolean(document.querySelector('.app__mobilebar'))`, 'back on the phone')
  await p.until(`document.querySelector('.profile-ui-notice')?.textContent.includes('Second’s profile default has UI code')`, 'asked over the composer in the browser')
  await p.until(`(() => { const tab = document.querySelector('.strip__tab[data-pane="${pane}"]'); tab?.click(); return tab?.classList.contains('is-focused') })()`, 'the pane’s tab')
  await p.until(`document.querySelector('.missing-pane')?.textContent.includes('No pane of kind “smoke-board” here yet') && [...document.querySelectorAll('.missing-pane__ui')].some((r) => r.textContent.includes('Second’s profile default') && r.querySelector('button')?.textContent === 'Allow')`, 'the pane says what it waits on, with Allow, in the browser')
  await p.shot('web-ui-pane')
  await p.click('.app__mobilebar button')
  await p.until(`Boolean(document.querySelector('.app__drawer .app__settings'))`, 'Settings at the foot of the drawer')
  await p.click('.app__drawer .app__settings')
  await p.until(`[...document.querySelectorAll('.settings__row')].some((r) => r.textContent === 'Manage machines…')`, 'Settings on the phone')
  await p.click('.settings__row', 'Manage machines…')
  const row = `document.querySelector('.machine-row[data-machine="${s.second}"]')`
  await p.until(`${row}?.querySelector('.machine-row__ui-summary')?.textContent === 'UI from 1 profile waiting'`, 'waiting on the machine’s row in the browser')
  await p.run(`${row}.querySelector('.machine-row__ui-summary').click()`)
  await p.until(`[...${row}.querySelectorAll('.machine-row__ui button')].some((b) => b.textContent === 'Allow')`, 'Allow on the row')
  await p.run(`[...${row}.querySelectorAll('.machine-row__ui button')].find((b) => b.textContent === 'Allow').click()`)
  await p.until(`${row}.querySelector('.machine-row__ui-summary')?.textContent === 'UI from 1 profile runs here' && !${row}.querySelector('.setting__error')`, 'allowed from the browser')
  await p.shot('web-ui-machines')
  if (!readFileSync(`${home}/web-ui.json`, 'utf8').includes('"default"')) t.fail('allowed in the browser, not kept in web-ui.json')
  if (readFileSync(`${home}/ui-allowed.json`, 'utf8').includes('"default"')) t.fail("allowed in the browser, allowed in the desktop's windows too")
  await desktop.check(`!document.querySelector('.remote-badge')`, "the browser's allowing ran the UI in the desktop's window")
  // Unpaired: what it allowed goes with it.
  phone.destroy()
  for (const device of await t.call('web.devices', {})) if (!before.includes(device.id)) await t.call('web.revoke', { id: device.id })
  await t.until(() => !readFileSync(`${home}/web-ui.json`, 'utf8').includes('"default"'), "an unpaired browser's allowed UI forgotten")
  await t.call('settings.set', { key: 'web.access', value: 'off' })
  await t.call('pane.close', { thread: onSecond, pane }, s.second)

  // Superego on each machine: its title bar says whose, and switches to another's; the Superego row opens the one last chosen.
  const pickAgent = (machine) => t.run(`(() => {
    const select = document.querySelector('.superego-agent__machine')
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, ${JSON.stringify(machine)})
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await t.click('.psb-superego')
  await t.until(`document.querySelector('.thread__title')?.textContent === 'Superego' && document.querySelector('.superego-agent__machine')?.value === 'local' && document.querySelectorAll('.superego-agent__machine option').length === 2`, 'Superego, with a machine switch')
  await pickAgent(s.second)
  await t.until(`document.querySelector('.superego-agent__machine')?.value === '${s.second}' && document.querySelector('.thread__title')?.textContent === 'Superego' && document.querySelector('.psb-superego').classList.contains('is-selected')`, "the second machine's Superego")
  if ((await t.call('thread.list', {}, s.second)).some((x) => x.facts?.['superego-agent'])) t.fail('Superego listed on the second machine')
  await openRow(t, 'over on second')
  await t.until(`!document.querySelector('.superego-agent__machine') && !document.querySelector('.psb-superego').classList.contains('is-selected')`, 'away from Superego')
  await t.click('.psb-superego')
  await t.until(`document.querySelector('.superego-agent__machine')?.value === '${s.second}'`, 'the Superego row opens the Superego last chosen')
  await pickAgent('local')
  await t.until(`document.querySelector('.superego-agent__machine')?.value === 'local'`, "back to this computer's Superego")
  // Left on a listed thread: the window reopens as it was left, and reopening starts from the sidebar.
  await openRow(t, 'over on second')
  await t.until(`!document.querySelector('.superego-agent__machine')`, 'back on a listed thread')
}
