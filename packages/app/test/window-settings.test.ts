// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"fetch":{"disableSameOriginPolicy":true}}}
// Settings in the window drawn whole (superego/testing's mountUi) over a real daemon: its two groups down the side,
// This app's pages (Appearance, Workspace, Notifications, Shortcuts, App & CLI; an extension's on App & CLI unless it
// names another) and the Machine group's (a machine picked, or All machines, on four pages, then Manage machines…);
// links landing on their page; the search; a shortcut recorded for an action (the old one stops, the new one runs it,
// a clash shows, Reset all), the fonts applied, and a provider signed in with an API key (a wrong one refused, as it's
// tried first) and out again.
import { createServer } from 'node:http'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineWindowAction } from '../src/renderer/actions.tsx'
import { defineUiExtension } from '../src/renderer/sdk-ui.ts'
import { fakeMachine, mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const css = (variable: string) => document.documentElement.style.getPropertyValue(variable)

const tabs = () => $$('.settings__nav [role="tab"]')
const tab = (title: string) => tabs().find((t) => t.textContent?.trim() === title)
const active = () => $('.settings__nav [role="tab"][data-active]')?.textContent?.trim()
const headings = () => $$('.settings__content h2').map((h) => h.textContent)
const pageTitle = () => $('.settings__page-head h1')?.textContent
/** Open a page of Settings, once its sections have loaded. */
const go = async (title: string) => {
  tab(title)!.click()
  await ui.until(() => active() === title && pageTitle() === title && !$('.settings__content')?.textContent?.includes('Loading…'), title)
}
/** Pick a machine (by its id, or `$all`) in the Machine group. */
const pick = (machine: string) => {
  const select = $('.settings__machine select') as HTMLSelectElement
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, machine)
  select.dispatchEvent(new Event('change', { bubbles: true }))
}
const search = async (text: string) => {
  const field = $('.settings__search-field') as HTMLInputElement
  field.focus()
  await ui.type('.settings__search-field', text)
}

// An app extension with settings of its own: one section left to App & CLI, one on Appearance.
const extension = defineUiExtension({
  name: 'moonlit', title: 'Moonlit',
  setup(superego) {
    superego.appSettings({ id: 'moonlit', title: 'Moonlit', settings: [{ key: 'moonlit.howl', title: 'Howl', default: false, type: 'boolean' }] })
    superego.appSettings({ id: 'moonlit-glow', title: 'Glow', tab: 'appearance', settings: [{ key: 'moonlit.glow', title: 'Glow at night', default: true, type: 'boolean' }] })
  },
})

let daemon: TestDaemon
let ui: TestWindow
beforeEach(async () => {
  daemon = await testDaemon({ model: 'echo' })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [extension] })
  $('.app__settings')!.click()
  await ui.until(() => active() === 'Appearance' && Boolean($('[data-key="app.theme"]')), 'Settings, on Appearance')
})
afterEach(async () => { await ui.unmount(); await daemon.close() })

it('offers increasing thread detail on Appearance, starting at Standard', async () => {
  const group = '[role="radiogroup"][aria-label="Thread detail"]'
  const options = $$(`${group} [role="radio"]`)
  expect(options.map((o) => o.querySelector('.choice__label')?.textContent)).toEqual(['Quiet', 'Standard', 'Detailed'])
  expect($$(`${group} svg.choice-preview`)).toHaveLength(3)
  const checked = () => $(`${group} [aria-checked="true"]`)
  expect(checked()).toBe(options[1])
  options[0]!.click()
  await ui.until(() => checked() === options[0] && !$('[data-key="app.thread.detail"][data-pending]'), 'Quiet saved')
  await go('Workspace')
  await go('Appearance')
  expect(checked()?.querySelector('.choice__label')?.textContent).toBe('Quiet')
})

