// @vitest-environment happy-dom
// The shell's state in parts (state.tsx): what reads only the machines, Settings' own state or the machine selected
// (Settings, drawn from them) isn't drawn again as threads change; what reads the threads is.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { defineApp, type ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry, SuperegoEvent } from '../src/shared/bridge.ts'
import { RegistryProvider } from '../src/renderer/registry.tsx'
import { windowRegistry } from '../src/renderer/index.tsx'
import { resetClient } from '../src/renderer/client.ts'
import { ShellStateProvider, useMachines, useSelectedMachine, useSelection, useSettingsDialog, useSettingsTarget, useThread, useThreads } from '../src/renderer/state.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const machine: MachineEntry = { id: 'm', label: 'm', state: 'connected', features: [], extensions: [] }
const listeners = new Set<(event: SuperegoEvent) => void>()
const emit = (method: string, params: unknown) => { for (const listener of [...listeners]) listener({ machine: 'm', method, params }) }
let n = 0
window.superego = {
  call: async (_machine: string, method: string) => {
    if (method.endsWith('.watch')) return { sub: method === 'threads.watch' ? 'threads' : `s${++n}`, value: method === 'settings.watch' ? { sections: [], values: {} } : method === 'threads.watch' ? [] : null }
    return method.endsWith('.list') ? [] : null
  },
  machines: async () => [machine],
  onEvent: (listener: (event: SuperegoEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
} as unknown as typeof window.superego

let root: Root | undefined
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; resetClient() })

const thread = (id: string, title: string) => ({ id, title, status: 'idle', cwd: '/', project: { root: '/' }, createdAt: 0, activeAt: 0 }) as unknown as ThreadInfo

it("doesn't draw what reads the machines, Settings or the machine selected again as threads change", async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const drawn = { settings: 0, threads: 0 }
  const SettingsReader = () => { useMachines(); useSettingsDialog(); useSettingsTarget(); useSelectedMachine(); drawn.settings++; return null }
  let titles = ''
  const ThreadsReader = () => { titles = (useThreads('m') ?? []).map((t) => t.title).join(); drawn.threads++; return null }
  const registry = windowRegistry(defineApp({ name: 'Superego', id: 'superego' }), [])
  const container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  await act(async () => { root!.render(h(RegistryProvider, { registry, children: h(ShellStateProvider, { children: [h(SettingsReader, { key: 's' }), h(ThreadsReader, { key: 't' })] }) })) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
  const settings = drawn.settings, threads = drawn.threads
  await act(async () => emit('threads.changed', { sub: 'threads', value: [thread('a', 'First')] }))
  await act(async () => emit('threads.changed', { sub: 'threads', value: [thread('a', 'First'), thread('b', 'Second')] }))
  expect(titles).toBe('First,Second')
  expect(drawn.threads).toBeGreaterThan(threads)
  expect(drawn.settings).toBe(settings)
})

it('does not re-render useSelection or useThread consumers when a background thread updates', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const drawn = { selection: 0, threadA: 0, threadB: 0 }
  let selectFn: ((s: { machine: string; thread: string }) => void) | undefined
  const SelectionReader = () => { const s = useSelection(); selectFn = s.select; drawn.selection++; return null }
  const ThreadAReader = () => { useThread('m', 'a'); drawn.threadA++; return null }
  const ThreadBReader = () => { useThread('m', 'b'); drawn.threadB++; return null }
  const registry = windowRegistry(defineApp({ name: 'Superego', id: 'superego' }), [])
  const container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  await act(async () => {
    root!.render(h(RegistryProvider, {
      registry,
      children: h(ShellStateProvider, {
        children: [h(SelectionReader, { key: 'sel' }), h(ThreadAReader, { key: 'a' }), h(ThreadBReader, { key: 'b' })],
      }),
    }))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
  await act(async () => emit('threads.changed', { sub: 'threads', value: [thread('a', 'Alpha'), thread('b', 'Beta')] }))
  await act(async () => { selectFn!({ machine: 'm', thread: 'a' }) })
  const before = { ...drawn }

  // Background thread 'b' updates AND moves to index 0; selected thread 'a' is unchanged.
  await act(async () => emit('threads.changed', {
    sub: 'threads',
    value: [{ ...thread('b', 'Beta updated'), activeAt: 10 }, thread('a', 'Alpha')],
  }))
  expect(drawn.threadB).toBeGreaterThan(before.threadB)
  expect(drawn.threadA).toBe(before.threadA)
  expect(drawn.selection).toBe(before.selection)
})
