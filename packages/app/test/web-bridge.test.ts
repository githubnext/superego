// The browser's bridge (web-bridge.ts) against a fake WebSocket: what the daemon offers follows `features.changed`.
import { expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION } from '@superegotools/protocol'
import type { MachineEntry, SuperegoEvent } from '../src/shared/bridge.ts'

class FakeSocket {
  static OPEN = 1
  static last: FakeSocket
  readyState = 1
  onopen?: () => void
  onmessage?: (message: { data: string }) => void
  onclose?: () => void
  constructor() { FakeSocket.last = this; queueMicrotask(() => this.onopen?.()) }
  send(line: string) {
    const request = JSON.parse(line) as { id: number; method: string }
    if (request.method === 'hello') this.receive({ jsonrpc: '2.0', id: request.id, result: { version: PROTOCOL_VERSION, machine: { id: 'm1', hostname: 'box' }, features: [], extensions: [{ name: 'git' }], methods: [] } })
    if (request.method === 'machines.watch') this.receive({ jsonrpc: '2.0', id: request.id, result: { sub: 'w1', value: [{ id: 'local', label: 'box', state: 'connected' }] } })
  }
  close() { this.onclose?.() }
  receive(message: unknown) { queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(message) })) }
}

it('follows what the daemon offers as it changes', async () => {
  const storage = new Map<string, string>()
  vi.stubGlobal('location', { hash: '', hostname: 'box', host: 'box:1', protocol: 'http:', pathname: '/', search: '' })
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) })
  vi.stubGlobal('WebSocket', FakeSocket)
  const { webBridge } = await import('../src/renderer/web-bridge.ts')
  const bridge = webBridge()
  expect(bridge.ios).toBeUndefined()
  const entries: MachineEntry[] = []
  bridge.onEvent((event: SuperegoEvent) => { if (event.method === '$machines') entries.push(...(event.params as MachineEntry[])) })
  const settle = async (check: () => boolean) => { for (let i = 0; i < 50 && !check(); i++) await new Promise((r) => setTimeout(r, 0)) }
  await settle(() => entries.at(-1)?.state === 'connected')
  expect(entries.at(-1)?.extensions).toEqual([{ name: 'git' }])
  FakeSocket.last.receive({ jsonrpc: '2.0', method: 'features.changed', params: { features: [], extensions: [] } })
  await settle(() => entries.at(-1)?.extensions?.length === 0)
  expect(entries.at(-1)).toMatchObject({ state: 'connected', features: [], extensions: [] })
  expect((await bridge.machines())[0]?.extensions).toEqual([])
  vi.unstubAllGlobals()
})

it("asks the daemon serving it for the other machines' UI it lets run, and hears its changes", async () => {
  vi.resetModules()
  const storage = new Map<string, string>()
  vi.stubGlobal('location', { hash: '', hostname: 'box', host: 'box:1', protocol: 'http:', pathname: '/', search: '' })
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) })
  const sent: { method: string; params: unknown }[] = []
  const ui = { machine: 'mac', profile: { scope: 'user', name: 'board', dir: '/x/board', extension: true }, hash: 'h1', files: [] }
  vi.stubGlobal('WebSocket', class extends FakeSocket {
    override send(line: string) {
      const request = JSON.parse(line) as { id: number; method: string; params: unknown }
      if (!/^web\.(ui|allowUi|declineUi|revokeUi)$/.test(request.method)) return super.send(line)
      sent.push({ method: request.method, params: request.params })
      this.receive({ jsonrpc: '2.0', id: request.id, result: request.method === 'web.ui' ? { allowed: [], declined: [] } : null })
    }
  })
  const { webBridge } = await import('../src/renderer/web-bridge.ts')
  const bridge = webBridge()
  const told: SuperegoEvent[] = []
  bridge.onEvent((event) => { if (event.machine === 'app') told.push(event) })
  expect(await bridge.call('app', 'profileUi.allowed', {})).toEqual([])
  // Only the source's own fields: not what the window knows of it besides (a pending UI's `declined`).
  expect(await bridge.call('app', 'profile.allowUi', { ...ui, declined: true })).toBeNull()
  expect(await bridge.call('app', 'profile.revokeUi', { machine: 'mac', dir: '/x/board' })).toBeNull()
  expect(sent).toEqual([
    { method: 'web.ui', params: {} }, { method: 'web.allowUi', params: ui }, { method: 'web.revokeUi', params: { machine: 'mac', dir: '/x/board' } },
  ])
  FakeSocket.last.receive({ jsonrpc: '2.0', method: 'web.uiChanged', params: { allowed: [{ ...ui, at: 1 }], declined: [] } })
  for (let i = 0; i < 50 && told.length < 2; i++) await new Promise((r) => setTimeout(r, 0))
  expect(told).toEqual([
    { machine: 'app', method: 'profileUi.allowed', params: [{ ...ui, at: 1 }] }, { machine: 'app', method: 'profileUi.declined', params: [] },
  ])
  vi.unstubAllGlobals()
})

