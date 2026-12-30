// @vitest-environment happy-dom
// Claude Agent in the window, drawn whole over a real daemon with a fake `claude` (never anyone's sign-in): its group in
// the New thread dialog's model menu, which asks for a thread on it with the claude profile; and Settings → Agents & Profiles → Claude Agent,
// saying what Claude Code is there (found and signed in, signed out with a terminal to sign in, not installed), and what's
// always allowed there.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { arr, obj, str } from '@earendil-works/pi-schema'
import { defineAction, defineDaemonExtension } from '@superegotools/daemon'
import type { ActionLogEntry, SettingsSnapshot } from '@superegotools/protocol'
import { daemonMachine, mountUi, testDaemon, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import { claudeAgent } from '../src/daemon.ts'
import { ALWAYS, CLAUDE, REVOKE } from '../src/shared.ts'
import claudeAgentUi from '../src/ui.tsx'

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]

let dir: string | undefined
let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  await daemon?.close()
  daemon = undefined
  if (dir) rmSync(dir, { recursive: true, force: true })
})

/** A `claude` saying it's `version`, and `status` to `auth status`; none at all for undefined. */
function fakeClaude(status: object | undefined) {
  dir = mkdtempSync(join(tmpdir(), 'superego-claude-window-'))
  if (!status) return undefined
  const file = join(dir, 'claude')
  writeFileSync(file, `#!/bin/bash\n[ "$1" = "--version" ] && echo '2.1.325 (Claude Code)'\n[ "$1 $2" = "auth status" ] && echo '${JSON.stringify(status)}'\nexit 0\n`)
  chmodSync(file, 0o755)
  return file
}

/** The terminal's action, standing in: what it was asked to run. */
const ran: unknown[] = []
const terminal = defineDaemonExtension({
  name: 'terminal', setup(superego) {
    superego.action(defineAction({ id: 'terminal.run', title: 'Run', params: obj({ thread: str(), command: arr(str()) }), run: (params) => { ran.push(params); return { id: 'p1' } } }))
  },
})

async function open(status: object | undefined, { refused, ...options }: { dataDir?: string; /** Actions that fail for the window. */ refused?: Set<string> } = {}) {
  const claude = fakeClaude(status)
  daemon = await testDaemon({ ...options, model: 'echo', extensions: [claudeAgent({ executable: async () => claude }), terminal] })
  // Once it has looked at Claude Code, as it does as it starts: a model menu waits only 3s for that, which a busy
  // machine's `claude` can take longer than.
  await (await daemon.watch(CLAUDE)).until((check) => check !== null, 'Claude Code looked at')
  // Once it has looked at Claude Code, as it does as it starts: a model menu waits only 3s for that, which a busy
  // machine's `claude` can take longer than.
  await (await daemon.watch(CLAUDE)).until((check) => check !== null, 'Claude Code looked at')
  const machine = daemonMachine(daemon)
  const { call } = machine
  machine.call = async (method, params) => {
    const { id } = (params ?? {}) as { id?: string }
    if (method === 'action.run' && id && refused?.has(id)) throw new Error(`${id} refused`)
    return call(method, params)
  }
  ui = await mountUi({ window: true, machines: [machine], extensions: [claudeAgentUi] })
  return claude
}

