// @vitest-environment happy-dom
// Settings → Remote & Access → Storage: its rows there before anything is measured (no jump as numbers come), sizes as people
// read them, a cleanup confirmed before it runs (a worktree with uncommitted changes said so, and removed with them
// only once confirmed), what it freed said under its row, and a failure said, not swallowed.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { MethodState } from '../src/renderer/client.ts'
import { bytes, StorageCard, type StorageUsage } from '../src/renderer/settings/storage.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLElement
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; container?.remove(); vi.restoreAllMocks() })

const MB = 1024 * 1024
const tally = (bytes: number, count: number) => ({ bytes, count })
const USAGE: StorageUsage = {
  dataDir: '/home/me/.superego', measuredAt: Date.now(), days: 30,
  database: { bytes: 2048 * MB, threads: 400, archived: 300, compactable: true },
  attachments: { ...tally(497 * MB, 120), files: 900, archived: tally(300 * MB, 80), orphaned: tally(12 * MB, 3), prunable: tally(200 * MB, 40) },
  canvas: { ...tally(40 * MB, 10), files: 50, archived: tally(20 * MB, 4), orphaned: tally(0, 0), prunable: tally(10 * MB, 2) },
  worktrees: {
    ...tally(1300 * MB, 4), active: tally(800 * MB, 2),
    leftover: [
      { path: '/home/me/.superego/worktrees/app/clean-1', bytes: 300 * MB, thread: '12', changes: 0 },
      { path: '/home/me/.superego/worktrees/app/dirty-2', bytes: 200 * MB, thread: '13', changes: 3 },
    ],
  },
}
const state = (data: StorageUsage | undefined, more: Partial<MethodState<StorageUsage>> = {}): MethodState<StorageUsage> =>
  ({ data, error: undefined, loading: !data, refetch: vi.fn(), ...more })

async function draw(usage: MethodState<StorageUsage>, run: (id: string, params: Record<string, unknown>) => Promise<unknown> = vi.fn(async () => ({}))) {
  container ??= document.body.appendChild(document.createElement('div'))
  root ??= createRoot(container)
  await act(async () => root!.render(h(StorageCard, { usage, connected: true, run })))
}
const rows = () => [...container.querySelectorAll('.storage__row')].map((r) => r.textContent)
const button = (row: number, label: string) => [...container.querySelectorAll('.storage__row')[row]!.querySelectorAll('button')].find((b) => b.textContent === label)!

it('reads sizes as people do', () => {
  expect([bytes(0), bytes(812 * 1024), bytes(4.2 * MB), bytes(497 * MB), bytes(1.3 * 1024 * MB)]).toEqual(['0 B', '812 KB', '4.2 MB', '497 MB', '1.3 GB'])
})

it('has its rows before anything is measured, and the numbers in them once it is', async () => {
  await draw(state(undefined))
  expect(rows()).toHaveLength(5)
  expect(rows()[0]).toContain('Measuring…')
  await draw(state(USAGE))
  expect(rows()).toHaveLength(7)
  expect(rows()[0]).toContain('2.0 GB · 400 threads, 300 archived')
  expect(rows()[1]).toContain('497 MB · 120 threads · 300 MB archived · 12 MB of no thread')
  expect(rows()[3]).toContain('210 MB of threads archived over 30 days ago, or deleted')
  expect(rows()[4]).toContain('1.3 GB · 2 in use · 2 left by archived or deleted threads')
  expect(rows()[5]).toContain('worktrees/app/clean-1300 MB · archived thread 12 · clean')
  expect(rows()[6]).toContain('3 uncommitted changes')
  // Measured again: the last numbers stay meanwhile.
  await draw(state(USAGE, { loading: true }))
  expect(rows()[0]).toContain('2.0 GB')
  expect(container.textContent).toContain('measuring again')
})

it('confirms before removing, says what it freed, and measures again', async () => {
  const usage = state(USAGE)
  const run = vi.fn(async () => ({ removed: { attachments: 40, canvas: 2 }, bytes: 210 * MB, errors: [] }))
  await draw(usage, run)
  await act(async () => button(3, 'Remove').click())
  expect(run).not.toHaveBeenCalled()
  await act(async () => button(3, 'Remove').click())
  expect(run).toHaveBeenCalledWith('storage.pruneMedia', { days: 30 })
  expect(rows()[3]).toContain('Freed 210 MB.')
  expect(usage.refetch).toHaveBeenCalled()
})

it("removes the clean leftover worktrees by path, and one with uncommitted changes only once that's confirmed", async () => {
  const run = vi.fn(async () => ({ removed: 1, bytes: 200 * MB, skipped: [], errors: [] }))
  await draw(state(USAGE), run)
  await act(async () => button(4, 'Remove 1 clean').click())
  await act(async () => button(4, 'Remove').click())
  expect(run).toHaveBeenLastCalledWith('storage.removeWorktrees', { paths: ['/home/me/.superego/worktrees/app/clean-1'] })
  await act(async () => button(6, 'Remove').click())
  await act(async () => button(6, 'Remove with its changes').click())
  expect(run).toHaveBeenLastCalledWith('storage.removeWorktrees', { paths: ['/home/me/.superego/worktrees/app/dirty-2'], dirty: true })
  expect(rows()[6]).toContain('Removed 1 worktree, freed 200 MB.')
})

it('says why a cleanup or the measure failed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await draw(state(USAGE), vi.fn(async () => { throw new Error('database is locked') }))
  await act(async () => button(0, 'Compact').click())
  expect(rows()[0]).toContain('database is locked')
  expect(console.error).toHaveBeenCalled()
  await draw(state(undefined, { loading: false, error: new Error('Unknown method storage.usage') }))
  expect(container.textContent).toContain("Couldn't measure it: Unknown method storage.usage")
})
