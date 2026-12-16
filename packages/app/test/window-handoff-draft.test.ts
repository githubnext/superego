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
import { FEATURES, type ActionLogEntry, type HandoffDraftResult, type ModelCatalog, type Project } from '@superegotools/protocol'
import { fakeMachine, mountUi, testDaemon, testThread, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'
import threads from '../../../extensions/threads/src/ui.tsx'
import { draftId, sameDraft, type ThreadDraft } from '../src/renderer/history.ts'
import { movedDraft } from '../src/renderer/thread-draft.tsx'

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

it('keeps handoff origin machine separate across colliding IDs when moving a draft, preserves edited text, and stays compatible with old drafts', async () => {
  const project = (cwd: string): Project => ({ id: 'proj-app', name: 'App', settings: {}, paths: [cwd], createdAt: 1, updatedAt: 1 })
  const localStarts: Record<string, unknown>[] = []
  const remoteStarts: Record<string, unknown>[] = []
  const localDraft: HandoffDraftResult = {
    title: 'Local billing (handoff)',
    cwd: '/local/app',
    prompt: 'Continuing from "Local billing" (previously on Superego).\n\n## Next steps\n',
    source: { thread: '7', title: 'Local billing', runtime: 'Superego' },
    omitted: { attachments: 0, images: 0, truncated: false },
  }
  const remoteDraft: HandoffDraftResult = {
    title: 'Remote billing (handoff)',
    cwd: '/remote/app',
    prompt: 'Continuing from "Remote billing" (previously on Superego).\n\n## Next steps\n',
    source: { thread: '7', title: 'Remote billing', runtime: 'Superego' },
    omitted: { attachments: 0, images: 0, truncated: false },
  }
  const local = fakeMachine({
    id: 'local', label: 'This computer', features: [...FEATURES],
    values: { projects: [project('/local/app')] as never },
    threads: [testThread({ id: '7', title: 'Local billing', cwd: '/local/app' })],
    methods: {
      'thread.handoffDraft': () => localDraft,
      'agent.models': () => ({ default: { model: 'anthropic/sonnet' }, models: [{ value: 'anthropic/sonnet', label: 'Sonnet', provider: 'anthropic' }] }),
      'thread.start': (params) => { localStarts.push(params as Record<string, unknown>); return testThread({ id: '101', title: 'Local billing (handoff)', cwd: '/local/app' }) },
    },
  })
  const workbox = fakeMachine({
    id: 'workbox', label: 'Workbox', features: [...FEATURES],
    values: { projects: [project('/remote/app')] as never },
    threads: [testThread({ id: '7', title: 'Remote billing', cwd: '/remote/app' })],
    methods: {
      'thread.handoffDraft': () => remoteDraft,
      'agent.models': () => ({ default: { model: 'anthropic/sonnet' }, models: [{ value: 'anthropic/sonnet', label: 'Sonnet', provider: 'anthropic' }] }),
      'thread.start': (params) => { remoteStarts.push(params as Record<string, unknown>); return testThread({ id: '202', title: 'Local billing (handoff)', cwd: '/remote/app' }) },
    },
  })

  // Old draft compatibility + colliding ID draft identity safety.
  const oldUnmoved: ThreadDraft = { machine: 'local', cwd: '/local/app', title: 'Billing (handoff)', handoff: { thread: '7', title: 'Local billing', runtime: 'Superego' } }
  const newUnmoved: ThreadDraft = { ...oldUnmoved, handoff: { ...oldUnmoved.handoff!, machine: 'local' } }
  expect(sameDraft(oldUnmoved, newUnmoved)).toBe(true)
  const movedOld = movedDraft(oldUnmoved, { machine: { id: 'workbox', label: 'Workbox', state: 'connected' } as never, online: true, cwd: '/remote/app' })
  expect(movedOld.machine).toBe('workbox')
  expect(movedOld.handoff?.machine).toBe('local')
  const remoteOrigin: ThreadDraft = { machine: 'workbox', cwd: '/remote/app', title: 'Billing (handoff)', handoff: { machine: 'workbox', thread: '7', title: 'Remote billing', runtime: 'Superego' } }
  expect(draftId(movedOld)).not.toBe(draftId(remoteOrigin))

  ui = await mountUi({ window: true, machines: [local, workbox] })
  await ui.dispatch('thread.handoffSibling', { machine: 'local', thread: '7' })
  await ui.until(() => Boolean($('.thread-draft--handoff')), 'local handoff draft shown')

  // Edit the text, then move the draft to Workbox.
  const edited = 'Edited cross-machine handoff text.'
  await ui.type('.thread-draft textarea', edited)
  await ui.window!.click('.thread-draft [aria-label="Machine"]')
  await pick('Workbox')
  await ui.until(() => chip('Machine') === 'Workbox', 'moved to Workbox')

  // Edited text is preserved, destination stays Workbox, and nothing auto-sent on either machine.
  expect($<HTMLTextAreaElement>('.thread-draft textarea')!.value).toBe(edited)
  expect($('.thread-draft__title')?.textContent).toBe('Handoff from Local billing on Workbox')
  expect(localStarts).toHaveLength(0)
  expect(remoteStarts).toHaveLength(0)

  // Clicking the source link navigates to the ORIGIN machine (`local` thread 7), NOT Workbox's colliding thread 7!
  await ui.window!.click('.thread-draft__handoff-link')
  await ui.until(() => $('.app__titlebar .thread__title')?.textContent === 'Local billing', 'navigated to local thread 7')
  const selectEntry = [...ui.registry.router.router.log()].reverse().find((e) => e.id === 'thread.select')
  expect(selectEntry).toMatchObject({ id: 'thread.select', params: { machine: 'local', thread: '7' }, source: 'draft' })

  // Going back restores the moved Workbox draft with edited text intact; sending starts on Workbox only.
  await ui.dispatch('app.back', {})
  await ui.until(() => Boolean($('.thread-draft--handoff')) && chip('Machine') === 'Workbox', 'back on Workbox draft')
  expect($<HTMLTextAreaElement>('.thread-draft textarea')!.value).toBe(edited)
  await ui.key('enter')
  await ui.until(() => remoteStarts.length === 1, 'started on Workbox')
  expect(localStarts).toHaveLength(0)
  expect(remoteStarts[0]).toMatchObject({ cwd: '/remote/app', prompt: edited, options: { worktrees: false } })
})

it('routes Claude and Antigravity fork-gap Hand off to new thread to the actual remote thread even when a local thread with the same ID is selected', async () => {
  const localHandoffCalls: Record<string, unknown>[] = []
  const remoteHandoffCalls: Record<string, unknown>[] = []
  const localThread = testThread({ id: '7', title: 'Local unrelated thread', cwd: '/local/other' })
  const remoteClaude = testThread({
    id: '7', title: 'Remote Claude thread', cwd: '/remote/app',
    agent: {
      kind: 'claude-agent', title: 'Claude Agent', about: 'runs your Claude Code',
      capabilities: [{
        id: 'fork', label: 'Thread fork', status: 'unsupported',
        reason: "You can't fork a Claude Agent thread.",
        remedy: 'Hand off to a new thread in the same folder instead.',
        action: { label: 'Hand off to new thread', kind: 'action', action: 'thread.handoffSibling', params: { thread: '7' } },
      }],
    },
  })
  const remoteAgy = testThread({
    id: '7', title: 'Remote Antigravity thread', cwd: '/remote/agy',
    agent: {
      kind: 'antigravity-agent', title: 'Antigravity', about: 'runs your Antigravity CLI',
      capabilities: [{
        id: 'fork', label: 'Thread fork', status: 'unsupported',
        reason: "You can't fork an Antigravity thread.",
        remedy: 'Hand off to a new thread in the same folder instead.',
        action: { label: 'Hand off to new thread', kind: 'action', action: 'thread.handoffSibling', params: { thread: '7' } },
      }],
    },
  })

  const local = fakeMachine({
    id: 'local', label: 'This computer', features: [...FEATURES],
    threads: [localThread],
    methods: {
      'thread.watch': () => ({ value: { entries: [], docs: {}, more: false } }),
      'thread.handoffDraft': (p) => {
        localHandoffCalls.push(p as Record<string, unknown>)
        return {
          title: 'Local unrelated thread (handoff)', cwd: '/local/other',
          prompt: 'WRONG LOCAL HANDOFF',
          source: { thread: '7', title: 'Local unrelated thread', runtime: 'Superego' },
          omitted: { attachments: 0, images: 0, truncated: false },
        }
      },
      'agent.models': () => ({ default: { model: 'anthropic/sonnet' }, models: [] }),
    },
  })
  const workbox = fakeMachine({
    id: 'workbox', label: 'Workbox', features: [...FEATURES],
    threads: [remoteClaude],
    methods: {
      'thread.watch': () => ({ value: { entries: [], docs: {}, more: false } }),
      'thread.handoffDraft': (p) => {
        remoteHandoffCalls.push(p as Record<string, unknown>)
        return {
          title: 'Remote Claude thread (handoff)', cwd: '/remote/app',
          prompt: 'Continuing from "Remote Claude thread" (previously on Claude Agent).\n\n## Next steps\n',
          source: { thread: '7', title: 'Remote Claude thread', runtime: 'Claude Agent' },
          omitted: { attachments: 0, images: 0, truncated: false },
        }
      },
      'agent.models': () => ({ default: { model: 'anthropic/sonnet' }, models: [] }),
    },
  })

  ui = await mountUi({ window: true, extensions: [threads], machines: [local, workbox] })
  // Local thread 7 is selected in the main window.
  await ui.dispatch('thread.select', { machine: 'local', thread: '7' })
  await ui.until(() => $('.app__titlebar .thread__title')?.textContent === 'Local unrelated thread', 'local thread 7 selected')

  // 1. ModelButton popover rendered for remote Claude thread 7 (as in a remote side pane):
  const modelDrawn = await ui.render({ view: 'threads.model', place: 'header', machine: 'workbox', thread: remoteClaude })
  await modelDrawn.click('.threads-model--labeled')
  await ui.until(() => Boolean($('.threads-model-popover')), 'Claude capability popover opened')
  const popBtn = [...$$('.threads-model-popover button')].find((b) => b.textContent === 'Hand off to new thread')!
  popBtn.click()
  await ui.until(() => remoteHandoffCalls.length === 1, 'workbox handoffDraft called from popover')
  expect(localHandoffCalls).toHaveLength(0)
  await ui.until(() => $('.thread-draft__title')?.textContent === 'Handoff from Remote Claude thread on Workbox', 'remote handoff draft opened')
  await modelDrawn.unmount()

  // 2. DetailsPane rendered for remote Antigravity thread 7 while local thread 7 is selected again:
  await ui.dispatch('thread.select', { machine: 'local', thread: '7' })
  await ui.until(() => $('.app__titlebar .thread__title')?.textContent === 'Local unrelated thread', 'local thread 7 re-selected')
  const detailsDrawn = await ui.render({ view: 'threads.details', place: 'beside', machine: 'workbox', thread: remoteAgy })
  const detailsBtn = [...detailsDrawn.container.querySelectorAll('button')].find((b) => b.textContent === 'Hand off to new thread')!
  detailsBtn.click()
  await ui.until(() => remoteHandoffCalls.length === 2, 'workbox handoffDraft called from details')
  expect(localHandoffCalls).toHaveLength(0)
  await detailsDrawn.unmount()

  // 3. Direct dispatch with options.machine only (no params.machine) also routes to workbox, not selected local thread:
  await ui.dispatch('thread.select', { machine: 'local', thread: '7' })
  await ui.until(() => $('.app__titlebar .thread__title')?.textContent === 'Local unrelated thread', 'local thread 7 selected again')
  await ui.registry.router.dispatch('thread.handoffSibling', { thread: '7' }, { machine: 'workbox', source: 'test' })
  expect(remoteHandoffCalls).toHaveLength(3)
  expect(localHandoffCalls).toHaveLength(0)
})