it('groups its pages: This app’s, then the Machine group’s, the app’s sections each on theirs, an extension’s on App & CLI unless it says', async () => {
  expect($$('.settings__nav .settings__group-title').map((t) => t.textContent)).toEqual(['This app', 'Machine'])
  expect(tabs().map((t) => t.textContent?.trim())).toEqual([
    'Appearance', 'Workspace', 'Notifications', 'Shortcuts', 'App & CLI',
    'Models & Providers', 'Agents & Profiles', 'Extensions & MCP', 'Remote & Access', 'Manage machines…',
  ])
  // Appearance: the theme and fonts, under no heading saying it again, and the section that asked to be there.
  await ui.until(() => Boolean($('[data-key="app.font.interface"]') && $('[data-key="moonlit.glow"]')), 'Appearance’s settings')
  expect($('.settings__page-sub')?.textContent).toBe('This app')
  expect(headings()).toEqual(['Glow'])
  expect($('[data-key="app.panes.layout"]')).toBeNull()
  expect($('[data-key="moonlit.howl"]')).toBeNull()

  await go('Workspace')
  await ui.until(() => Boolean($('[data-key="app.panes.layout"]') && $('[data-key="app.layout"]') && $('[data-key="app.code.wrap"]')), 'Workspace’s settings')
  expect(headings()).toEqual(expect.arrayContaining(['Navigation', 'Changes']))
  expect($('[data-key="app.font.interface"]')).toBeNull()

  await go('Notifications')
  expect($('[data-key="notifications.enabled"]')).not.toBeNull()
  expect(headings()).not.toContain('Notifications')

  // Shortcuts: the shortcuts alone.
  await go('Shortcuts')
  await ui.until(() => Boolean($('.keymap [data-action="app.sidebar"]')), 'the shortcuts')
  expect(headings()).toEqual([])

  // App & CLI: whatever names no page, the extension's own among it.
  await go('App & CLI')
  await ui.until(() => headings().includes('Moonlit'), 'the extension’s settings on App & CLI')
  expect(headings()).not.toContain('Glow')
  expect($('.keymap')).toBeNull()
})

it('opens on the page a link names, from whichever it was left on', async () => {
  await go('Shortcuts')
  // A link to a machine's Providers (a composer's Sign in again, say): Settings, at that machine's Models & Providers.
  let at = 'local'
  ui.registry.router.register(defineWindowAction({ id: 'test.open', title: 'Open', run: (_p, c) => c.openSettings(at) }))
  await ui.dispatch('test.open')
  await ui.until(() => active() === 'Models & Providers' && Boolean($('.provider')), 'the machine’s Providers')
  expect(($('.settings__machine select') as HTMLSelectElement).value).toBe('local')
  expect($('.settings__page-sub')?.textContent).toContain('On local')
  at = 'local#remote'
  await ui.dispatch('test.open')
  await ui.until(() => active() === 'Remote & Access' && Boolean($('[data-section="web"]')), 'its Web access')
  expect($('[data-section="providers"]')).toBeNull()
  at = '$machines'
  await ui.dispatch('test.open')
  await ui.until(() => active() === 'Manage machines…' && Boolean($('.machine-row')), 'Machines')
  // Back to an app page, the Machine group keeps the page it was on.
  await go('Appearance')
  expect(tab('Remote & Access')).toBeDefined()
  await go('Remote & Access')
})

it('finds settings across the app and the machine, each under its page, Escape emptying the search', async () => {
  await ui.key('mod+f')
  await ui.until(() => document.activeElement === $('.settings__search-field'), '⌘F at the search')
  await search('wrap')
  await ui.until(() => Boolean($('.settings__found [data-key="app.diffs.wrap"]')), 'the wrapping found')
  expect($$('.settings__found-where').map((w) => w.textContent)).toEqual(['Workspace'])
  // Only what's found: not the rest of Workspace.
  expect($('[data-key="app.panes.layout"]')).toBeNull()
  // A change there is a change.
  $('[data-key="app.diffs.wrap"] [role="switch"]')!.click()
  await ui.until(() => $('[data-key="app.diffs.wrap"] [role="switch"]')?.getAttribute('aria-checked') === 'true', 'wrapping on')

  await search('provider')
  await ui.until(() => $$('.settings__found-where').some((w) => w.textContent?.startsWith('Models & Providers')) && Boolean($('.settings__found .provider')), 'the machine’s Providers found')
  await search('zzzz-nothing')
  await ui.until(() => !$('.settings__found') && Boolean($('.settings__empty')?.textContent?.includes('zzzz-nothing')), 'nothing found')
  // Escape empties it, and the page is back; again, Settings goes.
  $('.settings__search-field')!.focus()
  await ui.key('escape')
  await ui.until(() => ($('.settings__search-field') as HTMLInputElement).value === '' && pageTitle() === 'Appearance', 'the search emptied')
  expect($('.settings')).not.toBeNull()

  // A page's name in the finds goes there.
  await search('mono')
  await ui.until(() => Boolean($('.settings__found-where')), 'the mono font found')
  $('.settings__found-where')!.click()
  await ui.until(() => pageTitle() === 'Appearance' && ($('.settings__search-field') as HTMLInputElement).value === '', 'Appearance')
})

