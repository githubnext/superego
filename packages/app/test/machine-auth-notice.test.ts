// @vitest-environment happy-dom
// Tailscale SSH check-mode auth challenges in the UI: a sidebar notice (MachineAuthNotice) and Settings → Manage
// machines… (MachineRow) both open the validated https:// auth URL on desktop and web, allow Retry (machine.reconnect),
// dismiss per URL, and disappear once the machine connects.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'
import { defineAction, obj, str } from '@superegotools/protocol'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]

const AUTH_URL = 'https://login.tailscale.com/a/l3bd7b192bae8f'
const AUTH_URL_2 = 'https://login.tailscale.com/a/secondcheck999'

let daemon: TestDaemon
let ui: TestWindow | undefined
let openSpy: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
  openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
  daemon = await testDaemon({ model: 'echo' })
})

afterEach(async () => {
  openSpy.mockRestore()
  await ui?.unmount()
  ui = undefined
  await daemon.close()
})

it('shows MachineAuthNotice at the sidebar foot, opens the auth URL, retries, dismisses per URL, and clears on connect', async () => {
  const workbox = fakeMachine({ id: 'workbox', label: 'Workbox', state: 'needs-login' })
  workbox.entry.errorKind = 'tailscale_auth'
  workbox.entry.error = 'Tailscale SSH requires an additional check.'
  workbox.entry.authUrl = AUTH_URL
  workbox.entry.remote = { route: 'workbox', enabled: true, ssh: true }

  ui = await mountUi({ window: true, machines: [daemon, workbox] })
  const reconnected: string[] = []
  ui.registry.router.register(defineAction({
    id: 'machine.reconnect', title: 'Reconnect a machine', runs: 'app', expose: ['ui'],
    params: obj({ id: str() }),
    run({ id }) { reconnected.push(id); return null },
  }))

  await ui.until(() => Boolean($('.machine-auth-notice')), 'the Tailscale auth notice')
  const notice = $('.machine-auth-notice')!
  expect(notice.textContent).toContain('Workbox needs Tailscale sign-in')

  // Primary button opens the validated https:// URL in a new tab / system browser.
  await ui.window!.click('Open sign-in')
  expect(openSpy).toHaveBeenCalledWith(AUTH_URL, '_blank', 'noopener,noreferrer')

  // Retry dispatches machine.reconnect for that machine.
  await ui.window!.click('Retry')
  await ui.until(() => reconnected.includes('workbox'), 'machine.reconnect dispatched')

  // Dismiss hides the notice for this URL, but a new auth URL shows it again.
  notice.querySelector<HTMLButtonElement>('.auth-notice__dismiss')!.click()
  await ui.until(() => !$('.machine-auth-notice'), 'dismissed')
  await ui.setMachine('workbox', { authUrl: AUTH_URL_2 })
  await ui.until(() => Boolean($('.machine-auth-notice')), 'new URL shows again')
  await ui.window!.click('Open sign-in')
  expect(openSpy).toHaveBeenLastCalledWith(AUTH_URL_2, '_blank', 'noopener,noreferrer')

  // Once the machine connects, the notice disappears automatically.
  await ui.setMachine('workbox', { state: 'connected', authUrl: undefined, error: undefined, errorKind: undefined })
  await ui.until(() => !$('.machine-auth-notice'), 'cleared on connect')
})

it('shows Authenticate in Settings → Manage machines… for Tailscale auth on both desktop and web, and ignores non-https URLs', async () => {
  const workbox = fakeMachine({ id: 'workbox', label: 'Workbox', state: 'needs-login' })
  workbox.entry.errorKind = 'tailscale_auth'
  workbox.entry.error = 'Tailscale SSH requires an additional check.'
  workbox.entry.authUrl = AUTH_URL
  workbox.entry.remote = { route: 'workbox', enabled: true, ssh: true }

  const bad = fakeMachine({ id: 'bad', label: 'Bad', state: 'needs-login' })
  bad.entry.errorKind = 'tailscale_auth'
  bad.entry.authUrl = 'javascript:alert(1)'
  bad.entry.remote = { route: 'bad', enabled: true, ssh: true }

  ui = await mountUi({ window: true, machines: [daemon, workbox, bad] })

  // Unsafe URL never gets a sidebar notice.
  await ui.until(() => $$('.machine-auth-notice').length === 1, 'only the valid notice')
  expect($('.machine-auth-notice')!.getAttribute('data-machine')).toBe('workbox')

  // Open Settings → Manage machines… in desktop mode first.
  $('.app__settings')!.click()
  await ui.until(() => Boolean($$('.settings__nav [role="tab"]').find((t) => t.textContent?.trim() === 'Manage machines…')), 'Manage machines tab')
  $$('.settings__nav [role="tab"]').find((t) => t.textContent?.trim() === 'Manage machines…')!.click()
  await ui.until(() => Boolean($('.machine-row[data-machine="workbox"]')), 'Workbox row')

  const workboxAction = $('.machine-row[data-machine="workbox"] .machine-row__action')
  expect(workboxAction?.textContent).toBe('Authenticate')
  workboxAction!.click()
  expect(openSpy).toHaveBeenCalledWith(AUTH_URL, '_blank', 'noopener,noreferrer')

  // Desktop mode: regular needs-login (without valid authUrl) still shows Log in.
  await ui.setMachine('bad', { errorKind: 'needs_login', authUrl: undefined })
  await ui.until(() => $('.machine-row[data-machine="bad"] .machine-row__action')?.textContent === 'Log in', 'Log in on desktop')

  // Web mode: Authenticate still appears for valid https:// authUrl, while non-Tailscale needs-login has no terminal button.
  await ui.unmount()
  const webWorkbox = fakeMachine({ id: 'workbox', label: 'Workbox', state: 'needs-login' })
  webWorkbox.entry.errorKind = 'tailscale_auth'
  webWorkbox.entry.error = 'Tailscale SSH requires an additional check.'
  webWorkbox.entry.authUrl = AUTH_URL
  webWorkbox.entry.remote = { route: 'workbox', enabled: true, ssh: true }

  const webBad = fakeMachine({ id: 'bad', label: 'Bad', state: 'needs-login' })
  webBad.entry.errorKind = 'tailscale_auth'
  webBad.entry.authUrl = 'javascript:alert(1)'
  webBad.entry.remote = { route: 'bad', enabled: true, ssh: true }

  ui = await mountUi({ window: true, machines: [daemon, webWorkbox, webBad] })
  // Test Machines component directly under web: true without mutating window.superego.web mid-render of LayoutNotice.
  const origWeb = Object.getOwnPropertyDescriptor(window.superego, 'web')
  try {
    window.superego.web = true
    $('.app__settings')!.click()
    await ui.until(() => Boolean($$('.settings__nav [role="tab"]').find((t) => t.textContent?.trim() === 'Manage machines…')), 'Manage machines tab (web)')
    $$('.settings__nav [role="tab"]').find((t) => t.textContent?.trim() === 'Manage machines…')!.click()
    await ui.until(() => Boolean($('.machine-row[data-machine="workbox"]')), 'Workbox row (web)')
    expect($('.machine-row[data-machine="workbox"] .machine-row__action')?.textContent).toBe('Authenticate')
    expect($('.machine-row[data-machine="bad"] .machine-row__action')).toBeNull()
  } finally {
    if (origWeb) Object.defineProperty(window.superego, 'web', origWeb)
    else delete window.superego.web
  }
})
