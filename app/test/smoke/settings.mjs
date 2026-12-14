// Settings as only the desktop app has them: the installed fonts, machines over ssh and through a command, the menu bar
// and the Dock, and a restart onto new daemon code. (Hotkeys, the accent, a provider's key: window-settings.test.ts.)
import { home, rebuilt, restartOntoNewCode, STRAY } from './common.mjs'
import { writeFileSync } from 'node:fs'

export default async function settings(t, s) {
  await t.click('.app__settings')
  // Two groups down the side: This app's pages, then the Machine group's.
  await t.until(`[...document.querySelectorAll('.settings__nav [role="tab"]')].map((b) => b.textContent.trim()).join('|') === 'Appearance|Workspace|Notifications|Shortcuts|App & CLI|Models & Providers|Agents & Profiles|Extensions & MCP|Remote & Access|Manage machines…'`, "Settings' pages")
  await t.click('.settings__nav button', 'Notifications')
  await t.until(`Boolean(document.querySelector('[data-key="notifications.enabled"]')) && document.querySelector('.settings__content').textContent.includes(${JSON.stringify(process.platform === 'darwin' ? 'Menu bar' : 'Tray')})`, 'Notifications')
  await t.click('.settings__nav button', 'Appearance')
  await t.until(`Boolean(document.querySelector('[data-key="app.font.interface"]'))`, 'Appearance')
  // Fonts: the picker lists installed families (the harness's, here; it needs a user gesture), and a choice sets the
  // CSS variable.
  await t.run(`document.querySelector('[data-key="app.font.interface"] .superego-font-picker__button').click()`, true)
  await t.until(`document.querySelectorAll('.superego-font-picker__item').length > 5`, 'installed fonts listed')
  // Typing highlights the first match; Enter picks it.
  await t.type('.superego-font-picker__popover input.superego-field', 'Arial')
  await t.until(`document.querySelector('.superego-font-picker__item[data-highlighted]')?.textContent === 'Arial'`, 'first match highlighted')
  t.key('Enter', [])
  await t.until(`/Arial/.test(document.documentElement.style.getPropertyValue('--superego-font'))`, 'interface font applied')
  await t.call('app.settings.set', { key: 'app.font.mono', value: 'Menlo' }, 'app')
  await t.until(`document.documentElement.style.getPropertyValue('--superego-mono').includes('Menlo')`, 'mono font applied')

  // Machines: add one over ssh that can't connect; it shows its error, then goes away again.
  await t.click('.settings__nav button', 'Manage machines…')
  await t.call('machine.add', { label: 'Nowhere', target: 'superego-smoke.invalid' }, 'app')
  await t.until(`[...document.querySelectorAll('.machine-row')].some((row) => row.querySelector('input')?.value === 'Nowhere' && /disconnected/.test(row.textContent))`, 'ssh machine listed with its error')
  // Removed from its ··· menu.
  await t.run(`[...document.querySelectorAll('.machine-row')].find((row) => row.querySelector('input')?.value === 'Nowhere').querySelector('.machine-row__menu').setAttribute('data-nowhere', '')`)
  await t.mouse('[data-nowhere]')
  await t.until(`[...document.querySelectorAll('.superego-menu__item')].some((item) => item.textContent === 'Remove')`, 'the machine\'s menu')
  await t.click('.superego-menu__item', 'Remove')
  await t.until(`![...document.querySelectorAll('.machine-row')].some((row) => row.querySelector('input')?.value === 'Nowhere')`, 'machine removed')
  // A second machine: another daemon, reached through a command that pipes stdio to it (as docker exec would). Its start
  // is a daemon's (from source here), given as long as one may take.
  const via = `SUPEREGO_HOME='${home}/second' SUPEREGO_MODEL=faux node '${new URL('../../bin/superego.ts', import.meta.url).pathname}' connect --start`
  await t.call('machine.add', { label: 'Second', via }, 'app')
  await t.until(`[...document.querySelectorAll('.machine-row')].some((row) => row.querySelector('input')?.value === 'Second' && row.dataset.state === 'connected')`, 'second machine connected', 120_000)
  // All machines: a disagreement shows as Mixed, and one change reaches both.
  await t.call('settings.set', { key: 'agent.model', value: 'faux/faux-1' })
  // All machines, picked in the Machine group: on its Models & Providers.
  await t.click('.settings__nav button', 'Models & Providers')
  await t.run(`(() => {
    const select = document.querySelector('.settings__machine select')
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, [...select.options].find((o) => o.textContent === 'All machines').value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await t.until(`document.querySelector('[data-key="agent.model"]')?.textContent.includes('Mixed')`, 'mixed model across machines')
  await t.run(`(() => {
    const select = document.querySelector('[data-key="agent.model"] select')
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'faux/faux-1')
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  // The optimistic choice hides Mixed before the second daemon has saved it. Wait for the merged watches.
  await t.until(`(() => {
    const row = document.querySelector('[data-key="agent.model"]:not([data-pending])')
    return row?.querySelector('select')?.value === 'faux/faux-1' && !row.textContent.includes('Mixed')
  })()`, 'model set on all machines')
  s.second = await t.run(`window.superego.machines().then((list) => list.find((m) => m.label === 'Second').id)`)
  const secondModel = await t.run(`window.superego.call('${s.second}', 'settings.watch', {}).then(async ({ sub, value }) => {
    await window.superego.call('${s.second}', 'unwatch', { sub })
    return value.values['agent.model']
  })`)
  if (secondModel !== 'faux/faux-1') t.fail(`second machine model is ${secondModel}`)
  await t.until(`window.superego.machines().then((list) => list.filter((m) => m.state === 'connected').length === 2)`, 'both machines connected')
  await t.run(`(() => {
    const select = document.querySelector('.settings__machine select')
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, [...select.options].find((o) => o.textContent === 'This computer').value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await t.until(`document.querySelector('.settings')?.textContent.includes('Providers') && [...document.querySelectorAll('[data-key="agent.model"] option')].some((o) => o.value === 'faux/faux-1')`, "this computer's settings, with its model choices")

  // The menu bar (a tray off macOS): on by default but on Linux, where a desktop may have no tray; "Hide Dock icon"
  // needs it; turning it off takes the item away.
  const desktop = () => t.call('app.desktop', {}, 'app')
  const onByDefault = process.platform !== 'linux'
  if ((await desktop()).menuBar !== onByDefault) t.fail(`menu bar item ${onByDefault ? 'not up' : 'up'} by default`)
  if (!onByDefault) {
    await t.call('app.settings.set', { key: 'app.menuBar', value: true }, 'app')
    await t.until(`window.superego.call('app', 'app.desktop', {}).then((d) => d.menuBar)`, 'the tray item up')
  }
  await t.call('app.settings.set', { key: 'app.hideDock', value: true }, 'app')
  if (process.platform === 'darwin' && !(await desktop()).dockHidden) t.fail('dock not hidden')
  await t.call('app.settings.set', { key: 'app.menuBar', value: false }, 'app')
  await t.until(`window.superego.call('app', 'app.desktop', {}).then((d) => !d.menuBar && !d.dockHidden)`, 'menu bar off, dock back')
  const refused = await t.run(`window.superego.call('app', 'app.settings.set', { key: 'app.hideDock', value: true }).then(() => 'set', (e) => e.message)`)
  if (process.platform === 'darwin' && !/menu bar/.test(refused)) t.fail(`hide dock without menu bar: ${refused}`)
  await t.call('app.settings.set', { key: 'app.menuBar', value: true }, 'app')

  // The search: ⌘F, what's found under its page, Escape empties it.
  t.key('f')
  await t.until(`document.activeElement?.classList.contains('settings__search-field')`, 'the search focused')
  await t.type('.settings__search-field', process.platform === 'darwin' ? 'menu bar' : 'tray')
  await t.until(`[...document.querySelectorAll('.settings__found-where')].some((w) => w.textContent === 'Notifications') && Boolean(document.querySelector('.settings__found [data-key="app.menuBar"]'))`, 'the menu bar found')
  t.key('Escape', [])
  await t.until(`document.querySelector('.settings__search-field')?.value === '' && !document.querySelector('.settings__found') && Boolean(document.querySelector('.settings'))`, 'the search emptied')

  // Restart: new daemon code on disk (faked with an extra file in the build) shows "Restart required"; restarting
  // brings up a daemon of that build, with the threads still there.
  await restartOntoNewCode(t, rebuilt(() => writeFileSync(STRAY, '// smoke\n')))
  // The dialog: Escape in the font picker closes only the picker; the next Escape closes Settings.
  await t.click('.settings__nav button', 'Appearance')
  await t.until(`Boolean(document.querySelector('[data-key="app.font.mono"]'))`, 'Appearance')
  await t.run(`document.querySelector('[data-key="app.font.mono"] .superego-font-picker__button').click()`, true)
  await t.until(`document.activeElement?.placeholder === 'Search fonts'`, 'picker focused')
  t.key('Escape', [])
  await t.until(`!document.querySelector('.superego-font-picker__popover') && Boolean(document.querySelector('.settings'))`, 'picker closed, dialog open')
  t.key('Escape', [])
  await t.until(`!document.querySelector('.settings')`, 'dialog closed by Escape')
}
