import { expect, it, vi } from 'vitest'
import type { Json } from '@superegotools/protocol'
import { MemorySettingsStore, serveSettings, SettingsRegistry } from '../src/index.ts'

const flush = () => new Promise((resolve) => setTimeout(resolve))

it('leaves a watcher with the settings as they are last, a snapshot taken earlier that finishes later dropped', async () => {
  const settings = new SettingsRegistry(new MemorySettingsStore())
  // A section read at once, and one after it that's slow to read while `held`.
  let signedIn = false
  settings.register({ id: 'providers', title: 'Providers', settings: [], data: () => ({ signedIn }) })
  const held: (() => void)[] = []
  let hold = false
  settings.register({ id: 'profiles', title: 'Profiles', settings: [], data: () => hold ? new Promise<Json>((resolve) => held.push(() => resolve(null))) : null })
  const told: Json[] = []
  const { 'settings.watch': watch } = serveSettings(settings, ({ value }) => told.push(value.sections.find((s) => s.id === 'providers')!.data!), new Map())
  await watch({})
  await flush()

  // Signed in, read slowly; signed out again, read at once: what the watcher is left with is signed out.
  hold = true
  signedIn = true
  settings.invalidate()
  await flush()
  hold = false
  signedIn = false
  settings.invalidate()
  await flush()
  expect(held).toHaveLength(1)
  held[0]!()
  await flush()
  expect(told.at(-1) ?? { signedIn: false }).toEqual({ signedIn: false })
})

it('removes failed opens, including stringify failures, and can subscribe again', async () => {
  const registry = new SettingsRegistry()
  const data = vi.fn<() => Json>().mockImplementationOnce(() => { throw new Error('broken') }).mockReturnValueOnce(1n as never).mockReturnValue(1)
  registry.register({ id: 's', title: 'S', settings: [], data })
  await flush()
  const subs = new Map<string, () => unknown>()
  const notify = vi.fn()
  const watch = serveSettings(registry, notify, subs)['settings.watch']
  await expect(watch({})).rejects.toThrow('broken')
  await expect(watch({})).rejects.toThrow()
  expect(subs.size).toBe(0)
  registry.invalidate()
  await flush()
  expect(data).toHaveBeenCalledTimes(2)
  await watch({})
  data.mockReturnValue(2)
  registry.invalidate()
  await flush()
  expect(notify).toHaveBeenCalledTimes(1)
})

it.each([true, false])('serializes invalidation during startup (disconnect: %s)', async disconnect => {
  const registry = new SettingsRegistry()
  let release!: () => void
  const data = vi.fn<() => Promise<Json>>().mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(1) })).mockResolvedValue(2)
  registry.register({ id: 's', title: 'S', settings: [], data })
  await flush()
  const subs = new Map<string, () => unknown>()
  const received: unknown[] = []
  let bound = false
  const opening = serveSettings(registry, ({ value }) => received.push(bound && value.sections[0]!.data), subs)['settings.watch']({})
  registry.invalidate()
  await flush()
  if (disconnect) { for (const off of subs.values()) off(); subs.clear() }
  expect(data).toHaveBeenCalledTimes(1)
  release()
  const { value } = await opening
  bound = true
  await flush()
  expect(disconnect ? received : [value.sections[0]!.data, ...received].slice(-1)).toEqual(disconnect ? [] : [2])
  expect(data).toHaveBeenCalledTimes(disconnect ? 1 : 2)
})

it('reports active refresh failures, recovers and ignores failures after disconnect', async () => {
  const registry = new SettingsRegistry()
  const data = vi.fn<() => Promise<Json>>().mockResolvedValue(1)
  registry.register({ id: 's', title: 'S', settings: [], data })
  await flush()
  const subs = new Map<string, () => unknown>()
  const notify = vi.fn()
  await serveSettings(registry, notify, subs)['settings.watch']({})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    data.mockRejectedValueOnce(new Error('broken'))
    registry.invalidate()
    await flush()
    expect(error).toHaveBeenCalledOnce()
    data.mockResolvedValue(2)
    registry.invalidate()
    await flush()
    expect(notify).toHaveBeenCalledOnce()
    let fail!: () => void
    data.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('closed')) }))
    registry.invalidate()
    await flush()
    for (const off of subs.values()) off()
    subs.clear()
    fail()
    await flush()
    expect(error).toHaveBeenCalledOnce()
  } finally { error.mockRestore() }
})

it.each(['recover', 'persist', 'dispose'])('retries an active refresh once without another change: %s', async mode => {
  const registry = new SettingsRegistry()
  const data = vi.fn<() => Promise<Json>>().mockResolvedValue(1)
  registry.register({ id: 's', title: 'S', settings: [], data })
  await flush()
  const subs = new Map<string, () => unknown>()
  const notify = vi.fn()
  const { sub } = await serveSettings(registry, notify, subs)['settings.watch']({})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers()
  try {
    data.mockRejectedValueOnce(new Error('broken')).mockResolvedValue(2)
    if (mode === 'persist') data.mockRejectedValue(new Error('still broken'))
    registry.invalidate()
    await vi.advanceTimersByTimeAsync(0)
    expect(error).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(1)
    if (mode === 'dispose') { subs.get(sub)!(); subs.delete(sub) }
    await vi.advanceTimersByTimeAsync(5000)
    expect(vi.getTimerCount()).toBe(0)
    expect(data).toHaveBeenCalledTimes(mode === 'dispose' ? 2 : 3)
    expect(notify).toHaveBeenCalledTimes(mode === 'recover' ? 1 : 0)
    if (mode === 'recover') expect(notify.mock.calls[0]![0].value.sections[0].data).toBe(2)
  } finally { vi.useRealTimers(); error.mockRestore() }
})
