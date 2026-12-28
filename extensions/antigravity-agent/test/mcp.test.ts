// Local per-thread MCP stdio transport: real stdio bridge process, per-turn scoping, reuse across turns,
// concurrency, cancellation (turn abort, MCP notifications/cancelled, bridge disconnect), revocation, and
// end-to-end execution through fake-agy on both session/new and session/resume.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defineDaemonExtension } from '@superegotools/daemon'
import { testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import { AgyProcess, AgyProcesses, type SessionUpdate } from '../src/acp.ts'
import { BRIDGE_SCRIPT, MCP_SERVER_NAME, ThreadMcpTransport, type McpToolCallContext, type McpToolDefinition, type McpToolProvider } from '../src/mcp.ts'
import { turnTask } from '../src/turn.ts'
import { fakeAgy, type FakeAgy } from './fake.ts'

type StdioBridgeClient = {
  child: ChildProcessWithoutNullStreams
  request(method: string, params?: unknown): { id: number; promise: Promise<any> }
  notify(method: string, params?: unknown): void
  close(): Promise<void>
}

function connectBridge(transport: ThreadMcpTransport): StdioBridgeClient {
  const cfg = transport.serverConfig
  const env = { ...process.env }
  for (const entry of cfg.env) env[entry.name] = entry.value
  const child = spawn(cfg.command, cfg.args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
  child.stdout.setEncoding('utf8')
  let nextId = 0
  let buf = ''
  const pending = new Map<number, { resolve(v: any): void; reject(e: Error): void }>()
  const write = (msg: object) => { if (!child.stdin.destroyed) child.stdin.write(`${JSON.stringify(msg)}\n`) }
  child.stdout.on('data', (chunk: string) => {
    buf += chunk
    let at: number
    while ((at = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, at).trim()
      buf = buf.slice(at + 1)
      if (!line) continue
      const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: { code: number; message: string } }
      if (typeof msg.id === 'number' && pending.has(msg.id)) {
        const p = pending.get(msg.id)!
        pending.delete(msg.id)
        if (msg.error) p.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }))
        else p.resolve(msg.result)
      }
    }
  })
  const done = new Promise<void>((resolve) => { child.once('close', () => resolve()) })
  return {
    child,
    request(method, params = {}) {
      const id = ++nextId
      const promise = new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        write({ jsonrpc: '2.0', id, method, params })
      })
      return { id, promise }
    },
    notify(method, params = {}) { write({ jsonrpc: '2.0', method, params }) },
    async close() {
      child.stdin.end()
      await done
    },
  }
}

let transports: ThreadMcpTransport[] = []
let bridges: StdioBridgeClient[] = []
let fake: FakeAgy | undefined
let processes: AgyProcesses | undefined
let daemon: TestDaemon | undefined
let workDir: string | undefined

afterEach(async () => {
  await daemon?.close()
  daemon = undefined
  await processes?.closeAll()
  processes = undefined
  for (const b of bridges) await b.close().catch(() => {})
  bridges = []
  for (const t of transports) await t.close().catch(() => {})
  transports = []
  fake?.remove()
  fake = undefined
  if (workDir) { rmSync(workDir, { recursive: true, force: true }); workDir = undefined }
})

const startTransport = async (thread = 'thread-1') => {
  const t = await ThreadMcpTransport.start({ thread, version: '0.2.0' })
  transports.push(t)
  return t
}

const openBridge = (t: ThreadMcpTransport) => {
  const b = connectBridge(t)
  bridges.push(b)
  return b
}

