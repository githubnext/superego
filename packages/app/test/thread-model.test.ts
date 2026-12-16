// @vitest-environment happy-dom
// In-thread model and thinking controls: same-kind scoping, real supported thinking levels only, draft preservation,
// busy disabling, older-daemon degradation, and clear user-visible errors.
import { afterEach, describe, expect, it } from 'vitest'
import { FEATURES, type ModelCatalog, type ThreadInfo } from '@superegotools/protocol'
import { fakeMachine, mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'
import { threadModelView } from '../src/renderer/thread-model.tsx'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]

const baseThread = (overrides: Partial<ThreadInfo> = {}): ThreadInfo => ({
  id: '1',
  title: 'Test thread',
  cwd: '/tmp/repo',
  createdAt: 1,
  activeAt: 1,
  project: { root: '/tmp/repo', name: 'repo' },
  status: { state: 'idle' },
  ...overrides,
})

const sampleCatalog: ModelCatalog = {
  models: [
    { value: 'anthropic/claude-opus-4-5', label: 'Claude Opus 4.5', group: 'Anthropic', thinking: ['low', 'medium', 'high'] },
    { value: 'openai/gpt-4o-mini', label: 'GPT-4o mini', group: 'OpenAI', thinking: [] },
  ],
  default: { model: 'anthropic/claude-opus-4-5', thinking: 'medium' },
  agents: [
    {
      kind: 'claude-agent',
      title: 'Claude Agent',
      description: 'Runs your Claude Code',
      profile: 'claude',
      models: [
        { value: 'claude-agent/opus', label: 'Opus', thinking: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { value: 'claude-agent/sonnet', label: 'Sonnet', thinking: ['low', 'medium', 'high', 'max'] },
        { value: 'claude-agent/haiku', label: 'Haiku', thinking: [] },
      ],
    },
    {
      kind: 'antigravity-agent',
      title: 'Antigravity',
      description: 'Runs your Antigravity CLI',
      profile: 'antigravity',
      models: [
        { value: 'antigravity-agent/gemini-2.5-pro', label: 'Gemini 2.5 Pro', thinking: ['low', 'medium', 'high'] },
      ],
    },
  ],
}

describe('threadModelView', () => {
  it('scopes normal Superego threads to native providers and exposes only real supported thinking levels', () => {
    const reasoning = threadModelView(
      baseThread({ model: 'claude-opus-4-5', provider: 'anthropic', thinking: 'medium', modelFrom: 'machine' }),
      sampleCatalog,
    )
    expect(reasoning.agents).toBeUndefined()
    expect(reasoning.model).toBeNull()
    expect(reasoning.nullShown).toBe('Claude Opus 4.5')
    expect(reasoning.levels).toEqual(['low', 'medium', 'high'])
    expect(reasoning.thinkingShown).toBe('medium')

    const nonReasoning = threadModelView(
      baseThread({ model: 'gpt-4o-mini', provider: 'openai', chosen: { model: 'openai/gpt-4o-mini' }, modelFrom: 'thread' }),
      sampleCatalog,
    )
    expect(nonReasoning.agents).toBeUndefined()
    expect(nonReasoning.model).toBe('openai/gpt-4o-mini')
    expect(nonReasoning.levels).toEqual([])
  })

  it('scopes external agent threads to their own kind and hides thinking when unsupported or unpicked', () => {
    const claudeOpus = threadModelView(
      baseThread({
        model: 'Claude Opus',
        provider: 'anthropic',
        thinking: 'high',
        chosen: { model: 'claude-agent/opus', thinking: 'high' },
        modelFrom: 'thread',
        agent: { kind: 'claude-agent', title: 'Claude Agent', about: 'runs your Claude Code' },
      }),
      sampleCatalog,
    )
    expect(claudeOpus.agents).toEqual({ only: 'claude-agent' })
    expect(claudeOpus.model).toBe('claude-agent/opus')
    expect(claudeOpus.levels).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(claudeOpus.thinkingShown).toBe('high')

    const claudeHaiku = threadModelView(
      baseThread({
        model: 'Claude Haiku',
        provider: 'anthropic',
        chosen: { model: 'claude-agent/haiku' },
        modelFrom: 'thread',
        agent: { kind: 'claude-agent', title: 'Claude Agent', about: 'runs your Claude Code' },
      }),
      sampleCatalog,
    )
    expect(claudeHaiku.levels).toEqual([])

    const claudeDefault = threadModelView(
      baseThread({
        model: "Claude Code's default",
        provider: 'anthropic',
        modelFrom: 'machine',
        agent: { kind: 'claude-agent', title: 'Claude Agent', about: 'runs your Claude Code' },
      }),
      sampleCatalog,
    )
    expect(claudeDefault.model).toBeNull()
    expect(claudeDefault.nullShown).toBe("Claude Code's default")
    expect(claudeDefault.levels).toEqual([])

    const agySignedOut = threadModelView(
      baseThread({
        model: 'Gemini 2.5 Pro',
        provider: 'google',
        chosen: { model: 'antigravity-agent/gemini-2.5-pro' },
        agent: { kind: 'antigravity-agent', title: 'Antigravity', about: 'runs your Antigravity CLI' },
      }),
      {
        ...sampleCatalog,
        agents: sampleCatalog.agents!.map((a) => a.kind === 'antigravity-agent' ? { ...a, unavailable: 'Signed out' } : a),
      },
    )
    expect(agySignedOut.levels).toEqual([])
  })
})

describe('in-thread composer model controls', () => {
  let daemon: TestDaemon | undefined
  let ui: TestWindow | undefined

  afterEach(async () => {
    await ui?.unmount()
    ui = undefined
    await daemon?.close()
    daemon = undefined
  })

  it('shows compact model chip in live thread composer, preserves typed draft on change, and hides thinking when unsupported', async () => {
    daemon = await testDaemon({ model: 'echo' })
    const thread = await daemon.thread('initial message', { title: 'Live thread' })
    ui = await mountUi({ window: true, machines: [daemon], select: { thread: thread.id } })

    const modelChip = () => $('.dock__footer [aria-label="Model"]') as HTMLButtonElement | null
    await ui.until(() => Boolean(modelChip()) && !modelChip()!.disabled, 'model chip enabled in composer footer')
    expect($('.dock__footer [aria-label="Thinking"]')).toBeNull()

    // Type a draft before opening the model picker.
    await ui.type('.composer textarea', 'keep this unsent draft')
    expect(($('.composer textarea') as HTMLTextAreaElement).value).toBe('keep this unsent draft')

    // Open the picker and select the concrete faux-1 model (not the Default row).
    modelChip()!.click()
    await ui.until(() => $$('.model-picker__item').length >= 2, 'model options rendered')
    const item = $$('.model-picker__item').find((el) => !el.textContent?.startsWith('Default') && /faux/i.test(el.textContent ?? ''))
    expect(item).toBeDefined()
    item!.click()

    await ui.until(async () => {
      const list = await daemon!.call<ThreadInfo[]>('thread.list', {})
      return list.find((t) => t.id === thread.id)?.chosen?.model === 'faux/faux-1'
    }, 'thread model persisted per thread')

    // Draft is completely preserved.
    expect(($('.composer textarea') as HTMLTextAreaElement).value).toBe('keep this unsent draft')
  })

  it('scopes external agent threads to same runner, switches model and effort, preserves draft, and surfaces stale-catalog errors', async () => {
    let signedOut = false
    let currentThread = baseThread({
      id: 'agy-1',
      title: 'Agy thread',
      model: 'Gemini 2.5 Pro',
      provider: 'google',
      thinking: 'medium',
      chosen: { model: 'antigravity-agent/gemini-2.5-pro', thinking: 'medium' },
      modelFrom: 'thread',
      agent: { kind: 'antigravity-agent', title: 'Antigravity', about: 'runs your Antigravity CLI' },
    })
    const calls: unknown[] = []
    const agyCatalog = (): ModelCatalog => ({
      ...sampleCatalog,
      agents: sampleCatalog.agents!.map((a) => a.kind === 'antigravity-agent'
        ? {
            ...a,
            models: [
              { value: 'antigravity-agent/gemini-2.5-pro', label: 'Gemini 2.5 Pro', thinking: ['low', 'medium', 'high'] },
              { value: 'antigravity-agent/gemini-lite', label: 'Gemini Lite', thinking: [] },
            ],
            ...(signedOut ? { unavailable: 'Antigravity is signed out' } : {}),
          }
        : a),
    })

    const fake = fakeMachine({
      id: 'local',
      label: 'Local',
      features: [...FEATURES],
      threads: [currentThread],
      methods: {
        'thread.watch': () => ({ sub: 'w1', value: { entries: [], docs: {} } }),
        unwatch: () => null,
        'agent.models': () => agyCatalog(),
        'thread.setModel': (params: { thread: string; model?: string | null; thinking?: string | null }) => {
          calls.push(params)
          if (signedOut) throw new Error('Antigravity is signed out')
          if (params.model === 'antigravity-agent/gemini-lite') {
            currentThread = {
              ...currentThread,
              model: 'Gemini Lite',
              thinking: undefined,
              chosen: { model: 'antigravity-agent/gemini-lite' },
              modelFrom: 'thread',
            }
            fake.setThreads([currentThread])
          }
          return currentThread
        },
      },
    })

    ui = await mountUi({ window: true, machines: [fake], select: { machine: 'local', thread: currentThread.id } })

    const modelChip = () => $('.dock__footer [aria-label="Model"]') as HTMLButtonElement | null
    const thinkingChip = () => $('.dock__footer [aria-label="Thinking"]') as HTMLButtonElement | null
    await ui.until(() => Boolean(modelChip()?.textContent?.includes('Gemini 2.5 Pro')) && Boolean(thinkingChip()?.textContent?.includes('medium')), 'external model and thinking chips shown')

    // Type a draft before switching.
    await ui.type('.composer textarea', 'unsent agy draft')

    // Model picker only lists Antigravity models (never native Anthropic/OpenAI or Claude Agent).
    modelChip()!.click()
    await ui.until(() => $$('.model-picker__item').length >= 3, 'antigravity options rendered')
    const labels = $$('.model-picker__item').map((el) => el.textContent ?? '')
    expect(labels.some((l) => /Opus|GPT/i.test(l))).toBe(false)
    expect(labels.some((l) => l.includes('Gemini Lite'))).toBe(true)

    // Switch to Gemini Lite (no thinking levels): thinking chip disappears, draft stays intact.
    $$('.model-picker__item').find((el) => el.textContent?.includes('Gemini Lite'))!.click()
    await ui.until(() => Boolean(modelChip()?.textContent?.includes('Gemini Lite')) && !thinkingChip(), 'switched to Gemini Lite and hid thinking chip')
    expect(($('.composer textarea') as HTMLTextAreaElement).value).toBe('unsent agy draft')
    expect(calls[0]).toEqual({ thread: 'agy-1', model: 'antigravity-agent/gemini-lite' })

    // Stale catalog: agent signs out after menu loaded; picking a model surfaces daemon error and preserves draft.
    await ui.until(() => !modelChip()!.disabled, 'model chip re-enabled after save')
    modelChip()!.click()
    await ui.until(() => $$('.model-picker__item').some((el) => el.textContent?.includes('Gemini 2.5 Pro')), 'reopened menu')
    signedOut = true
    $$('.model-picker__item').find((el) => el.textContent?.includes('Gemini 2.5 Pro'))!.click()
    await ui.until(() => Boolean($('.composer__error')?.textContent?.includes('Antigravity is signed out')), 'stale-catalog error surfaced in composer')
    expect(($('.composer textarea') as HTMLTextAreaElement).value).toBe('unsent agy draft')
  })

  it('hides model controls on older daemons without thread-model feature and disables them while busy', async () => {
    const t = baseThread({ id: 'old-1', title: 'Old daemon thread', model: 'claude-opus-4-5', provider: 'anthropic' })
    const older = fakeMachine({
      id: 'local',
      label: 'Local',
      features: FEATURES.filter((f) => f !== 'thread-model'),
      threads: [t],
      methods: {
        'thread.watch': () => ({ sub: 'w1', value: { entries: [], docs: {} } }),
        unwatch: () => null,
        'agent.models': () => sampleCatalog,
      },
    })
    ui = await mountUi({ window: true, machines: [older], select: { machine: 'local', thread: t.id } })
    await ui.until(() => Boolean($('.composer textarea')), 'composer mounted')
    expect($('.dock__footer [aria-label="Model"]')).toBeNull()
    expect($('.dock__footer [aria-label="Thinking"]')).toBeNull()
    await ui.unmount()

    const busyThread = baseThread({
      id: 'busy-1',
      title: 'Busy thread',
      model: 'claude-opus-4-5',
      provider: 'anthropic',
      thinking: 'medium',
      status: { state: 'working' },
    })
    const modern = fakeMachine({
      id: 'local',
      label: 'Local',
      features: [...FEATURES],
      threads: [busyThread],
      methods: {
        'thread.watch': () => ({ sub: 'w2', value: { entries: [], docs: { 'pi.live': { run: { id: 'r1' } } } } }),
        unwatch: () => null,
        'agent.models': () => sampleCatalog,
      },
    })
    ui = await mountUi({ window: true, machines: [modern], select: { machine: 'local', thread: busyThread.id } })
    await ui.until(() => Boolean($('.dock__footer [aria-label="Model"]')) && Boolean($('.composer__stop')), 'busy composer rendered')
    expect(($('.dock__footer [aria-label="Model"]') as HTMLButtonElement).disabled).toBe(true)
    expect(($('.dock__footer [aria-label="Thinking"]') as HTMLButtonElement).disabled).toBe(true)
  })

  it('surfaces model catalog failures in the composer and clears picker errors when reconnecting', async () => {
    let failModels = true
    const t = baseThread({ id: 'rec-1', title: 'Reconnect thread', model: 'claude-opus-4-5', provider: 'anthropic' })
    const fake = fakeMachine({
      id: 'local',
      label: 'Local',
      features: [...FEATURES],
      threads: [t],
      methods: {
        'thread.watch': () => ({ sub: 'w1', value: { entries: [], docs: {} } }),
        unwatch: () => null,
        'agent.models': () => {
          if (failModels) throw new Error('daemon restarting')
          return sampleCatalog
        },
      },
    })

    ui = await mountUi({ window: true, machines: [fake], select: { machine: 'local', thread: t.id } })
    await ui.until(() => Boolean($('.composer__error')?.textContent?.includes('daemon restarting')), 'catalog failure surfaced')

    // Disconnect then reconnect with a working catalog: error clears and model chip enables.
    failModels = false
    await ui.setMachine('local', { state: 'disconnected' })
    await ui.until(() => Boolean($('.composer textarea')?.getAttribute('placeholder')?.includes('disconnected')), 'disconnected')
    await ui.setMachine('local', { state: 'connected' })
    await ui.until(() => !$('.composer__error') && !($('.dock__footer [aria-label="Model"]') as HTMLButtonElement | null)?.disabled, 'error cleared and model chip enabled after reconnect')
  })

  it('keeps composer errors visible when a background model catalog refresh fails or recovers', async () => {
    let failModels = true
    let resolveModels: ((value: ModelCatalog) => void) | undefined
    let rejectModels: ((error: Error) => void) | undefined
    const t = baseThread({ id: 'err-1', title: 'Error isolation', model: 'claude-opus-4-5', provider: 'anthropic' })
    const fake = fakeMachine({
      id: 'local',
      label: 'Local',
      features: [...FEATURES],
      threads: [t],
      methods: {
        'thread.watch': () => ({ sub: 'w1', value: { entries: [], docs: {} } }),
        unwatch: () => null,
        'thread.send': () => { throw new Error('network down') },
        'agent.models': () => {
          if (failModels) {
            return new Promise<ModelCatalog>((resolve, reject) => { resolveModels = resolve; rejectModels = reject })
          }
          return sampleCatalog
        },
      },
    })

    ui = await mountUi({ window: true, machines: [fake], select: { machine: 'local', thread: t.id } })
    await ui.until(() => Boolean(rejectModels), 'catalog request in flight')

    // User triggers a send error before the background catalog request fails.
    await ui.type('.composer textarea', 'hello')
    await ui.key('enter')
    await ui.until(() => Boolean($('.composer__error')?.textContent?.includes('network down')), 'send error shown')

    // Background catalog failure arrives later: must NOT overwrite the composer send error.
    rejectModels!(new Error('catalog offline'))
    await ui.until(() => {
      const text = $('.composer__error')?.textContent ?? ''
      return text.includes('network down') && text.includes('catalog offline')
    }, 'both composer send error and catalog error shown')

    // Reconnecting with a working catalog clears only the catalog error, leaving the send error intact.
    failModels = false
    void resolveModels
    await ui.setMachine('local', { state: 'disconnected' })
    await ui.setMachine('local', { state: 'connected' })
    await ui.until(() => {
      const text = $('.composer__error')?.textContent ?? ''
      return text.includes('network down') && !text.includes('catalog offline')
    }, 'catalog error cleared while send error remained')
  })
})