it('pairs with the ticket in the address, after taking it out of the address, then connects by cookie alone', async () => {
  vi.resetModules()
  const storage = new Map<string, string>()
  const location = { hash: '#pair=tick', hostname: 'box', host: 'box:1', protocol: 'http:', pathname: '/', search: '' }
  const steps: string[] = []
  vi.stubGlobal('location', location)
  vi.stubGlobal('history', { replaceState: (_s: unknown, _t: string, url: string) => { steps.push(`replace ${url}`); location.hash = '' } })
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) })
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    steps.push(`${init?.method ?? 'GET'} ${url}${init?.body ? ` ${init.body}` : ''} (hash ${JSON.stringify(location.hash)})`)
    return { ok: url === '/pair', status: url === '/pair' ? 200 : 401 }
  })
  const sockets: string[] = []
  vi.stubGlobal('WebSocket', class extends FakeSocket { constructor(url: string) { super(); sockets.push(url) } })
  const { webBridge } = await import('../src/renderer/web-bridge.ts')
  const bridge = webBridge()
  const entries: MachineEntry[] = []
  bridge.onEvent((event: SuperegoEvent) => { if (event.method === '$machines') entries.push(...(event.params as MachineEntry[])) })
  for (let i = 0; i < 50 && entries.at(-1)?.state !== 'connected'; i++) await new Promise((r) => setTimeout(r, 0))
  expect(steps).toEqual(['replace /', 'GET /rpc (hash "")', 'POST /pair {"ticket":"tick"} (hash "")'])
  expect(sockets).toEqual(['ws://box:1/rpc'])
  vi.unstubAllGlobals()
})

it.each(['hello', 'machines.watch', 'version_mismatch', 'wrong generation'])('closes a failed handshake: %s', async (failure) => {
  vi.useFakeTimers()
  vi.stubGlobal('location', { hash: '', hostname: 'box', host: 'box', protocol: 'https:' })
  vi.stubGlobal('localStorage', { getItem: () => null })
  const mismatch = failure === 'version_mismatch' || failure === 'wrong generation'
  const kind = mismatch ? 'version_mismatch' : 'busy'
  const sockets: FakeSocket[] = []
  vi.stubGlobal('WebSocket', class extends FakeSocket {
    constructor() { super(); sockets.push(this) }
    override close() { this.readyState = 3; super.close() }
    override send(line: string) {
      const { id, method } = JSON.parse(line)
      if (sockets.length > 1 || method !== (mismatch ? 'hello' : failure)) return super.send(line)
      if (failure === 'wrong generation') return this.receive({ jsonrpc: '2.0', id, result: { version: PROTOCOL_VERSION + 1, machine: { hostname: 'box' } } })
      this.receive({ jsonrpc: '2.0', id, error: { code: -32000, message: failure, data: { kind } } })
    }
  })
  try {
    const { webBridge } = await import('../src/renderer/web-bridge.ts')
    const bridge = webBridge()
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets[0]?.readyState).toBe(3)
    expect((await bridge.machines())[0]).toMatchObject({ state: 'disconnected', errorKind: kind, error: mismatch ? expect.stringMatching(/reload/i) : failure })
    await vi.advanceTimersByTimeAsync(2000)
    expect(sockets).toHaveLength(mismatch ? 1 : 2)
    if (!mismatch) {
      const [entry] = await bridge.machines()
      expect(entry?.state).toBe('connected')
      expect(entry?.error).toBeUndefined()
    }
  } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
})

