// @vitest-environment happy-dom
// Settings → Remote & Access → Connected: initial list shows at once, short-lived connections (CLI polls) don't flash in
// and bounce the layout below, longer-lived arrivals appear once settled, updates/removals of already-shown clients
// apply immediately, and switching target machines resets settled state cleanly.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ClientInfo } from '@superegotools/protocol'
import { CLIENT_SETTLE_MS, ConnectedClientsCard, useSettledClients } from '../src/renderer/connected.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLElement

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  container?.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const now = 1_700_000_000_000
const client = (id: string, label: string, more: Partial<ClientInfo> = {}): ClientInfo => ({
  id, kind: 'superego-app', label, connectedAt: now - 60_000, activeAt: now - 5_000, via: 'socket', ...more,
})

function Harness({ list, target, error }: { list: ClientInfo[] | undefined; target: string; error?: Error }) {
  const settled = useSettledClients(list, target)
  return h(ConnectedClientsCard, { list: settled, error })
}

async function draw(list: ClientInfo[] | undefined, target = 'local', error?: Error) {
  container ??= document.body.appendChild(document.createElement('div'))
  root ??= createRoot(container)
  await act(async () => root!.render(h(Harness, { list, target, error })))
}

const rows = () => [...container.querySelectorAll('.profile-row')].map((r) => r.textContent ?? '')

it('renders the initial client list immediately without waiting for the settle window', async () => {
  await draw(undefined)
  expect(container.textContent).toContain('Loading…')

  await draw([client('app-1', 'Superego Mac'), client('web-1', 'Safari', { kind: 'web', via: 'web' })])
  expect(rows()).toHaveLength(2)
  expect(rows()[0]).toContain('Superego Mac')
  expect(rows()[1]).toContain('Safari')
})

it('never renders a transient client that connects and disconnects within the settle window', async () => {
  const app = client('app-1', 'Superego Mac')
  const cli = client('cli-1', 'superego status', { kind: 'superego-cli' })

  await draw([app])
  expect(rows()).toHaveLength(1)

  // Ephemeral CLI connects.
  await draw([app, cli])
  expect(rows()).toHaveLength(1)
  expect(container.textContent).not.toContain('superego status')

  // 20ms later it disconnects.
  await act(async () => { vi.advanceTimersByTime(20) })
  await draw([app])
  expect(rows()).toHaveLength(1)

  // Advancing past CLIENT_SETTLE_MS does not retroactively show it or leave stray timers.
  await act(async () => { vi.advanceTimersByTime(CLIENT_SETTLE_MS + 100) })
  expect(rows()).toHaveLength(1)
  expect(container.textContent).not.toContain('superego status')
})

it('shows a newly connected client once it stays connected past the settle window', async () => {
  const app = client('app-1', 'Superego Mac')
  const web = client('web-1', 'Paired Safari', { kind: 'web', via: 'web' })

  await draw([app])
  await draw([app, web])
  expect(rows()).toHaveLength(1)

  // Just before the settle window expires, still hidden.
  await act(async () => { vi.advanceTimersByTime(CLIENT_SETTLE_MS - 1) })
  expect(rows()).toHaveLength(1)

  // Once settled, it appears.
  await act(async () => { vi.advanceTimersByTime(1) })
  expect(rows()).toHaveLength(2)
  expect(rows()[1]).toContain('Paired Safari')
})

it('applies updates and removals of already-shown clients immediately', async () => {
  const app = client('app-1', 'Superego Mac')
  const web = client('web-1', 'Safari', { kind: 'web', via: 'web' })

  await draw([app, web])
  expect(rows()).toHaveLength(2)

  // Label update applies immediately.
  await draw([app, { ...web, label: 'Safari (iPhone)' }])
  expect(rows()[1]).toContain('Safari (iPhone)')

  // Removal applies immediately.
  await draw([app])
  expect(rows()).toHaveLength(1)
  expect(container.textContent).not.toContain('Safari')
})

it('resets settled state when the target machine changes and cleans up timers on unmount', async () => {
  const localApp = client('local-app', 'Local App')
  const pendingCli = client('cli-1', 'Short CLI', { kind: 'superego-cli' })
  const remoteApp = client('remote-app', 'Workbox App')

  await draw([localApp], 'local')
  await draw([localApp, pendingCli], 'local')
  expect(rows()).toHaveLength(1)

  // Switch to another machine whose initial list is already loaded: renders immediately.
  await draw([remoteApp], 'workbox')
  expect(rows()).toHaveLength(1)
  expect(rows()[0]).toContain('Workbox App')

  // Switch back to a machine with undefined -> loaded: renders immediately once loaded.
  await draw(undefined, 'other')
  expect(container.textContent).toContain('Loading…')
  await draw([client('other-1', 'Other App')], 'other')
  expect(rows()).toHaveLength(1)
  expect(rows()[0]).toContain('Other App')

  // Start a pending timer, then unmount before it fires: no errors or updates after unmount.
  await draw([client('other-1', 'Other App'), client('other-2', 'Pending')], 'other')
  await act(async () => root?.unmount())
  root = undefined
  await act(async () => { vi.advanceTimersByTime(CLIENT_SETTLE_MS + 100) })
})

it('keeps existing ids shown on reconnect and settles brand-new ids', async () => {
  const app = client('app-1', 'Superego Mac')
  const cli = client('cli-1', 'New CLI', { kind: 'superego-cli' })

  await draw([app], 'local')
  expect(rows()).toHaveLength(1)

  // Same target delivers a fresh snapshot containing the existing id and a brand-new id.
  await draw([{ ...app, activeAt: now }, cli], 'local')
  expect(rows()).toHaveLength(1)
  expect(rows()[0]).toContain('Superego Mac')

  await act(async () => { vi.advanceTimersByTime(CLIENT_SETTLE_MS) })
  expect(rows()).toHaveLength(2)
  expect(rows()[1]).toContain('New CLI')
})