it('records a shortcut for an action: a bare key refused, the old one off, the new one on, a clash shown, all reset', async () => {
  await go('Shortcuts')
  const keys = (id: string) => $(`[data-action="${id}"] .keymap__keys`)
  // Whether the window keeps its sidebar collapsed: what app.sidebar changes, Settings being in front of it.
  const hidden = () => Object.entries(localStorage).some(([key, value]) => key.endsWith('.sidebar') && value === '"collapsed"')
  await ui.until(() => /^(⌘|Ctrl\+)\/$/.test(keys('app.sidebar')?.textContent ?? ''), 'the sidebar’s shortcut listed')
  keys('app.sidebar')!.focus()
  keys('app.sidebar')!.click()
  await ui.until(() => Boolean(keys('app.sidebar')?.classList.contains('is-recording')), 'recording')
  await ui.key('k')
  await ui.until(() => Boolean(keys('app.sidebar')?.textContent?.includes('typing stays typing')), 'a bare key refused')
  await ui.key('mod+shift+r')
  await ui.until(() => /⇧R|Shift\+R/.test(keys('app.sidebar')?.textContent ?? '') && Boolean($('[data-action="app.sidebar"] button.keymap__reset')), 'the new shortcut recorded')
  await ui.key('mod+/')
  expect(hidden()).toBe(false)
  await ui.key('mod+shift+r')
  await ui.until(hidden, 'the new shortcut runs the action')
  await ui.key('mod+shift+r')
  await ui.until(() => !hidden(), 'and back')
  await ui.dispatch('app.settings.set', { key: 'app.keys', value: { 'app.sidebar': 'mod+shift+r', 'app.palette': 'mod+shift+r' } })
  await ui.until(() => Boolean($('[data-action="app.sidebar"] .keymap__clash')?.textContent?.includes('Commands')), 'the clash shown')
  $$('.keymap__head button').find((b) => b.textContent === 'Reset all')!.click()
  await ui.until(() => !$('.keymap__clash') && Boolean(keys('app.sidebar')?.textContent?.includes('/')), 'reset to the actions’ own')
})

it('applies the fonts', async () => {
  await ui.dispatch('app.settings.set', { key: 'app.font.mono', value: 'Menlo' })
  await ui.until(() => css('--superego-mono').includes('Menlo'), 'the mono font applied')
})