it('keeps web RPC and exposes only the iPhone handler’s versioned operations', async () => {
  vi.useFakeTimers()
  const postMessage = vi.fn().mockResolvedValueOnce(['externalLinks']).mockResolvedValueOnce([1]).mockRejectedValueOnce(new Error('Rejected'))
  vi.stubGlobal('webkit', { messageHandlers: { superegoIOS: { postMessage } } })
  vi.stubGlobal('location', { hash: '', hostname: 'box', host: 'box', protocol: 'https:' })
  vi.stubGlobal('localStorage', { getItem: () => null })
  vi.stubGlobal('WebSocket', FakeSocket)
  try {
    const { webBridge } = await import('../src/renderer/web-bridge.ts')
    const bridge = webBridge()
    await vi.advanceTimersByTimeAsync(0)
    expect(bridge.web).toBe(true)
    expect((await bridge.machines())[0]?.state).toBe('connected')
    expect(postMessage).not.toHaveBeenCalled()
    expect(await bridge.ios?.capabilities()).toEqual(['externalLinks'])
    expect(postMessage.mock.calls).toEqual([[{ v: 1, op: 'capabilities' }]])
    await expect(bridge.ios?.capabilities()).rejects.toThrow('Invalid iOS capabilities')
    await expect(bridge.ios?.capabilities()).rejects.toThrow('Rejected')
  } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
})

it('forwards iOS dictation operations and CustomEvent notifications', async () => {
  vi.resetModules()
  vi.useFakeTimers()
  const postMessage = vi.fn()
    .mockResolvedValueOnce({ ready: false, downloading: true, progress: 0.4 })
    .mockResolvedValueOnce({ ready: true })
    .mockResolvedValueOnce({ started: true })
    .mockResolvedValueOnce({ text: 'hello workbox', duration: 1.8 })
    .mockResolvedValueOnce({ cancelled: true })
    .mockResolvedValueOnce({ bad: true })
  const listeners = new Map<string, Set<EventListener>>()
  vi.stubGlobal('webkit', { messageHandlers: { superegoIOS: { postMessage } } })
  vi.stubGlobal('addEventListener', (type: string, fn: EventListener) => {
    let set = listeners.get(type); if (!set) listeners.set(type, set = new Set()); set.add(fn)
  })
  vi.stubGlobal('removeEventListener', (type: string, fn: EventListener) => { listeners.get(type)?.delete(fn) })
  vi.stubGlobal('location', { hash: '', hostname: 'box', host: 'box', protocol: 'https:' })
  vi.stubGlobal('localStorage', { getItem: () => null })
  vi.stubGlobal('WebSocket', FakeSocket)
  try {
    const { webBridge } = await import('../src/renderer/web-bridge.ts')
    const bridge = webBridge()
    await vi.advanceTimersByTimeAsync(0)
    const dictation = bridge.ios!.dictation!
    expect(await dictation.status()).toEqual({ ready: false, downloading: true, progress: 0.4 })
    expect(await dictation.prepare()).toEqual({ ready: true })
    expect(await dictation.start()).toEqual({ started: true })
    expect(await dictation.stop()).toEqual({ text: 'hello workbox', duration: 1.8 })
    expect(await dictation.cancel()).toEqual({ cancelled: true })
    await expect(dictation.status()).rejects.toThrow('Invalid iOS dictation status')
    expect(postMessage.mock.calls).toEqual([
      [{ v: 1, op: 'dictation.status' }],
      [{ v: 1, op: 'dictation.prepare' }],
      [{ v: 1, op: 'dictation.start' }],
      [{ v: 1, op: 'dictation.stop' }],
      [{ v: 1, op: 'dictation.cancel' }],
      [{ v: 1, op: 'dictation.status' }],
    ])

    const seen: unknown[] = []
    const off = dictation.onEvent((event) => seen.push(event))
    const emit = (detail: unknown) => { for (const fn of listeners.get('superego-ios-dictation') ?? []) fn({ detail } as CustomEvent) }
    emit({ type: 'level', level: 0.7, duration: 2.1 })
    emit({ type: 'download', progress: 0.5 })
    emit({ type: 'stopped', reason: 'Interrupted' })
    emit({ type: 'error', message: 'Mic denied' })
    emit({ type: 'unknown', foo: 1 })
    off()
    emit({ type: 'level', level: 0.9, duration: 3.0 })
    expect(seen).toEqual([
      { type: 'level', level: 0.7, duration: 2.1 },
      { type: 'download', progress: 0.5 },
      { type: 'stopped', reason: 'Interrupted' },
      { type: 'error', message: 'Mic denied' },
    ])
  } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
})

