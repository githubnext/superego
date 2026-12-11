// @vitest-environment happy-dom
// Renderer P0 performance invariants:
// 1. Streaming Markdown block splitting (paragraphs, fenced code blocks with blank lines inside, tables, lists).
// 2. `highlight()` LRU cache hit (returns identical cached Piece[][] without re-parsing).
// 3. Per-key `known-files` subscription (resolving path A does not notify path B) + 16-thread LRU eviction.
// 4. Transcript committed items do not re-render when `partial` streams.
import { act, createElement as h, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EntryRecord, LiveState } from '@earendil-works/pi-durable'
import { defineApp, MESSAGE_ENTRY, type ThreadInfo } from '@superegotools/protocol'
import { splitMarkdownBlocks } from '../src/renderer/Markdown.tsx'
import { clearHighlightCache, highlight, languageNamed } from '../src/renderer/code-highlight.ts'
import { forgetKnownFiles, knownFile, knownThreadCount, MAX_KNOWN_THREADS, subscribeKnownFile } from '../src/renderer/known-files.ts'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { createRegistry, RegistryProvider } from '../src/renderer/registry.tsx'
import { registerToolRows } from '../src/renderer/tool-rows.tsx'
import { Transcript } from '../src/renderer/transcript.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('splitMarkdownBlocks', () => {
  it('splits top-level paragraphs on blank lines', () => {
    expect(splitMarkdownBlocks('First paragraph.\n\nSecond paragraph.\n\nThird')).toEqual([
      'First paragraph.',
      'Second paragraph.',
      'Third',
    ])
  })

  it('never splits inside fenced code blocks even with blank lines inside', () => {
    const md = [
      'Intro text',
      '',
      '```ts',
      'function a() {',
      '',
      '  return 1',
      '}',
      '```',
      '',
      'Outro text',
    ].join('\n')
    expect(splitMarkdownBlocks(md)).toEqual([
      'Intro text',
      '```ts\nfunction a() {\n\n  return 1\n}\n```',
      'Outro text',
    ])
  })

  it('keeps an unclosed streaming code fence with blank lines intact', () => {
    const md = 'Before\n\n```js\nconst x = 1\n\nconst y = 2'
    expect(splitMarkdownBlocks(md)).toEqual(['Before', '```js\nconst x = 1\n\nconst y = 2'])
  })

  it('keeps tables and loose lists intact while splitting surrounding blocks', () => {
    const md = [
      '| A | B |',
      '| - | - |',
      '| 1 | 2 |',
      '',
      '- item 1',
      '',
      '  continuation',
      '',
      '- item 2',
      '',
      'Final paragraph',
    ].join('\n')
    expect(splitMarkdownBlocks(md)).toEqual([
      '| A | B |\n| - | - |\n| 1 | 2 |',
      '- item 1\n\n  continuation\n\n- item 2',
      'Final paragraph',
    ])
  })
})

describe('highlight() LRU cache', () => {
  afterEach(() => clearHighlightCache())

  it('caches highlighted lines by language + code and avoids re-parsing on repeat calls', async () => {
    const lang = languageNamed('ts')!
    await lang.load()
    const parseSpy = vi.spyOn(lang.support!.language.parser, 'parse')
    const code = 'export const answer: number = 42'
    const first = highlight(code, lang)
    const second = highlight(code, lang)
    expect(first).toBeDefined()
    expect(second).toBe(first)
    expect(parseSpy).toHaveBeenCalledTimes(1)
    parseSpy.mockRestore()
  })
})

describe('known-files per-key subscriptions and LRU eviction', () => {
  afterEach(() => {
    forgetKnownFiles()
    vi.restoreAllMocks()
  })

  it('only notifies listeners subscribed to the exact resolved path', async () => {
    const locate = vi.fn(async (_machine: string, _method: string, params: { names: string[] }) => ({
      found: params.names.map((name) => ({ path: name })),
    }))
    ;(window as unknown as { superego?: unknown }).superego = { call: locate }

    const hitA = vi.fn()
    const hitB = vi.fn()
    const offA = subscribeKnownFile('m', 't1', 'src/a.ts', hitA)
    const offB = subscribeKnownFile('m', 't1', 'src/b.ts', hitB)

    expect(knownFile('m', 't1', 'src/a.ts')).toBeUndefined()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(hitA).toHaveBeenCalledTimes(1)
    expect(hitB).toHaveBeenCalledTimes(0)
    expect(knownFile('m', 't1', 'src/a.ts')).toEqual({ path: 'src/a.ts' })

    offA()
    offB()
  })

  it('evicts least-recently-used threads past MAX_KNOWN_THREADS', () => {
    ;(window as unknown as { superego?: unknown }).superego = {
      call: async () => ({ found: [] }),
    }
    for (let i = 0; i < MAX_KNOWN_THREADS + 5; i++) {
      knownFile('m', `t${i}`, 'src/index.ts')
    }
    expect(knownThreadCount()).toBe(MAX_KNOWN_THREADS)
  })
})

