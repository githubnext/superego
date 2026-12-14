// The windows' IPC in the main process: a protocol channel held for the page that opened it, and given up when that
// page is gone; and subscription notifications routed only to the window that opened the subscription.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcError } from '@superegotools/protocol'
import type { CallResult } from '../src/shared/bridge.ts'

const handlers = new Map<string, (event: unknown, ...args: never[]) => unknown>()
const listeners = new Map<string, (event: unknown, ...args: never[]) => void>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, handler: (event: unknown, ...args: never[]) => unknown) => handlers.set(name, handler),
    on: (name: string, listener: (event: unknown, ...args: never[]) => void) => listeners.set(name, listener),
  },
}))
const { AppWindow } = await import('../src/main/app-windows.ts')
const { createSubRouter, serveIpc, toCallResult } = await import('../src/main/ipc.ts')
const { isMainSubNotification } = await import('../src/main/machines.ts')
const { CHANNEL } = await import('../src/shared/bridge.ts')

/** A channel on a machine's link, opened once `open()` is called. */
function fakeLink() {
  let open!: () => void
  let end!: () => void
  let nextSub = 0
  const channel = { abort: vi.fn(), end: vi.fn(), onData: vi.fn(), write: vi.fn(), ended: new Promise<void>((resolve) => { end = resolve }) }
  const opening = new Promise<void>((resolve) => { open = resolve })
  const calls: { method: string; params: unknown }[] = []
  const link = {
    channel: vi.fn(async () => { await opening; return channel }),
    call: vi.fn(async (method: string, params: unknown) => {
      calls.push({ method, params })
      if (method.endsWith('.watch')) return { sub: `s${++nextSub}`, value: [] }
      return null
    }),
  }
  return { link, channel, calls, open: () => open(), end: () => end() }
}

let sent: unknown[]
let sent2: unknown[]
let window: InstanceType<typeof AppWindow>
let window2: InstanceType<typeof AppWindow>
let link: ReturnType<typeof fakeLink>
let subs: ReturnType<typeof createSubRouter>
beforeEach(() => {
  handlers.clear()
  listeners.clear()
  sent = []
  sent2 = []
  const contents = { isDestroyed: () => false, send: (_channel: string, message: unknown) => sent.push(message) }
  const contents2 = { isDestroyed: () => false, send: (_channel: string, message: unknown) => sent2.push(message) }
  window = new AppWindow('w1', { webContents: contents } as never, () => ({}) as never)
  window2 = new AppWindow('w2', { webContents: contents2 } as never, () => ({}) as never)
  link = fakeLink()
  const linkOf = (machine: string) => machine === 'local' ? link.link as never : undefined
  subs = createSubRouter(linkOf)
  serveIpc({
    machines: () => [], linkOf,
    windowOf: (of) => of === window.contents ? window : of === window2.contents ? window2 : undefined,
    callApp: async () => null, forwardUrl: async (_machine, url) => url, subs,
  })
})
const open = () => handlers.get(CHANNEL.open)!({ sender: window.contents }, ...['local', 'terminal', {}] as never[]) as Promise<CallResult>
const call = (win: InstanceType<typeof AppWindow>, machine: string, method: string, params: unknown = {}) =>
  handlers.get(CHANNEL.call)!({ sender: win.contents }, ...[machine, method, params] as never[]) as Promise<CallResult>

describe('a window\'s channels', () => {
  it('holds one for its page until it ends, then tells the page', async () => {
    const opening = open()
    link.open()
    const result = await opening
    expect(result.ok).toBe(true)
    const id = (result as { result: string }).result
    expect(window.channels.has(id)).toBe(true)
    listeners.get(CHANNEL.start)!({ sender: window.contents }, ...[id] as never[])
    expect(link.channel.onData).toHaveBeenCalledOnce()
    link.end()
    await vi.waitFor(() => expect(window.channels.has(id)).toBe(false))
    expect(link.channel.end).toHaveBeenCalled()
    expect(sent).toEqual([{ id, closed: true }])
  })

  it('aborts one that opens after its page went, and says the window is unknown', async () => {
    const opening = open()
    window.pageLoaded()
    link.open()
    expect(await opening).toEqual({ ok: false, error: { kind: 'unknown_window', message: 'The page that opened it is gone' } })
    expect(link.channel.abort).toHaveBeenCalled()
    expect(window.channels.size).toBe(0)
  })

  it('aborts every one as the page loads again', async () => {
    const opening = open()
    link.open()
    await opening
    window.pageLoaded()
    expect(link.channel.abort).toHaveBeenCalledWith('The page loaded again')
  })
})

