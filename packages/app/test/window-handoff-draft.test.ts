// @vitest-environment happy-dom
// Editable sibling handoff in an ordinary visible thread draft (`thread.handoffSibling` → `thread.draft`):
// - shows the exact deterministic handoff preview and disclosure card (source link, runtime, omitted counts)
// - lets the user edit or reset text and switch destination runtime/model across runtimes without losing disclosure
// - never auto-sends, never transfers attachments/history/session state, passes `options: { worktrees: false }`
// - respects project profile trust (`profile_not_allowed` → `Allow and start`)
// - offers `Hand off from here…` on external agent messages (no pretend Fork) while preserving Superego native Fork
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { FEATURES, type ActionLogEntry, type HandoffDraftResult, type ModelCatalog } from '@superegotools/protocol'
import { fakeMachine, mountUi, testDaemon, testThread, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const chip = (label: string) => $(`.thread-draft .dock__footer [aria-label="${label}"]`)?.textContent

let dir: string | undefined
let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  await daemon?.close()
  daemon = undefined
  if (dir) await rm(dir, { recursive: true, force: true })
  localStorage.clear()
})

async function pick(text: string) {
  await ui!.until(() => $$('.superego-menu [role^="menuitem"]').some((row) => row.textContent?.startsWith(text)), `${text} in the menu`)
  $$('.superego-menu [role^="menuitem"]').find((row) => row.textContent?.startsWith(text))!.setAttribute('data-picked', '')
  await ui!.window!.click('.superego-menu [data-picked]')
  await ui!.until(() => !$('.superego-menu'), 'the menu closed')
}

it('opens an editable sibling handoff draft with exact preview, lets user edit and switch destination runtime/model, and never auto-sends', async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-handoff-ui-'))
  const repo = join(dir, 'repo')
  await mkdir(repo)
  daemon = await testDaemon({ model: 'echo', profile: { 'profile.ts': 'export default {}' }, profileName: 'mine' })
  await mkdir(join(dirname(daemon.profileDir!), 'reviewer'))
  await writeFile(join(dirname(daemon.profileDir!), 'reviewer', 'profile.ts'), 'export default {}')
  await writeFile(join(daemon.dataDir, 'models.json'), JSON.stringify({
    providers: { mock: { name: 'Mock', baseUrl: 'http://127.0.0.1:9/v1', models: [{ id: 'fast', name: 'Fast' }, { id: 'deep', name: 'Deep', reasoning: true }] } },
  }))
  const until = async (check: () => Promise<boolean>) => { for (let i = 0; i < 200 && !await check(); i++) await new Promise((r) => setTimeout(r, 25)) }
  await until(async () => (await daemon!.call<ModelCatalog>('agent.models', {})).models.some((m) => m.value === 'mock/deep'))

  const source = await daemon.call<{ id: string }>('thread.start', { cwd: repo, title: 'Fix billing', prompt: 'Check the webhook handler' })
  await daemon.call('thread.read', { thread: source.id, wait: true })

  ui = await mountUi({ window: true, machines: [daemon] })
  await ui.dispatch('thread.select', { machine: 'local', thread: source.id })
  await ui.until(() => Boolean($('.transcript')), 'source thread shown')

  // Trigger editable sibling handoff: opens ordinary visible draft, does NOT start a thread yet.
  await ui.dispatch('thread.handoffSibling', { machine: 'local', thread: source.id })
  await ui.until(() => Boolean($('.thread-draft--handoff')), 'handoff draft shown')

  const startsBefore = (await daemon.call<ActionLogEntry[]>('action.log', {})).filter((e) => e.id === 'thread.start')
  expect(startsBefore).toHaveLength(1) // only the original source thread

  // Heading, disclosure banner, and exact deterministic preview are visible.
  expect($('.thread-draft__title')?.textContent).toBe('Handoff from Fix billing')
  expect($('.thread-draft__handoff')?.textContent).toContain('From Fix billing')
  expect($('.thread-draft__handoff')?.textContent).toContain('Only this message goes to the new thread')
  const textarea = $<HTMLTextAreaElement>('.thread-draft textarea')!
  expect(textarea.value).toContain('Continuing from "Fix billing"')
  expect(textarea.value).toContain('Check the webhook handler')

  // Switch destination profile & model: disclosure card and heading stay visible!
  await ui.window!.click('.thread-draft [aria-label="Profile"]')
  await pick('reviewer')
  await ui.until(() => chip('Profile') === 'reviewer', 'reviewer picked')
  await ui.window!.click('.thread-draft [aria-label="Model"]')
  await ui.until(() => $$('.model-picker__item').some((row) => row.textContent?.includes('Deep')), 'Deep in model picker')
  $$('.model-picker__item').find((row) => row.textContent?.includes('Deep'))!.click()
  await ui.until(() => chip('Model') === 'Deep', 'Deep picked')
  expect($('.thread-draft__title')?.textContent).toBe('Handoff from Fix billing')
  expect($('.thread-draft__handoff')?.textContent).toContain('From Fix billing')

  // Edit the text, verify Reset text appears, then send edited text.
  const originalPrompt = textarea.value
  await ui.type('.thread-draft textarea', 'Focus on Stripe retry idempotency.')
  await ui.until(() => Boolean($('.thread-draft__handoff-reset')), 'Reset text button shown')
  await ui.window!.click('.thread-draft__handoff-reset')
  await ui.until(() => $<HTMLTextAreaElement>('.thread-draft textarea')!.value === originalPrompt, 'text reset')

  const editedPrompt = `${originalPrompt}\nFocus on idempotency keys.`
  await ui.type('.thread-draft textarea', editedPrompt)
  await ui.key('enter')

  await ui.until(async () => (await daemon!.call<ActionLogEntry[]>('action.log', {})).filter((e) => e.id === 'thread.start').length === 2, 'sibling started')
  const siblingStart = (await daemon.call<ActionLogEntry[]>('action.log', {})).filter((e) => e.id === 'thread.start')[1]!
  const params = siblingStart.params as Record<string, unknown>
  expect(params).toMatchObject({
    cwd: repo,
    title: 'Fix billing (handoff)',
    profile: 'reviewer',
    model: 'mock/deep',
    options: { worktrees: false },
    prompt: editedPrompt,
  })
  expect(params.attachments).toBeUndefined()
})