describe('Transcript streaming isolation', () => {
  let root: Root | undefined
  let container: HTMLElement | undefined

  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    container?.remove()
    container = undefined
  })

  it('does not re-render committed items while partial streams', async () => {
    let customEntryDraws = 0
    let customToolDraws = 0
    const probe = defineUiExtension({
      name: 'probe',
      setup(superego) {
        superego.entry('probe.entry', () => {
          customEntryDraws++
          return h('div', { className: 'probe-entry' }, 'committed entry')
        })
        superego.tool('probe_tool', () => {
          customToolDraws++
          return h('div', { className: 'probe-tool' }, 'committed tool')
        }, { fold: false })
      },
    })
    const app = defineApp({ name: 'test', id: 'transcript-perf-test' })
    const registry = createRegistry(app, [probe], registerToolRows)
    const machine = { id: 'local', label: 'This Mac', state: 'connected', features: [], extensions: [] } as never
    const thread = { id: '1', title: 'Test', status: { state: 'working' }, activeAt: 1 } as unknown as ThreadInfo

    const entries: EntryRecord[] = [
      { id: 1, kind: MESSAGE_ENTRY, model: [{ role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: 0 }] } as unknown as EntryRecord,
      { id: 2, kind: 'probe.entry', data: {} } as unknown as EntryRecord,
      {
        id: 3,
        kind: 'pi.assistant',
        model: [{ role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'probe_tool', arguments: {} }] }],
      } as unknown as EntryRecord,
      {
        id: 4,
        kind: 'pi.toolResult',
        model: [{ role: 'toolResult', toolCallId: 'c1', toolName: 'probe_tool', content: [{ type: 'text', text: 'ok' }], isError: false }],
      } as unknown as EntryRecord,
    ]
    const view = { entries } as never

    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)

    const liveWith = (text: string): LiveState => ({
      run: { id: 'r1' } as never,
      generation: { message: { role: 'assistant', content: [{ type: 'text', text }] } } as never,
      tools: [],
    }) as unknown as LiveState

    await act(async () => {
      root!.render(h(RegistryProvider, {
        registry,
        children: h(Transcript, { machine, thread, view, live: liveWith('chunk 1') }),
      }))
    })
    expect(customEntryDraws).toBe(1)
    expect(customToolDraws).toBe(1)

    // Stream multiple partial token updates (and even thread.activeAt/cost churn on the same thread).
    for (let i = 2; i <= 6; i++) {
      const tickedThread = { ...thread, activeAt: i } as unknown as ThreadInfo
      await act(async () => {
        root!.render(h(RegistryProvider, {
          registry,
          children: h(Transcript, { machine, thread: tickedThread, view, live: liveWith(`chunk 1 ... chunk ${i}`) }),
        }))
      })
    }

    expect(container.textContent).toContain('chunk 6')
    expect(customEntryDraws).toBe(1)
    expect(customToolDraws).toBe(1)
  })

  it('keeps a run of work drawn (not mounted again) as more work streams onto it and is committed', async () => {
    let mounts = 0
    const Probe = () => {
      useEffect(() => { mounts++ }, [])
      return h('div', { className: 'probe-tool' }, 'a form')
    }
    const probe = defineUiExtension({ name: 'probe', setup(superego) { superego.tool('probe_tool', Probe, { fold: false }) } })
    const registry = createRegistry(defineApp({ name: 'test', id: 'transcript-keep-test' }), [probe], registerToolRows)
    const machine = { id: 'local', label: 'This Mac', state: 'connected', features: [], extensions: [] } as never
    const thread = { id: '1', title: 'Test', status: { state: 'working' }, activeAt: 1 } as unknown as ThreadInfo
    const user = { id: 1, kind: MESSAGE_ENTRY, model: [{ role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: 0 }] } as unknown as EntryRecord
    const asked = { id: 2, kind: 'pi.assistant', model: [{ role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'probe_tool', arguments: {} }] }] } as unknown as EntryRecord
    const result = { id: 3, kind: 'pi.toolResult', model: [{ role: 'toolResult', toolCallId: 'c1', toolName: 'probe_tool', content: [{ type: 'text', text: 'ok' }], isError: false }] } as unknown as EntryRecord
    const next = { id: 4, kind: 'pi.assistant', model: [{ role: 'assistant', content: [{ type: 'toolCall', id: 'c2', name: 'bash', arguments: { command: 'ls' } }] }] } as unknown as EntryRecord
    const streaming: LiveState = { run: { id: 'r1' } as never, generation: { message: { role: 'assistant', content: [{ type: 'toolCall', id: 'c2', name: 'bash', arguments: { command: 'ls' } }] } } as never, tools: [] } as unknown as LiveState
    const draw = (entries: EntryRecord[], live: LiveState | undefined) => act(async () => {
      root!.render(h(RegistryProvider, { registry, children: h(Transcript, { machine, thread, view: { entries } as never, live }) }))
    })
    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
    await draw([user, asked, result], { run: { id: 'r1' }, tools: [] } as unknown as LiveState)
    // The next call streaming onto the same run of work (drawn with what streams), then committed.
    await draw([user, asked, result], streaming)
    await draw([user, asked, result, next], { run: { id: 'r1' }, tools: [] } as unknown as LiveState)
    expect(container.querySelector('.probe-tool')).toBeTruthy()
    expect(mounts).toBe(1)
  })
})