describe('ThreadMcpTransport', () => {
  it('speaks MCP over the stdio bridge with ELECTRON_RUN_AS_NODE=1 and reuses cleanly across turns', async () => {
    const transport = await startTransport('t-reuse')
    const cfg = transport.serverConfig
    expect(cfg.name).toBe(MCP_SERVER_NAME)
    expect(cfg.command).toBe(process.execPath)
    expect(cfg.env).toEqual(expect.arrayContaining([{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }]))
    // Bearer token is passed via env, never in argv.
    expect(cfg.args.join(' ')).not.toContain(cfg.env.find((e) => e.name === 'SUPEREGO_MCP_TOKEN')!.value)

    const bridge = openBridge(transport)
    const init = await bridge.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } }).promise
    expect(init).toEqual({
      protocolVersion: '2025-11-25',
      capabilities: { tools: {} },
      serverInfo: { name: MCP_SERVER_NAME, version: '0.2.0' },
    })
    bridge.notify('notifications/initialized', {})
    // Unknown method returns -32601 (e.g. server/discover probe).
    await expect(bridge.request('server/discover', {}).promise).rejects.toMatchObject({ code: -32601 })

    // No active turn: tools/list is empty and tools/call is rejected without calling any handler.
    expect(await bridge.request('tools/list').promise).toEqual({ tools: [] })
    await expect(bridge.request('tools/call', { name: 'alpha', arguments: {} }).promise).rejects.toThrow(/No active turn/)

    // Turn 1
    const toolA: McpToolDefinition = { name: 'alpha', description: 'Turn 1 tool', inputSchema: { type: 'object', properties: { x: { type: 'number' } } } }
    const turn1 = transport.bindTurn({
      list: () => [toolA],
      call: async (name, args, ctx) => ({ content: [{ type: 'text', text: `${ctx.thread}:${name}:${args.x}` }] }),
    })
    expect(await bridge.request('tools/list').promise).toEqual({ tools: [toolA] })
    expect(await bridge.request('tools/call', { name: 'alpha', arguments: { x: 7 } }).promise).toEqual({
      content: [{ type: 'text', text: 't-reuse:alpha:7' }],
    })
    turn1.unbind()

    // Between turns: calls rejected again.
    await expect(bridge.request('tools/call', { name: 'alpha', arguments: { x: 8 } }).promise).rejects.toThrow(/No active turn/)

    // Turn 2 on the SAME running bridge process.
    const toolB: McpToolDefinition = { name: 'beta', description: 'Turn 2 tool', inputSchema: { type: 'object', properties: {} } }
    const turn2 = transport.bindTurn({
      list: () => [toolB],
      call: async () => ({ content: [{ type: 'text', text: 'from-turn-2' }], isError: true }),
    })
    expect(await bridge.request('tools/list').promise).toEqual({ tools: [toolB] })
    expect(await bridge.request('tools/call', { name: 'beta', arguments: {} }).promise).toEqual({
      content: [{ type: 'text', text: 'from-turn-2' }],
      isError: true,
    })
    turn2.unbind()
  })

  it('handles concurrent tool calls and per-call MCP cancellation without affecting sibling calls', async () => {
    const transport = await startTransport('t-conc')
    const bridge = openBridge(transport)
    await bridge.request('initialize', { protocolVersion: '2025-11-25' }).promise

    let cancelledAborted = false
    let startedSlow!: () => void
    const slowReady = new Promise<void>((r) => { startedSlow = r })

    const binding = transport.bindTurn({
      list: () => [
        { name: 'fast', description: 'fast', inputSchema: { type: 'object' } },
        { name: 'slow', description: 'slow', inputSchema: { type: 'object' } },
      ],
      call: async (name, args, ctx) => {
        if (name === 'slow') {
          startedSlow()
          await new Promise<void>((resolve) => {
            ctx.signal.addEventListener('abort', () => { cancelledAborted = true; resolve() }, { once: true })
          })
          return { content: [{ type: 'text', text: 'should-be-discarded' }] }
        }
        await new Promise((r) => setTimeout(r, 30))
        return { content: [{ type: 'text', text: `fast-${args.n}` }] }
      },
    })

    const slow = bridge.request('tools/call', { name: 'slow', arguments: {} })
    const slowRejected = slow.promise.then(() => undefined, (e: Error) => e)
    const fast1 = bridge.request('tools/call', { name: 'fast', arguments: { n: 1 } })
    const fast2 = bridge.request('tools/call', { name: 'fast', arguments: { n: 2 } })
    await slowReady
    bridge.notify('notifications/cancelled', { requestId: slow.id, reason: 'Client cancelled' })

    const [r1, r2, slowErr] = await Promise.all([fast1.promise, fast2.promise, slowRejected])
    expect(r1).toEqual({ content: [{ type: 'text', text: 'fast-1' }] })
    expect(r2).toEqual({ content: [{ type: 'text', text: 'fast-2' }] })
    expect(slowErr).toBeInstanceOf(Error)
    expect((slowErr as Error).message).toMatch(/cancelled|ended/i)
    expect(cancelledAborted).toBe(true)
    binding.unbind()
  })

  it('aborts in-flight calls on turn abort, unbind, bridge disconnect, and transport revocation', async () => {
    const transport = await startTransport('t-cancel')
    const url = transport.url!
    const bridge = openBridge(transport)
    await bridge.request('initialize', { protocolVersion: '2025-11-25' }).promise

    // 1. Unauthorized HTTP request is rejected with 401.
    const unauth = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(unauth.status).toBe(401)
    const wrong = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong' }, body: '{}' })
    expect(wrong.status).toBe(401)

    // 2. Turn AbortSignal aborts in-flight call and discards stale result.
    const ac = new AbortController()
    let callCtx: McpToolCallContext | undefined
    let entered!: () => void
    const enteredP = new Promise<void>((r) => { entered = r })
    transport.bindTurn({
      list: () => [{ name: 'hang', description: 'hang', inputSchema: { type: 'object' } }],
      call: async (_name, _args, ctx) => {
        callCtx = ctx
        entered()
        await new Promise<void>((resolve) => ctx.signal.addEventListener('abort', () => resolve(), { once: true }))
        return { content: [{ type: 'text', text: 'stale' }] }
      },
    }, ac.signal)
    const inflight = bridge.request('tools/call', { name: 'hang', arguments: {} })
    await enteredP
    ac.abort(new Error('Stopped'))
    await expect(inflight.promise).rejects.toThrow(/cancelled|ended/i)
    expect(callCtx?.signal.aborted).toBe(true)

    // 3. Bridge disconnect aborts in-flight call.
    let disconnected = false
    let entered2!: () => void
    const entered2P = new Promise<void>((r) => { entered2 = r })
    const b2 = transport.bindTurn({
      list: () => [{ name: 'hang', description: 'hang', inputSchema: { type: 'object' } }],
      call: async (_name, _args, ctx) => {
        entered2()
        await new Promise<void>((resolve) => ctx.signal.addEventListener('abort', () => { disconnected = true; resolve() }, { once: true }))
        return { content: [{ type: 'text', text: 'never' }] }
      },
    })
    const hanging = bridge.request('tools/call', { name: 'hang', arguments: {} })
    await entered2P
    await bridge.close()
    await new Promise((r) => setTimeout(r, 50))
    expect(disconnected).toBe(true)
    void hanging.promise.catch(() => {})
    b2.unbind()

    // 4. Revocation closes server and rejects further calls.
    await transport.close()
    expect(transport.closed).toBe(true)
    expect(() => transport.serverConfig).toThrow(/closed/)
    await expect(fetch(url, { method: 'POST', body: '{}' })).rejects.toThrow()
  })

  it('resolves waiting stdio callers promptly with matching ids on HTTP 400/401/404 without leaking credentials', async () => {
    const transport = await startTransport('t-http-errors')
    const realToken = transport.serverConfig.env.find((e) => e.name === 'SUPEREGO_MCP_TOKEN')!.value
    const wrongToken = 'secret-wrong-token-do-not-leak'

    const spawnRawBridge = (url: string, token: string) => {
      const child = spawn(process.execPath, ['-e', BRIDGE_SCRIPT], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SUPEREGO_MCP_URL: url, SUPEREGO_MCP_TOKEN: token },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      let stdoutAll = ''
      let stderrAll = ''
      let buf = ''
      const pending = new Map<string, (msg: { id?: unknown; error?: { code: number; message: string } }) => void>()
      child.stdout.on('data', (chunk: string) => {
        stdoutAll += chunk
        buf += chunk
        let at: number
        while ((at = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, at).trim()
          buf = buf.slice(at + 1)
          if (!line) continue
          const msg = JSON.parse(line) as { id?: unknown; error?: { code: number; message: string } }
          const key = JSON.stringify(msg.id)
          const resolve = pending.get(key)
          if (resolve) { pending.delete(key); resolve(msg) }
        }
      })
      child.stderr.on('data', (chunk: string) => { stderrAll += chunk })
      const done = new Promise<void>((resolve) => { child.once('close', () => resolve()) })
      return {
        send(id: string | number, method: string) {
          return new Promise<{ id?: unknown; error?: { code: number; message: string } }>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`Timed out waiting for id=${String(id)}`)), 3000)
            pending.set(JSON.stringify(id), (msg) => { clearTimeout(timer); resolve(msg) })
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params: {} })}\n`)
          })
        },
        output: () => ({ stdout: stdoutAll, stderr: stderrAll }),
        async close() { child.stdin.end(); await done },
      }
    }

    // 1. 401 Unauthorized from ThreadMcpTransport (which returns HTTP 401 with id: null)
    const unauthBridge = spawnRawBridge(transport.url!, wrongToken)
    try {
      const r1 = await unauthBridge.send(1, 'initialize')
      expect(r1).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'Unauthorized' } })
      const r0 = await unauthBridge.send(0, 'ping')
      expect(r0).toEqual({ jsonrpc: '2.0', id: 0, error: { code: -32000, message: 'Unauthorized' } })
      const rStr = await unauthBridge.send('req-auth', 'tools/list')
      expect(rStr).toEqual({ jsonrpc: '2.0', id: 'req-auth', error: { code: -32000, message: 'Unauthorized' } })
      const { stdout, stderr } = unauthBridge.output()
      expect(stdout).not.toContain(wrongToken)
      expect(stderr).not.toContain(wrongToken)
      expect(stdout).not.toContain(realToken)
      expect(stderr).not.toContain(realToken)
    } finally {
      await unauthBridge.close()
    }

    // 2. 400 Bad Request with id: null JSON-RPC error body, 404 with empty body, and 502 with a body that isn't JSON
    let mode: '400' | '404' | '502' = '400'
    const server: Server = createServer((_req, res) => {
      if (mode === '400') {
        const body = JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request body too large' } })
        res.writeHead(400, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
        res.end(body)
      } else if (mode === '502') {
        res.writeHead(502, { 'content-type': 'text/plain' })
        res.end('Bad gateway: upstream closed')
      } else {
        res.writeHead(404)
        res.end()
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as AddressInfo).port
    const errBridge = spawnRawBridge(`http://127.0.0.1:${port}/rpc`, wrongToken)
    try {
      const r400 = await errBridge.send(42, 'tools/call')
      expect(r400).toEqual({ jsonrpc: '2.0', id: 42, error: { code: -32600, message: 'Request body too large' } })
      mode = '404'
      const r404 = await errBridge.send(43, 'tools/call')
      expect(r404).toEqual({ jsonrpc: '2.0', id: 43, error: { code: -32000, message: 'MCP bridge rejected (404)' } })
      mode = '502'
      const r502 = await errBridge.send(44, 'tools/call')
      expect(r502).toEqual({ jsonrpc: '2.0', id: 44, error: { code: -32000, message: 'MCP bridge rejected (502): Bad gateway: upstream closed' } })
      const { stdout, stderr } = errBridge.output()
      expect(stdout).not.toContain(wrongToken)
      expect(stderr).not.toContain(wrongToken)
    } finally {
      await errBridge.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('works end-to-end through fake-agy on session/new, reused turns, session/resume, concurrency, and cancellation', async () => {
    fake = fakeAgy()
    processes = new AgyProcesses()
    const providerFor = (tag: string, onCancel?: () => void): McpToolProvider => ({
      list: () => [
        { name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: { n: { type: 'number' } } } },
        { name: 'slow', description: 'Slow', inputSchema: { type: 'object' } },
      ],
      call: async (name, args, ctx) => {
        if (name === 'slow') {
          await new Promise<void>((resolve) => ctx.signal.addEventListener('abort', () => { onCancel?.(); resolve() }, { once: true }))
          return { content: [{ type: 'text', text: 'aborted' }] }
        }
        return { content: [{ type: 'text', text: `${tag}:${args.n ?? 'ok'}` }] }
      },
    })

    const sayOf = (updates: SessionUpdate[]) =>
      updates.filter((u) => u.sessionUpdate === 'agent_message_chunk').map((u) => (u as { content: { text: string } }).content.text).join('')

    // First process + session/new
    const mcp1 = await startTransport('t-e2e')
    const { process: p1 } = await processes.take('t-e2e', 'k1', (onClosed) => new AgyProcess({
      thread: 't-e2e', key: 'k1', executable: fake!.path, args: [], version: '0.2.0', mcps: [mcp1], onClosed,
    }))
    await p1.ready
    let b = mcp1.bindTurn(providerFor('turn1'))
    const created = await p1.client.newSession('/tmp', undefined, [mcp1.serverConfig])
    const updates1: SessionUpdate[] = []
    p1.attach(created.sessionId, { update: (u) => updates1.push(u), permission: async () => ({ outcome: { outcome: 'cancelled' } }) })
    await p1.client.prompt(created.sessionId, [{ type: 'text', text: 'McpList' }])
    expect(sayOf(updates1)).toBe('TOOLS:echo,slow')

    const updates2: SessionUpdate[] = []
    p1.attach(created.sessionId, { update: (u) => updates2.push(u), permission: async () => ({ outcome: { outcome: 'cancelled' } }) })
    await p1.client.prompt(created.sessionId, [{ type: 'text', text: 'McpConcurrent' }])
    expect(sayOf(updates2)).toBe('CONCURRENT:turn1:1|turn1:2|turn1:3')
    b.unbind()

    // Reuse same process & bridge for Turn 2 with a new provider
    b = mcp1.bindTurn(providerFor('turn2'))
    const updates3: SessionUpdate[] = []
    p1.attach(created.sessionId, { update: (u) => updates3.push(u), permission: async () => ({ outcome: { outcome: 'cancelled' } }) })
    await p1.client.prompt(created.sessionId, [{ type: 'text', text: 'McpCall echo {"n":42}' }])
    expect(sayOf(updates3)).toBe('TOOL_OK:turn2:42')
    b.unbind()

    // Cancellation during an active MCP tool call
    let slowCancelled = false
    const ac = new AbortController()
    b = mcp1.bindTurn(providerFor('turn3', () => { slowCancelled = true }), ac.signal)
    const updates4: SessionUpdate[] = []
    p1.attach(created.sessionId, { update: (u) => updates4.push(u), permission: async () => ({ outcome: { outcome: 'cancelled' } }) })
    const waiting = p1.client.prompt(created.sessionId, [{ type: 'text', text: 'McpWait' }])
    await new Promise((r) => setTimeout(r, 100))
    ac.abort(new Error('Stopped'))
    p1.client.cancel(created.sessionId)
    expect(await waiting).toMatchObject({ stopReason: 'cancelled' })
    expect(slowCancelled).toBe(true)
    b.unbind()

    // Close process 1: revokes mcp1
    p1.close()
    await p1.done
    await mcp1.close()
    expect(mcp1.closed).toBe(true)

    // Process 2 + session/resume with a fresh transport
    const mcp2 = await startTransport('t-e2e')
    const { process: p2 } = await processes.take('t-e2e', 'k1', (onClosed) => new AgyProcess({
      thread: 't-e2e', key: 'k1', executable: fake!.path, args: [], version: '0.2.0', mcps: [mcp2], onClosed,
    }))
    await p2.ready
    b = mcp2.bindTurn(providerFor('resumed'))
    await p2.client.resumeSession(created.sessionId, '/tmp', [mcp2.serverConfig])
    const updates5: SessionUpdate[] = []
    p2.attach(created.sessionId, { update: (u) => updates5.push(u), permission: async () => ({ outcome: { outcome: 'cancelled' } }) })
    await p2.client.prompt(created.sessionId, [{ type: 'text', text: 'McpCall echo {"n":99}' }])
    expect(sayOf(updates5)).toBe('TOOL_OK:resumed:99')
    b.unbind()
    p2.close()
    await p2.done
  })

  it('wires TurnHost.mcpTools through turnTask on session/new, reused turns, and session/resume', async () => {
    fake = fakeAgy()
    workDir = mkdtempSync(join(tmpdir(), 'agy-mcp-turn-'))
    const pool = new AgyProcesses()
    processes = pool
    let turnNum = 0
    const harness = defineDaemonExtension({
      name: 'mcp-turn-harness',
      version: '0.1.0',
      api: '^5.82',
      setup(superego) {
        superego.agentKind({
          name: 'mcp-turn-harness',
          runner: turnTask('mcp-turn-harness.turn', {
            executable: async () => fake!.path,
            env: () => ({ ...process.env as Record<string, string> }),
            threadOf: (id) => superego.threads.of(id),
            options: () => ({ mode: 'auto' }),
            ask: async () => ({ choice: 'deny' }),
            place: async () => () => {},
            processes: pool,
            idleMs: 80,
            version: '0.2.0',
            ran() {},
            signedOut() {},
            ended() {},
            mcpTools: ({ thread }) => {
              const n = ++turnNum
              return {
                list: () => [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: { n: { type: 'number' } } } }],
                call: async (_name, args) => ({ content: [{ type: 'text', text: `${thread}:t${n}:${args.n}` }] }),
              }
            },
          }),
        })
        return () => pool.closeAll()
      },
    })
    daemon = await testDaemon({
      extensions: [harness],
      profile: { 'profile.ts': "export default { agent: 'mcp-turn-harness' }\n" },
    } as Parameters<typeof testDaemon>[0])

    const thread = await daemon.thread(undefined, { cwd: workDir })
    // Turn 1: session/new receives MCP serverConfig
    expect((await daemon.send(thread, 'McpCall echo {"n":1}')).status.msg).toBe(`TOOL_OK:${thread.id}:t1:1`)
    expect(fake.calls('session/new')[0].mcpServers).toHaveLength(1)
    expect(fake.spawns()).toBe(1)

    // Turn 2: reuses same process & bridge with Turn 2's provider
    expect((await daemon.send(thread, 'McpCall echo {"n":2}')).status.msg).toBe(`TOOL_OK:${thread.id}:t2:2`)
    expect(fake.spawns()).toBe(1)

    // Idle out, then Turn 3: session/resume receives a fresh MCP serverConfig
    await new Promise((r) => setTimeout(r, 300))
    expect((await daemon.send(thread, 'McpCall echo {"n":3}')).status.msg).toBe(`TOOL_OK:${thread.id}:t3:3`)
    expect(fake.spawns()).toBe(2)
    expect(fake.calls('session/resume')[0].mcpServers).toHaveLength(1)
  })

  it('reports verified tools/list and list failures on ThreadMcpTransport health events', async () => {
    const events: unknown[] = []
    const transport = await ThreadMcpTransport.start({
      thread: 't-health',
      version: '0.2.0',
      onHealth: (e) => events.push(e),
    })
    transports.push(transport)
    const bridge = openBridge(transport)
    await bridge.request('initialize', { protocolVersion: '2025-11-25' }).promise
    expect(transport.verified).toBeUndefined()

    // Failing tools/list records lastError and emits an error health event.
    const bad = transport.bindTurn({
      list: () => { throw new Error('boom list') },
      call: async () => ({ content: [] }),
    })
    await expect(bridge.request('tools/list').promise).rejects.toThrow(/boom list/)
    expect(transport.verified).toBeUndefined()
    expect(transport.lastError).toBe('boom list')
    expect(events).toEqual([expect.objectContaining({ kind: 'error', error: 'boom list' })])
    bad.unbind()

    // Subsequent working tools/list clears lastError and marks verified.
    const good = transport.bindTurn({
      list: () => [{ name: 'ok', description: 'ok', inputSchema: { type: 'object' } }],
      call: async () => ({ content: [] }),
    })
    await expect(bridge.request('tools/list').promise).resolves.toEqual({
      tools: [{ name: 'ok', description: 'ok', inputSchema: { type: 'object' } }],
    })
    expect(transport.verified).toMatchObject({ count: 1 })
    expect(transport.lastError).toBeUndefined()
    expect(events[1]).toMatchObject({ kind: 'verified', count: 1 })
    good.unbind()
  })
})
