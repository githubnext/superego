import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { RpcError, RpcPeer } from '@superegotools/protocol'
import type { Transport } from '@superegotools/client'
import { Link } from '@superegotools/client'
import { openVia } from '../src/transports.ts'

const states = (open: () => Promise<Transport>) => {
  const seen: string[] = []
  const link = new Link({ id: 'box', label: 'Box', open, onEvent: (method, params) => { if (method === '$connection') seen.push((params as { state: string }).state) } })
  return { link, seen }
}

describe('a link whose ssh needs a login', () => {
  it('is in the needs-login state, not an error, and stops trying until asked', async () => {
    let opens = 0
    const { link, seen } = states(async () => {
      opens++
      throw new RpcError('needs_login', 'ssh needs you to log in')
    })
    link.start()
    await new Promise((resolve) => setTimeout(resolve, 1500))
    link.stop()
    expect(opens).toBe(1)
    expect(link.state).toBe('needs-login')
    expect(link.entry()).toMatchObject({ state: 'needs-login', errorKind: 'needs_login', error: 'ssh needs you to log in' })
    expect(seen).toEqual(['connecting', 'needs-login'])
  })

  it('gives a host key problem a state of its own, with ssh\'s message', async () => {
    let opens = 0
    const { link } = states(async () => { opens++; throw new RpcError('host_key_changed', 'The host key changed') })
    link.start()
    await new Promise((resolve) => setTimeout(resolve, 1200))
    link.stop()
    expect(opens).toBe(1)
    expect(link.entry()).toMatchObject({ state: 'host-key', error: 'The host key changed', errorKind: 'host_key_changed' })
  })

  it('still retries an unreachable machine', async () => {
    let opens = 0
    const { link } = states(async () => { opens++; throw new RpcError('unreachable', 'no route') })
    link.start()
    await vi.waitFor(() => expect(opens).toBeGreaterThan(1), { timeout: 5_000 })
    link.stop()
  })

  it('carries what hello says about the daemon surviving a logout', async () => {
    const peer = new RpcPeer(() => {})
    const transport: Transport = { peer, closed: new Promise(() => {}), close: () => {} }
    peer.call = (async () => ({ version: 2, features: [], methods: [], extensions: [], api: '2.1.0', client: 'c1', machine: { id: 'm', hostname: 'h', platform: 'linux', pid: 1, dataDir: '/', build: 'b', keepsRunning: { service: null, afterLogout: false } } })) as typeof peer.call
    const { link } = states(async () => transport)
    link.start()
    await vi.waitFor(() => expect(link.state).toBe('connected'))
    link.stop()
    expect(link.entry()).toMatchObject({ state: 'connected', keepsRunning: { service: null, afterLogout: false } })
  })
})

describe('a link waiting on a Tailscale SSH check', () => {
  const helloAnswer = { version: 2, features: [], methods: [], extensions: [], api: '2.1.0', client: 'c1', machine: { id: 'm', hostname: 'workbox', platform: 'linux', pid: 1, dataDir: '/', build: 'b', keepsRunning: { service: 'systemd' as const, afterLogout: true } } }

  it('surfaces authUrl in needs-login, keeps ssh alive past helloTimeout, and connects once hello answers', async () => {
    let fireAuth!: (url: string) => void
    let answerHello!: (value: typeof helloAnswer) => void
    let closed = false
    const seen: { state: string; errorKind?: string; authUrl?: string }[] = []
    const peer = new RpcPeer(() => true)
    peer.call = (() => new Promise<typeof helloAnswer>((resolve) => { answerHello = resolve })) as typeof peer.call
    const link = new Link({
      id: 'workbox', label: 'Workbox', helloTimeout: 80, authTimeout: 5_000,
      open: async () => ({
        peer,
        closed: new Promise(() => {}),
        close: () => { closed = true },
        onAuthUrl: (listener) => { fireAuth = listener },
      }),
      onEvent: (method, params) => { if (method === '$connection') seen.push(params as { state: string; errorKind?: string; authUrl?: string }) },
    })
    link.start()
    await vi.waitFor(() => expect(fireAuth).toBeDefined())
    fireAuth('https://login.tailscale.com/a/l3bd7b192bae8f')

    // Wait well past helloTimeout: the same transport must stay alive and keep showing the auth URL.
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(closed).toBe(false)
    expect(link.state).toBe('needs-login')
    expect(link.entry()).toMatchObject({
      state: 'needs-login',
      errorKind: 'tailscale_auth',
      authUrl: 'https://login.tailscale.com/a/l3bd7b192bae8f',
    })

    // User finishes Tailscale check in browser: hello resolves on the very same ssh connection.
    answerHello(helloAnswer)
    await vi.waitFor(() => expect(link.state).toBe('connected'))
    expect(link.entry().authUrl).toBeUndefined()
    expect(seen).toMatchObject([
      { state: 'connecting' },
      { state: 'needs-login', errorKind: 'tailscale_auth', authUrl: 'https://login.tailscale.com/a/l3bd7b192bae8f' },
      { state: 'connected' },
    ])
    link.stop()
  })

  it('clears authUrl and retries if authTimeout expires before sign-in finishes', async () => {
    let opens = 0
    let closes = 0
    const seen: { state: string; errorKind?: string; authUrl?: string }[] = []
    const link = new Link({
      id: 'workbox', label: 'Workbox', helloTimeout: 50, authTimeout: 100,
      open: async () => {
        opens++
        return {
          peer: new RpcPeer(() => true),
          closed: new Promise(() => {}),
          close: () => { closes++ },
          onAuthUrl: (listener) => { if (opens === 1) queueMicrotask(() => listener('https://login.tailscale.com/a/expired')) },
        }
      },
      onEvent: (method, params) => { if (method === '$connection') seen.push(params as { state: string; errorKind?: string; authUrl?: string }) },
    })
    link.start()
    await vi.waitFor(() => expect(opens).toBeGreaterThan(1), { timeout: 5_000 })
    link.stop()
    expect(closes).toBeGreaterThanOrEqual(1)
    expect(seen.slice(0, 3)).toMatchObject([
      { state: 'connecting' },
      { state: 'needs-login', errorKind: 'tailscale_auth', authUrl: 'https://login.tailscale.com/a/expired' },
      { state: 'disconnected', errorKind: 'timeout' },
    ])
    expect(seen[2]!.authUrl).toBeUndefined()
  })

  it('stops retrying when ssh exits with tailscale_auth before auth finishes', async () => {
    let opens = 0
    const link = new Link({
      id: 'workbox', label: 'Workbox', helloTimeout: 50, authTimeout: 5_000,
      open: async () => {
        opens++
        const peer = new RpcPeer(() => true)
        return {
          peer,
          closed: new Promise(() => {}),
          close: () => {},
          onAuthUrl: (listener) => {
            queueMicrotask(() => {
              listener('https://login.tailscale.com/a/closed')
              queueMicrotask(() => peer.close(new RpcError('tailscale_auth', 'Tailscale SSH requires an additional check.')))
            })
          },
        }
      },
      onEvent: () => {},
    })
    link.start()
    await new Promise((resolve) => setTimeout(resolve, 1000))
    link.stop()
    expect(opens).toBe(1)
    expect(link.state).toBe('needs-login')
    expect(link.entry()).toMatchObject({ state: 'needs-login', errorKind: 'tailscale_auth' })
    expect(link.entry().authUrl).toBeUndefined()
  })
})