it('opens a channel to another machine through the daemon serving the page, where it carries them', async () => {
  vi.resetModules()
  vi.stubGlobal('location', { hash: '', hostname: 'box', host: 'box:1', protocol: 'http:', pathname: '/', search: '' })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  const opened: any[] = []
  let features = ['away']
  vi.stubGlobal('WebSocket', class extends FakeSocket {
    override send(line: string) {
      const request = JSON.parse(line) as { id: number; method: string; params: any }
      if (request.method === 'hello') return this.receive({ jsonrpc: '2.0', id: request.id, result: { version: PROTOCOL_VERSION, machine: { id: 'm1', hostname: 'box' }, features, extensions: [], methods: [] } })
      if (request.method === 'machines.watch') return this.receive({ jsonrpc: '2.0', id: request.id, result: { sub: 'w1', value: [{ id: 'local', label: 'box', state: 'connected' }, { id: 'vm', label: 'vm', state: 'connected' }] } })
      if (request.method !== 'ch.open') return super.send(line)
      opened.push(request.params)
      this.receive({ jsonrpc: '2.0', id: request.id, result: { window: 1024 } })
    }
  })
  const { webBridge } = await import('../src/renderer/web-bridge.ts')
  const bridge = webBridge()
  await vi.waitFor(async () => expect((await bridge.machines()).map((m) => m.id)).toEqual(['local', 'vm']))
  await bridge.channel!('vm', 'terminal.attach', { pane: 'p1' })
  await bridge.channel!('local', 'terminal.attach', { pane: 'p2' })
  expect(opened.map(({ kind, params }) => ({ kind, params }))).toEqual([
    { kind: 'relay', params: { machine: 'vm', kind: 'terminal.attach', params: { pane: 'p1' } } }, { kind: 'terminal.attach', params: { pane: 'p2' } },
  ])
  // One that can't yet says so; one that isn't there isn't asked for.
  await expect(bridge.channel!('gone', 'terminal.attach', {})).rejects.toMatchObject({ kind: 'not_found' })
  FakeSocket.last.receive({ jsonrpc: '2.0', method: 'features.changed', params: { features: features = [], extensions: [] } })
  await vi.waitFor(async () => expect((await bridge.machines())[0]?.features).toEqual([]))
  await expect(bridge.channel!('vm', 'terminal.attach', {})).rejects.toMatchObject({ kind: 'unsupported' })
  expect(opened).toHaveLength(2)
  vi.unstubAllGlobals()
})