it('shows omitted counts in the disclosure card and respects untrusted project profile trust flow', async () => {
  let allowed = false
  const starts: Record<string, unknown>[] = []
  const draftResult: HandoffDraftResult = {
    title: 'Claude task (handoff)',
    cwd: '/dev/app',
    prompt: 'Continuing from "Claude task" (previously on Claude Agent).\n\n## Context\n\nUser:\nRun tests\n\n## Next steps\n',
    source: { thread: '7', title: 'Claude task', runtime: 'Claude Agent', at: 12 },
    omitted: { attachments: 2, images: 1, truncated: true },
  }
  const machine = fakeMachine({
    features: [...FEATURES],
    threads: [testThread({
      id: '7', title: 'Claude task', cwd: '/dev/app',
      agent: { kind: 'claude-agent', title: 'Claude Agent', about: 'runs your Claude Code' },
    })],
    methods: {
      'thread.handoffDraft': () => draftResult,
      'profile.list': () => [{ name: 'restricted', scope: 'project', allowed }],
      'profile.default': () => ({ profile: 'restricted' }),
      'agent.models': () => ({
        default: { model: 'antigravity-agent/gemini-pro', thinking: 'medium' },
        models: [{ value: 'anthropic/sonnet', label: 'Sonnet', provider: 'anthropic', thinking: ['low', 'high'] }],
        agents: [
          { kind: 'claude-agent', title: 'Claude Agent', models: [{ value: 'claude-agent/opus', label: 'Claude Opus' }] },
          { kind: 'antigravity-agent', title: 'Antigravity', models: [{ value: 'antigravity-agent/gemini-pro', label: 'Gemini Pro' }] },
        ],
      }),
      'profile.allow': () => { allowed = true; return null },
      'thread.start': (params) => {
        if (!allowed) throw Object.assign(new Error('Profile restricted is not allowed in /dev/app'), { kind: 'profile_not_allowed' })
        starts.push(params as Record<string, unknown>)
        return testThread({ id: '8', title: 'Claude task (handoff)', cwd: '/dev/app' })
      },
    },
  })

  ui = await mountUi({ window: true, machines: [machine] })
  await ui.dispatch('thread.handoffSibling', { machine: 'local', thread: '7', at: 12 })
  await ui.until(() => Boolean($('.thread-draft__handoff')), 'handoff draft rendered')

  expect($('.thread-draft__handoff')?.textContent).toContain('From Claude task · Claude Agent · up to selected message')
  expect($('.thread-draft__handoff-omitted')?.textContent).toBe('Left out of this note: 2 attachments, 1 image, earlier messages.')

  // Sending hits profile_not_allowed first; user must explicitly Allow and start.
  await ui.key('enter')
  await ui.until(() => Boolean($('.thread-draft__error button')), 'Allow and start shown')
  expect(starts).toHaveLength(0)
  await ui.window!.click('.thread-draft__error button')
  await ui.until(() => starts.length === 1, 'started after trust allowed')
  expect(starts[0]).toMatchObject({ cwd: '/dev/app', options: { worktrees: false } })
})

it('offers Hand off from here on external agent transcript messages without pretend Fork, and preserves Fork on native threads', async () => {
  const entries = [
    { id: 1, kind: 'superego.message', data: {}, model: [{ role: 'user', content: 'Deploy the worker' }] },
    { id: 2, kind: 'pi.assistant', data: {}, model: [{ role: 'assistant', content: [{ type: 'text', text: 'Done.' }], stopReason: 'stop' }] },
  ]
  const claudeThread = testThread({
    id: 'c1', title: 'Worker deploy', cwd: '/dev/app',
    agent: { kind: 'claude-agent', title: 'Claude Agent', about: 'runs your Claude Code' },
  })
  const nativeThread = testThread({ id: 'n1', title: 'Native task', cwd: '/dev/app' })
  const machine = fakeMachine({
    features: [...FEATURES],
    threads: [claudeThread, nativeThread],
    methods: {
      'thread.watch': () => ({ id: 'w1', value: { entries, docs: {}, more: false } }),
      'agent.models': () => ({ default: { model: 'anthropic/sonnet' }, models: [] }),
    },
  })
  ui = await mountUi({ window: true, machines: [machine] })

  // External agent thread: Hand off key present, Fork keys absent.
  await ui.dispatch('thread.select', { machine: 'local', thread: 'c1' })
  await ui.until(() => Boolean($('.msg--user')), 'claude user message')
  const claudeKeys = $('.msg--user')?.getAttribute('data-keys') ?? ''
  expect(claudeKeys).toContain('Hand off')
  expect(claudeKeys).not.toContain('Fork')

  // Native Superego thread: preserves native Fork & edit and Fork unchanged.
  await ui.dispatch('thread.select', { machine: 'local', thread: 'n1' })
  await ui.until(() => Boolean($('.msg--user')?.getAttribute('data-keys')?.includes('Fork')), 'native user message')
  const nativeKeys = $('.msg--user')?.getAttribute('data-keys') ?? ''
  expect(nativeKeys).toContain('Fork & edit')
  expect(nativeKeys).toContain('Fork')
  expect(nativeKeys).not.toContain('Hand off')
})
