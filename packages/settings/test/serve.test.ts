import { expect, it } from 'vitest'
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