describe('subscription routing', () => {
  it('routes subscription notifications only to the owning window', async () => {
    const r1 = await call(window, 'local', 'thread.watch', { id: 't1' }) as { ok: true; result: { sub: string } }
    const r2 = await call(window2, 'local', 'threads.watch', {}) as { ok: true; result: { sub: string } }
    expect(subs.route('local', 'watch.ops', { sub: r1.result.sub, ops: [['r', {}]] })).toBe(true)
    expect(subs.route('local', 'threads.changed', { sub: r2.result.sub, value: [] })).toBe(true)
    expect(sent).toEqual([{ machine: 'local', method: 'watch.ops', params: { sub: r1.result.sub, ops: [['r', {}]] } }])
    expect(sent2).toEqual([{ machine: 'local', method: 'threads.changed', params: { sub: r2.result.sub, value: [] } }])
  })

  it('does not route global events or unowned subs', () => {
    expect(subs.route('local', 'features.changed', { features: [], extensions: [] })).toBe(false)
    expect(subs.route('local', 'threads.changed', { sub: 'main-sub', value: [] })).toBe(false)
    expect(sent).toEqual([])
    expect(sent2).toEqual([])
  })

  it('cleans up ownership on unwatch, watch.end, and window reload/close', async () => {
    const r1 = await call(window, 'local', 'value.watch', { key: 'a' }) as { ok: true; result: { sub: string } }
    const r2 = await call(window, 'local', 'file.watch', { path: 'x' }) as { ok: true; result: { sub: string } }
    const r3 = await call(window, 'local', 'thread.watch', { id: 't1' }) as { ok: true; result: { sub: string } }

    // Explicit unwatch drops ownership.
    await call(window, 'local', 'unwatch', { sub: r1.result.sub })
    expect(subs.route('local', 'value.changed', { sub: r1.result.sub, key: 'a', value: 1 })).toBe(false)

    // watch.end delivers once, then drops ownership.
    expect(subs.route('local', 'watch.end', { sub: r2.result.sub, reason: 'done' })).toBe(true)
    expect(subs.route('local', 'file.changed', { sub: r2.result.sub, content: 'hi' })).toBe(false)

    // Window reload/close unwatches remaining subs on the daemon and drops ownership.
    window.pageLoaded('The window closed')
    expect(link.calls).toContainEqual({ method: 'unwatch', params: { sub: r3.result.sub } })
    expect(subs.route('local', 'watch.ops', { sub: r3.result.sub, ops: [] })).toBe(false)
  })

  it('forgets subs when a machine disconnects without sending unwatch', async () => {
    const r1 = await call(window, 'local', 'thread.watch', { id: 't1' }) as { ok: true; result: { sub: string } }
    subs.forgetMachine('local')
    expect(subs.route('local', 'watch.ops', { sub: r1.result.sub, ops: [] })).toBe(false)
    const unwatchesBefore = link.calls.filter((c) => c.method === 'unwatch').length
    window.pageLoaded()
    expect(link.calls.filter((c) => c.method === 'unwatch').length).toBe(unwatchesBefore)
  })

  it('consumes main-process-only threads.watch and rejected value.watch notifications without forwarding to windows', () => {
    const watchSubs = new Map([['local', 'main-threads-sub']])
    const rejectedSubs = new Map([['local', 'main-rejected-sub']])
    expect(isMainSubNotification('local', 'threads.changed', { sub: 'main-threads-sub', value: [] }, watchSubs, rejectedSubs)).toBe('threads')
    expect(isMainSubNotification('local', 'value.changed', { sub: 'main-rejected-sub', value: [] }, watchSubs, rejectedSubs)).toBe('rejected')
    // A renderer's sub is not consumed by main.
    expect(isMainSubNotification('local', 'threads.changed', { sub: 'win-sub', value: [] }, watchSubs, rejectedSubs)).toBe(false)
    // watch.end for a main sub consumes and cleans up.
    expect(isMainSubNotification('local', 'watch.end', { sub: 'main-threads-sub', reason: 'closed' }, watchSubs, rejectedSubs)).toBe('end')
    expect(watchSubs.has('local')).toBe(false)
    expect(isMainSubNotification('local', 'threads.changed', { sub: 'main-threads-sub', value: [] }, watchSubs, rejectedSubs)).toBe(false)
  })
})

it('keeps the denied project revision across IPC', () => {
  const data = { dir: '/work/.superego/profiles/default', hash: 'one' }
  expect(toCallResult(new RpcError('profile_not_allowed', 'changed', { data }))).toMatchObject({ error: { data } })
})