it("offers Claude Agent's models in the New thread dialog, and starts a thread on one with the claude profile", async () => {
  await open({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' })
  await ui!.key('mod+n')
  await ui!.until(() => !$<HTMLElement>('.new-thread [aria-label="Model"]')?.hasAttribute('data-disabled') && $('.new-thread [aria-label="Model"]')?.textContent !== 'Loading…', 'the models')
  $('.new-thread [aria-label="Model"]')!.click()
  await ui!.until(() => $$('.model-picker__heading').some((h) => h.textContent?.startsWith('Claude Agent')), 'the Claude Agent group')
  const heading = $$('.model-picker__heading').find((h) => h.textContent?.startsWith('Claude Agent'))!
  expect(heading.textContent).toBe('Claude AgentLimitedRuns your installed Claude Code')
  const rows = () => $$('.model-picker__item').map((row) => row.textContent)
  expect(rows()).toEqual(expect.arrayContaining(['Opus', 'Sonnet', 'Haiku']))
  $$('.model-picker__item').find((row) => row.textContent === 'Sonnet')!.click()
  await ui!.until(() => $('.new-thread [aria-label="Model"]')?.textContent === 'Claude Agent · SonnetLimited', 'Sonnet picked')
  // The implicit claude profile is shown in the UI via thread.resolve without pinning profile in thread.start.
  // Under Advanced, shut while the profile's the default.
  $('.new-thread__disclosure')!.click()
  await ui!.until(() => $<HTMLSelectElement>('.new-thread select[aria-label="Profile"]')?.value === 'claude', 'the claude profile shown')
  $$('.new-thread__foot button').find((b) => b.textContent?.startsWith('Start'))!.click()
  // Modern daemons resolve the implicit claude profile from the model, so thread.start sends the model without profile/noProfile.
  await ui!.until(async () => (await daemon!.call<ActionLogEntry[]>('action.log', {})).some((e) => e.id === 'thread.start'), 'started')
  const asked = (await daemon!.call<ActionLogEntry[]>('action.log', {})).find((e) => e.id === 'thread.start')!
  expect(asked.params).toMatchObject({ model: 'claude-agent/sonnet' })
  expect(asked.params).not.toHaveProperty('profile')
  expect(asked.params).not.toHaveProperty('noProfile')
})

it("doesn't let Claude Agent's models be picked while Claude Code isn't signed in, saying so", async () => {
  await open({ loggedIn: false, authMethod: 'none' })
  await ui!.key('mod+n')
  await ui!.until(() => $('.new-thread [aria-label="Model"]')?.textContent !== 'Loading…', 'the models')
  $('.new-thread [aria-label="Model"]')!.click()
  await ui!.until(() => $$('.model-picker__heading').some((h) => h.textContent?.startsWith('Claude Agent')), 'the Claude Agent group')
  expect($$('.model-picker__heading').find((h) => h.textContent?.startsWith('Claude Agent'))!.textContent).toContain("Claude Code isn't signed in here: run claude, then /login")
  expect($$('.model-picker__item.is-unavailable').map((row) => row.textContent)).toEqual(['Opus', 'Sonnet', 'Haiku'])
})

it("makes Claude Code the machine's default when it's used in setup, Claude Agent turned on: ⌘N then starts on it, with the claude profile", async () => {
  await open({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' })
  // Turned off by the user: setup still finds Claude Code, and using it turns Claude Agent on again.
  await daemon!.call('settings.set', { key: 'extensions.claude-agent', value: false })
  await ui!.registry.router.dispatch('app.setup')
  // The scripted model works already: setup opens on it, and Claude Code is among what's found once another is asked for.
  await ui!.until(() => Boolean($('.setup__another')), 'setup, on the model that works')
  $('.setup__another')!.click()
  const claude = () => $$('.setup__row').find((r) => r.querySelector('.setup__what')?.firstElementChild?.textContent === 'Claude Code')
  await ui!.until(() => Boolean(claude()?.querySelector('button')), 'Claude Code found')
  expect(claude()!.textContent).toContain('Signed in via claude.ai (Claude Max plan) · experimental')
  claude()!.querySelector('button')!.click()
  await ui!.until(() => Boolean($('.setup')?.textContent?.includes('New threads run on your Claude Code')), 'Claude Code used')
  // Named as it was found, saying once that it's experimental.
  expect($('.setup__rows .setup__what')!.textContent).toBe('Claude CodeSigned in via claude.ai (Claude Max plan) · experimental')
  expect($('.setup__models .setup__note')!.textContent).toBe('New threads run on your Claude Code.')
  expect((await daemon!.call<{ default: { model?: string } }>('agent.models', {})).default.model).toBe('claude-agent/opus')
  expect((await daemon!.call<{ value: SettingsSnapshot }>('settings.watch', {})).value.values['extensions.claude-agent']).toBe(true)
  expect($('.setup__model.is-default')?.textContent).toContain('Opus')

  // Start a thread: ⌘N says it runs on Claude Code, and asks for no model or profile of its own (the default is it).
  $$('.setup__foot button').find((b) => b.textContent === 'Start a thread')!.click()
  await ui!.until(() => $('.new-thread [aria-label="Model"]')?.textContent === 'Default · Opus', "⌘N on the default, Claude Code's Opus")
  $('.new-thread__disclosure')!.click()
  await ui!.until(() => $<HTMLSelectElement>('.new-thread select[aria-label="Profile"]')?.value === 'claude', 'the claude profile shown')
  $$('.new-thread__foot button').find((b) => b.textContent?.startsWith('Start'))!.click()
  await ui!.until(async () => (await daemon!.call<ActionLogEntry[]>('action.log', {})).some((e) => e.id === 'thread.start'), 'started')
  const asked = (await daemon!.call<ActionLogEntry[]>('action.log', {})).find((e) => e.id === 'thread.start')!
  expect(asked.params).not.toHaveProperty('model')
  expect(asked.params).not.toHaveProperty('profile')
})

/** Settings, on this machine's Agents & Profiles, once Claude Agent's section says what's there. */
async function settings(what: string) {
  $('.app__settings')!.click()
  const tab = () => $$('.settings__nav [role="tab"]').find((b) => b.textContent === 'Agents & Profiles')
  await ui!.until(() => Boolean(tab()), "Settings, with the machine's pages")
  tab()!.click()
  await ui!.until(() => Boolean($('.claude-agent-settings')?.textContent?.includes(what)), what)
  return $('.claude-agent-settings')!.closest('.settings-section')!.textContent ?? ''
}

it('shows Claude Code in Settings: its version, where it is and the effective sign-in method/source', async () => {
  const claude = await open({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' })
  const text = await settings('Signed in via claude.ai (Claude Max plan)')
  expect(text).toContain('Claude Code 2.1.325')
  expect(text).toContain(claude)
  expect(text).toContain("Shell API keys and cloud provider variables aren't passed through.")
  expect(text).toContain('Permission mode')
  expect(text).toContain('Threads at once')
  expect(text).not.toContain('Open a terminal')
})

it('says how to sign in when Claude Code is signed out, and opens it in a terminal beside a thread there', async () => {
  const claude = await open({ loggedIn: false, authMethod: 'none' })
  const thread = await daemon!.thread()
  const text = await settings('Not signed in')
  expect(text).toContain('Run claude and /login in a terminal.')
  ran.length = 0
  $$('.claude-agent-settings button').find((b) => b.textContent === 'Open a terminal')!.click()
  await ui!.until(() => ran.length === 1 && !$('.settings'), 'the terminal opened, and the thread shown')
  expect(ran).toEqual([{ thread: thread.id, command: [claude] }])
})

it("says when Claude Code isn't installed", async () => {
  await open(undefined)
  expect(await settings("Claude Code isn't installed here")).toContain('code.claude.com')
})

it("lists what's always allowed by folder in Settings, and revokes a rule there, saying when it can't", async () => {
  const data = mkdtempSync(join(tmpdir(), 'superego-claude-always-'))
  const file = join(data, 'extensions', 'claude-agent', 'always-allowed.json')
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, JSON.stringify({ '/work/app': ['Bash(npm test:*)', 'WebSearch'], '/work/site': ['Edit'] }))
    await open({ loggedIn: true }, { dataDir: data })
    await settings('Signed in')
    const rules = () => $$('.claude-agent-always section').map((s) => [s.getAttribute('aria-label'), ...[...s.querySelectorAll('code')].map((c) => c.textContent)])
    await ui!.until(() => rules().length === 2, 'the rules')
    expect(rules()).toEqual([['/work/app', 'Bash(npm test:*)', 'WebSearch'], ['/work/site', 'Edit']])
    $('[aria-label="Revoke WebSearch in /work/app"]')!.click()
    await ui!.until(() => rules()[0]!.length === 2, 'it gone')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ '/work/app': ['Bash(npm test:*)'], '/work/site': ['Edit'] })
    // Revoked in another window: gone here too, its folder with it.
    await daemon!.dispatch(REVOKE, { folder: '/work/site', rule: 'Edit' })
    await ui!.until(() => rules().length === 1, 'the other window heard')
    // The file can't be written: said, and the rule still there.
    chmodSync(join(file, '..'), 0o500)
    $('[aria-label="Revoke Bash(npm test:*) in /work/app"]')!.click()
    await ui!.until(() => Boolean($('.claude-agent-always .setting__error')?.textContent), 'the failure')
    expect(rules()).toEqual([['/work/app', 'Bash(npm test:*)']])
    chmodSync(join(file, '..'), 0o700)
    $('[aria-label="Revoke Bash(npm test:*) in /work/app"]')!.click()
    await ui!.until(() => !$('.claude-agent-always'), 'nothing left to show')
  } finally {
    chmodSync(join(file, '..'), 0o700)
    await ui?.unmount()
    ui = undefined
    await daemon?.close()
    daemon = undefined
    rmSync(data, { recursive: true, force: true })
  }
})

it("clears that the rules couldn't be listed once they are, and keeps why one couldn't be revoked", async () => {
  const data = mkdtempSync(join(tmpdir(), 'superego-claude-always-'))
  try {
    mkdirSync(join(data, 'extensions', 'claude-agent'), { recursive: true })
    writeFileSync(join(data, 'extensions', 'claude-agent', 'always-allowed.json'), JSON.stringify({ '/work/app': ['Edit', 'WebFetch', 'WebSearch'] }))
    const refused = new Set([REVOKE])
    await open({ loggedIn: true }, { dataDir: data, refused })
    await settings('Signed in')
    const rules = () => $$('.claude-agent-always code').map((c) => c.textContent)
    const errors = () => $$('.claude-agent-always .setting__error').map((e) => e.textContent)
    await ui!.until(() => rules().length === 3, 'the rules')
    $('[aria-label="Revoke Edit in /work/app"]')!.click()
    await ui!.until(() => errors().length === 1, 'the revoke refused')
    expect(errors()).toEqual([`${REVOKE} refused`])
    // Revoked in another window, but not to be listed: both are said.
    refused.add(ALWAYS)
    await daemon!.dispatch(REVOKE, { folder: '/work/app', rule: 'WebFetch' })
    await ui!.until(() => errors().length === 2, 'the listing refused')
    expect(errors()).toEqual([`${ALWAYS} refused`, `${REVOKE} refused`])
    // Listed again: only the revoke's stays.
    refused.delete(ALWAYS)
    await daemon!.dispatch(REVOKE, { folder: '/work/app', rule: 'WebSearch' })
    await ui!.until(() => rules().length === 1, 'listed again')
    expect(errors()).toEqual([`${REVOKE} refused`])
    // Tried again, it goes, and so does its error.
    refused.clear()
    $('[aria-label="Revoke Edit in /work/app"]')!.click()
    await ui!.until(() => !$('.claude-agent-always'), 'nothing left to show')
  } finally {
    await ui?.unmount()
    ui = undefined
    await daemon?.close()
    daemon = undefined
    rmSync(data, { recursive: true, force: true })
  }
})