it('signs a provider in with an API key, tried first, puts the flow away, and signs it out', async () => {
  // An OpenAI-compatible provider that takes one key: a chat with any other is refused as OpenAI does.
  const server = createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      if (request.headers.authorization !== 'Bearer good-key') {
        response.writeHead(401, { 'content-type': 'application/json' })
        return response.end(JSON.stringify({ error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } }))
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }] })}\n\n`)
      response.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    await daemon.call('providers.save', { name: 'Mock', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, models: ['m'] })
    await go('Models & Providers')
    const mock = () => $$('.provider').find((p) => p.textContent?.startsWith('Mock'))!
    // None before Mock is listed: the providers can show before the one just saved does.
    const button = (label: string) => [...mock()?.querySelectorAll('button') ?? []].find((b) => b.textContent === label)
    const signIn = async (key: string) => {
      button('API key…')!.click()
      await ui.until(() => Boolean(mock().querySelector('input[name="key"]')), "a provider's API key field")
      await ui.type('.provider input[name="key"]', key)
      ;(mock().querySelector('input[name="key"]') as HTMLInputElement).form!.requestSubmit()
    }
    await ui.until(() => Boolean(button('API key…')), 'Mock among the providers')
    await signIn('wrong-key')
    await ui.until(() => Boolean($('.auth-flow')?.textContent?.includes('Mock rejected the API key')), 'a wrong key refused')
    // Kept while it was tried: put away again, as the machine's settings say once they're read anew.
    await ui.until(() => !button('Sign out'), 'the wrong key not kept')
    $$('.auth-flow button').find((b) => b.textContent === 'Close')!.click()
    await signIn('good-key')
    await ui.until(() => $('.auth-flow__signed-in')?.textContent === 'Signed in to Mock' && Boolean(button('Sign out')), 'signed in with an API key')
    $$('.auth-flow button').find((b) => b.textContent === 'Done')!.click()
    await ui.until(() => !$('.auth-flow'), 'the sign-in put away')
    button('Sign out')!.click()
    await ui.until(() => !button('Sign out'), 'signed out again')
  } finally { server.close() }
})

it('goes through its pages as tabs: the arrow keys move down the list, past the machine picked, a click opens one', async () => {
  expect($('.settings__nav')!.getAttribute('role')).toBe('tablist')
  expect(tabs().map((t) => t.getAttribute('aria-selected'))[0]).toBe('true')
  tabs()[0]!.focus()
  tabs()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  await ui.until(() => document.activeElement === tabs()[1], 'Workspace focused')
  // On down the list, past the Machine group's title and its machine, to its first page.
  for (const at of [2, 3, 4, 5]) {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await ui.until(() => document.activeElement === tabs()[at], tabs()[at]!.textContent!)
  }
  tabs()[9]!.click()
  await ui.until(() => tabs()[9]!.hasAttribute('data-active') && $('.settings__content')?.getAttribute('role') === 'tabpanel', 'Machines open')
})

it('opens each page at its top, not scrolled as the last one was', async () => {
  const first = $('.settings__content')!
  first.scrollTop = 400
  await go('Workspace')
  expect($('.settings__content')).not.toBe(first)
  expect($('.settings__content')!.scrollTop).toBe(0)
})

it('opens a machine’s page on its settings at once, again too, and keeps them greyed, where they were, while it’s away', async () => {
  await go('Models & Providers')
  // Watched since Settings opened: there already, never Loading….
  await ui.until(() => Boolean($('.provider')), 'the machine’s settings')
  await go('Appearance')
  let loading = false
  const seen = new MutationObserver(() => { loading ||= Boolean($('.settings__content')?.textContent?.includes('Loading…')) })
  seen.observe(document.body, { subtree: true, childList: true, characterData: true })
  tab('Models & Providers')!.click()
  await ui.until(() => active() === 'Models & Providers' && Boolean($('.provider')), 'the machine’s page again')
  seen.disconnect()
  expect(loading).toBe(false)
  // Away: the same page, greyed and out of reach, under a word on why; back, as it was.
  const section = $('.settings-section')!
  await ui.setMachine(ui.machines[0]!.id, { state: 'connecting' })
  expect($('.settings__stale')?.textContent).toContain('connecting')
  expect($('.settings-section')).toBe(section)
  expect(section.classList.contains('is-stale')).toBe(true)
  expect(section.hasAttribute('inert')).toBe(true)
  await ui.setMachine(ui.machines[0]!.id, { state: 'connected' })
  expect($('.settings__stale')).toBeNull()
  expect($('.settings-section')).toBe(section)
  expect(section.hasAttribute('inert')).toBe(false)
})

it('switches the Machine group between machines and All machines, on the page it was on', async () => {
  await ui.unmount()
  ui = await mountUi({ window: true, machines: [daemon, fakeMachine({ id: 'box' })], extensions: [extension] })
  $('.app__settings')!.click()
  await ui.until(() => Boolean($('.settings__machine select')), 'Settings')
  expect([...($('.settings__machine select') as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['local', 'box', 'All machines'])
  await go('Remote & Access')
  pick('box')
  await ui.until(() => active() === 'Remote & Access' && Boolean($('.settings__page-sub')?.textContent?.includes('On box')), 'box’s Remote & Access')
  expect($('.settings__content')!.textContent).toContain('Nothing here on box.')
  pick('$all')
  await go('Models & Providers')
  await ui.until(() => Boolean($('[data-key="agent.model"]')), 'every machine’s model')
  expect($('.settings__content')!.textContent).toContain('Changes go to the 2 machines connected now: local, box.')
  expect($('[data-key="agent.model"]')!.textContent).toContain('Only on local.')
  // Only this page's: not the machine's name, on Remote & Access.
  expect($('[data-section="machine"]')).toBeNull()
  await ui.setMachine('box', { state: 'disconnected' })
  await ui.until(() => Boolean($('.settings__content')?.textContent?.includes('Changes go to 1 machine connected now: local.')), 'one machine')
})