describe('a link whose transport opens but never answers', () => {
  it('gives up on hello after a while, closes the transport and tries again', async () => {
    let opens = 0
    let closes = 0
    const seen: { state: string; errorKind?: string }[] = []
    const link = new Link({
      id: 'box', label: 'Box', helloTimeout: 100,
      open: async () => { opens++; return { peer: new RpcPeer(() => true), closed: new Promise(() => {}), close: () => { closes++ } } },
      onEvent: (method, params) => { if (method === '$connection') seen.push(params as { state: string; errorKind?: string }) },
    })
    link.start()
    await vi.waitFor(() => expect(opens).toBeGreaterThan(1), { timeout: 5_000 })
    link.stop()
    expect(closes).toBeGreaterThanOrEqual(opens - 1)
    expect(seen[1]).toMatchObject({ state: 'disconnected', errorKind: 'timeout' })
  })

  it('closes one that opens only after the link was stopped, without saying hello', async () => {
    let opened!: (transport: Transport) => void
    let closed = false
    const peer = new RpcPeer(() => true)
    const hello = vi.spyOn(peer, 'call')
    const { link, seen } = states(() => new Promise((resolve) => { opened = resolve }))
    link.start()
    await vi.waitFor(() => expect(opened).toBeDefined())
    link.stop()
    opened({ peer, closed: new Promise(() => {}), close: () => { closed = true } })
    await vi.waitFor(() => expect(closed).toBe(true))
    expect(hello).not.toHaveBeenCalled()
    expect(seen).toEqual(['connecting'])
  })
})

describe('a link to a command that takes the connection and never answers', () => {
  it('shows connecting, then the timeout, tries again, and leaves none of its processes behind', { timeout: 60_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superego-mute-'))
    const pids = join(dir, 'pids')
    const seen: { state: string; errorKind?: string }[] = []
    const started = () => { try { return readFileSync(pids, 'utf8').trim().split(/\s+/).map(Number) } catch { return [] } }
    // A shell, and a child of its own holding the pipes: closing must take both. Each writes a line once both run, and
    // the link has it only then: its wait for hello starts once it's opened, so what it closes is always running, however
    // slowly a busy machine starts them.
    const link = new Link({
      id: 'box', label: 'Box', helloTimeout: 200,
      open: async () => {
        const before = started().length
        const transport = await openVia(`sleep 300 & echo "$$ $!" >> '${pids}'; wait`)
        await vi.waitFor(() => expect(started().length).toBeGreaterThan(before), { timeout: 30_000, interval: 20 })
        return transport
      },
      onEvent: (method, params) => { if (method === '$connection') seen.push(params as { state: string; errorKind?: string }) },
    })
    link.start()
    // Given up on, and tried again: each shell with its child running before it was closed.
    await vi.waitFor(() => { expect(seen.length).toBeGreaterThanOrEqual(3); expect(started().length).toBeGreaterThanOrEqual(2) }, { timeout: 45_000 })
    link.stop()
    expect(seen.slice(0, 3)).toMatchObject([{ state: 'connecting' }, { state: 'disconnected', errorKind: 'timeout' }, { state: 'connecting' }])
    const alive = () => started().filter((pid) => { try { process.kill(pid, 0); return true } catch { return false } })
    await vi.waitFor(() => expect(alive()).toEqual([]), { timeout: 5_000 })
    rmSync(dir, { recursive: true, force: true })
  })
})
