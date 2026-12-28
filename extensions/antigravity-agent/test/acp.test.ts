// The ACP client on its own, against the fake `agy acp`: requests and their errors, what the server sends and asks,
// a process that dies, a request that times out or is given up on; and the idle pool of processes.
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpClient, AcpError, AgyProcess, AgyProcesses, AUTH_REQUIRED, authRequired, ENDED, METHOD_NOT_FOUND, quotaRejectionOf, supportsPromptAppend, TIMED_OUT, type PermissionRequest, type SessionNotification } from '../src/acp.ts'
import { ThreadMcpTransport } from '../src/mcp.ts'
import { fakeAgy, type FakeAgy } from './fake.ts'

let fake: FakeAgy
let client: AcpClient | undefined
afterEach(async () => {
  client?.close()
  await client?.done
  client = undefined
  fake?.remove()
})

describe('AcpClient', () => {
  it('initializes, starts a session with its system prompt appended, and runs a turn, streaming its updates', async () => {
    fake = fakeAgy()
    const updates: SessionNotification[] = []
    client = new AcpClient({ executable: fake.path, handlers: { update: (n) => updates.push(n) } })
    const init = await client.initialize('0.1.0')
    expect(init).toMatchObject({ protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.25' } })
    expect(supportsPromptAppend(init)).toBe(true)
    expect(supportsPromptAppend({ protocolVersion: 1, agentCapabilities: { loadSession: true } })).toBe(false)
    expect(supportsPromptAppend(undefined)).toBe(false)
    expect(fake.calls('initialize')[0]).toEqual({
      protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'superego', version: '0.1.0' },
    })
    const session = await client.newSession('/tmp', 'Be brief.')
    expect(session.configOptions?.map((o) => [o.id, o.currentValue])).toEqual([['model', 'gemini-4-hydrogen'], ['thought_level', 'high'], ['mode', 'default']])
    expect(fake.calls('session/new')[0]).toEqual({ cwd: '/tmp', mcpServers: [], _meta: { antigravity: { systemPrompt: { append: 'Be brief.' } } } })
    const changed = await client.setConfigOption(session.sessionId, 'thought_level', 'low')
    expect(changed.configOptions?.find((o) => o.id === 'thought_level')?.currentValue).toBe('low')
    const result = await client.prompt(session.sessionId, [{ type: 'text', text: 'Say hi' }])
    expect(result).toMatchObject({ stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 20 } })
    const kinds = updates.map((u) => u.update.sessionUpdate)
    expect(kinds).toEqual(expect.arrayContaining(['agent_thought_chunk', 'agent_message_chunk', 'usage_update', 'session_info_update']))
    expect(updates.every((u) => u.sessionId === session.sessionId)).toBe(true)
  })

  it("fails a request with ACP's error: Authentication required is told apart", async () => {
    fake = fakeAgy({ signedIn: false })
    client = new AcpClient({ executable: fake.path })
    await client.initialize('0')
    const error = await client.newSession('/tmp').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AcpError)
    expect(error).toMatchObject({ code: AUTH_REQUIRED, message: 'Authentication required' })
    expect(authRequired(error)).toBe(true)
    fake.signIn()
    await expect(client.resumeSession('nope', '/tmp')).rejects.toMatchObject({ code: -32603, message: expect.stringContaining('Failed to read session nope') })
  })

  it("answers the server's requests with its handler, and an error where there's none", async () => {
    fake = fakeAgy()
    const asked: PermissionRequest[] = []
    client = new AcpClient({
      executable: fake.path,
      handlers: { request: async (_method, params) => { asked.push(params as PermissionRequest); return { outcome: { outcome: 'selected', optionId: 'deny' } } } },
    })
    await client.initialize('0')
    const { sessionId } = await client.newSession('/tmp')
    await client.prompt(sessionId, [{ type: 'text', text: 'Run it' }])
    expect(asked).toEqual([expect.objectContaining({ sessionId, toolCall: expect.objectContaining({ toolCallId: 'call_run', name: 'run_command' }), options: expect.any(Array) })])
    // The answer reached it, under the request's own (string) id.
    expect(fake.log().find((m) => m.id === '1' && m.result)).toMatchObject({ result: { outcome: { outcome: 'selected', optionId: 'deny' } } })

    const bare = new AcpClient({ executable: fake.path })
    try {
      await bare.initialize('0')
      const other = await bare.newSession('/tmp')
      await bare.prompt(other.sessionId, [{ type: 'text', text: 'Run it' }])
      expect(fake.log().filter((m) => m.error)).toEqual([expect.objectContaining({ error: { code: -32601, message: "session/request_permission isn't something Superego answers" } })])
    } finally { bare.close() }
  })

  it('fails what waits when the process dies, saying what it said on stderr, and refuses what comes after', async () => {
    fake = fakeAgy()
    let ended: AcpError | undefined
    client = new AcpClient({ executable: fake.path, handlers: { ended: (e) => { ended = e } } })
    await client.initialize('0')
    const { sessionId } = await client.newSession('/tmp')
    const error = await client.prompt(sessionId, [{ type: 'text', text: 'Crash' }]).catch((e: unknown) => e)
    expect(error).toMatchObject({ code: ENDED, message: 'Antigravity ended (exit code 3): boom: something broke' })
    expect(ended).toBe(error)
    expect(client.closed).toBe(true)
    await expect(client.newSession('/tmp')).rejects.toBe(error)
  })

  it('gives up on a request after its timeout, or once its signal aborts, without the process going', async () => {
    fake = fakeAgy()
    writeFileSync(join(fake.dir, 'slow.mjs'), "process.stdin.on('data', () => {}); setInterval(() => {}, 1000)\n")
    writeFileSync(fake.path, `#!/bin/bash\nexec "${process.execPath}" "${join(fake.dir, 'slow.mjs')}"\n`)
    chmodSync(fake.path, 0o755)
    client = new AcpClient({ executable: fake.path })
    await expect(client.request('initialize', {}, { timeoutMs: 50 })).rejects.toMatchObject({ code: TIMED_OUT, message: "Antigravity didn't answer initialize within 0.05s" })
    const abort = new AbortController()
    const waiting = client.request('session/new', {}, { signal: abort.signal })
    abort.abort(new Error('Stopped'))
    await expect(waiting).rejects.toThrow('Stopped')
    expect(client.closed).toBe(false)
    client.close()
    await expect(client.request('initialize', {})).rejects.toMatchObject({ code: ENDED, message: 'Antigravity was closed' })
  })

  it("reports a missing executable as the process's end", async () => {
    client = new AcpClient({ executable: '/nonexistent/agy' })
    fake = fakeAgy()
    await expect(client.initialize('0')).rejects.toMatchObject({ code: ENDED, message: expect.stringContaining('ENOENT') })
  })
})

describe('AgyProcesses', () => {
  it("keeps a thread's agy for its next turn when started the same way, else starts another; an idle one goes", async () => {
    fake = fakeAgy()
    const processes = new AgyProcesses()
    const make = (key: string) => (onClosed: (p: AgyProcess) => void) => new AgyProcess({ thread: 't', key, executable: fake.path, args: [], version: '0', onClosed })
    const first = await processes.take('t', 'a', make('a'))
    expect(first.reused).toBe(false)
    await first.process.ready
    first.process.attach('s', { update() {}, permission: async () => ({ outcome: { outcome: 'cancelled' } }) })
    let taken = false
    const second = processes.take('t', 'a', make('a')).then((r) => { taken = true; return r })
    await new Promise((r) => setTimeout(r, 20))
    // Not while a turn has it.
    expect(taken).toBe(false)
    first.process.detach(60_000)
    expect(await second).toMatchObject({ process: first.process, reused: true })
    // Started another way (another sandbox, folder): a new one, the old one gone.
    const third = await processes.take('t', 'b', make('b'))
    expect(third.reused).toBe(false)
    await first.process.done
    expect(first.process.closed).toBe(true)
    await third.process.ready
    third.process.detach(10)
    await third.process.done
    expect(processes.has('t')).toBe(false)
    expect(fake.spawns()).toBe(2)
    await processes.closeAll()
  })

  it('closes processes and MCP transports created during closeAll() or close(thread), and refuses take after closeAll()', async () => {
    fake = fakeAgy()
    const processes = new AgyProcesses()

    // 1. close(thread) while async make is in flight closes the spawned process and its MCP transport.
    let releaseThread!: () => void
    const threadGate = new Promise<void>((r) => { releaseThread = r })
    let spawnedForClose: AgyProcess | undefined
    let mcpForClose: ThreadMcpTransport | undefined
    const pendingClose = processes.take('t-close', 'k', async (onClosed) => {
      mcpForClose = await ThreadMcpTransport.start({ thread: 't-close', version: '0' })
      await threadGate
      spawnedForClose = new AgyProcess({ thread: 't-close', key: 'k', executable: fake.path, args: [], version: '0', mcps: [mcpForClose], onClosed })
      return spawnedForClose
    })
    await new Promise((r) => setTimeout(r, 20))
    processes.close('t-close')
    releaseThread()
    await expect(pendingClose).rejects.toMatchObject({ code: ENDED, message: 'Antigravity was closed' })
    expect(spawnedForClose?.closed).toBe(true)
    expect(mcpForClose?.closed).toBe(true)
    expect(processes.has('t-close')).toBe(false)

    // After per-thread close, the thread can still take a fresh process later.
    const fresh = await processes.take('t-close', 'k', (onClosed) => new AgyProcess({ thread: 't-close', key: 'k', executable: fake.path, args: [], version: '0', onClosed }))
    expect(fresh.reused).toBe(false)
    await fresh.process.ready

    // 2. closeAll() while async make is in flight waits for spawn cleanup and closes both process and MCP transport.
    let releaseAll!: () => void
    const allGate = new Promise<void>((r) => { releaseAll = r })
    let spawnedDuringShutdown: AgyProcess | undefined
    let mcpDuringShutdown: ThreadMcpTransport | undefined
    const pendingAll = processes.take('t-all', 'k', async (onClosed) => {
      mcpDuringShutdown = await ThreadMcpTransport.start({ thread: 't-all', version: '0' })
      await allGate
      spawnedDuringShutdown = new AgyProcess({ thread: 't-all', key: 'k', executable: fake.path, args: [], version: '0', mcps: [mcpDuringShutdown], onClosed })
      return spawnedDuringShutdown
    })
    await new Promise((r) => setTimeout(r, 20))
    let closeAllDone = false
    const closingAll = processes.closeAll().then(() => { closeAllDone = true })
    await new Promise((r) => setTimeout(r, 20))
    // closeAll() must not settle while an in-flight spawn hasn't been cleaned up yet.
    expect(closeAllDone).toBe(false)
    releaseAll()
    await expect(pendingAll).rejects.toMatchObject({ code: ENDED, message: 'Antigravity was closed' })
    await closingAll
    expect(spawnedDuringShutdown?.closed).toBe(true)
    expect(mcpDuringShutdown?.closed).toBe(true)
    expect(fresh.process.closed).toBe(true)
    expect(processes.has('t-all')).toBe(false)
    expect(processes.has('t-close')).toBe(false)

    // 3. take() after closeAll() rejects immediately without invoking make.
    let called = false
    await expect(processes.take('t-after', 'k', (onClosed) => {
      called = true
      return new AgyProcess({ thread: 't-after', key: 'k', executable: fake.path, args: [], version: '0', onClosed })
    })).rejects.toMatchObject({ code: ENDED, message: 'Antigravity was closed' })
    expect(called).toBe(false)
  })

  it('serializes concurrent take() calls for the same thread without leaking processes or transports', async () => {
    fake = fakeAgy()
    const processes = new AgyProcesses()
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => { releaseFirst = r })
    let makeCalls = 0
    const created: { process: AgyProcess; mcp: ThreadMcpTransport }[] = []

    const makeAsync = (key: string, gate?: Promise<void>) => async (onClosed: (p: AgyProcess) => void) => {
      makeCalls++
      const mcp = await ThreadMcpTransport.start({ thread: 't-conc', version: '0' })
      if (gate) await gate
      const process = new AgyProcess({ thread: 't-conc', key, executable: fake.path, args: [], version: '0', mcps: [mcp], onClosed })
      created.push({ process, mcp })
      return process
    }

    // Two concurrent takes with the same key: second waits and reuses first, only one spawn.
    const firstP = processes.take('t-conc', 'k1', makeAsync('k1', firstGate))
    const secondP = processes.take('t-conc', 'k1', makeAsync('k1'))
    // Third concurrent take with a different key: closes the first and spawns a replacement cleanly.
    const thirdP = processes.take('t-conc', 'k2', makeAsync('k2'))
    await new Promise((r) => setTimeout(r, 20))
    releaseFirst()

    const [first, second, third] = await Promise.all([firstP, secondP, thirdP])
    expect(first.reused).toBe(false)
    expect(second).toEqual({ process: first.process, reused: true })
    expect(third.reused).toBe(false)
    expect(third.process).not.toBe(first.process)
    expect(makeCalls).toBe(2)

    await first.process.done
    await created[0]!.mcp.close()
    expect(first.process.closed).toBe(true)
    expect(created[0]!.mcp.closed).toBe(true)
    await third.process.ready
    expect(third.process.closed).toBe(false)
    expect(fake.spawns()).toBeGreaterThanOrEqual(1)
    expect(fake.spawns()).toBeLessThanOrEqual(2)

    await processes.closeAll()
    expect(third.process.closed).toBe(true)
    expect(created[1]!.mcp.closed).toBe(true)
  })

  it('recycle(thread) closes idle processes immediately, defers active/setup/spawning processes until detach', async () => {
    fake = fakeAgy()
    const processes = new AgyProcesses()
    const make = (key: string) => (onClosed: (p: AgyProcess) => void) => new AgyProcess({ thread: 't-rec', key, executable: fake.path, args: [], version: '0', onClosed })

    // 1. Mid-setup (after take, before attach): recycle must NOT kill it; it closes on detach.
    const first = await processes.take('t-rec', 'k', make('k'))
    await first.process.ready
    processes.recycle('t-rec')
    expect(first.process.closed).toBe(false)
    first.process.attach('s1', { update() {}, permission: async () => ({ outcome: { outcome: 'cancelled' } }) })
    expect(first.process.closed).toBe(false)
    first.process.detach(60_000)
    await first.process.done
    expect(first.process.closed).toBe(true)
    expect(processes.has('t-rec')).toBe(false)

    // 2. Idle (after detach): recycle closes immediately.
    const second = await processes.take('t-rec', 'k', make('k'))
    await second.process.ready
    second.process.attach('s2', { update() {}, permission: async () => ({ outcome: { outcome: 'cancelled' } }) })
    second.process.detach(60_000)
    expect(second.process.closed).toBe(false)
    processes.recycle('t-rec')
    await second.process.done
    expect(second.process.closed).toBe(true)
    expect(processes.has('t-rec')).toBe(false)

    // 3. In-flight spawn: recycle must NOT abort take(); it closes the spawned process on detach.
    let releaseSpawn!: () => void
    const spawnGate = new Promise<void>((r) => { releaseSpawn = r })
    const thirdP = processes.take('t-rec', 'k', async (onClosed) => {
      await spawnGate
      return new AgyProcess({ thread: 't-rec', key: 'k', executable: fake.path, args: [], version: '0', onClosed })
    })
    await new Promise((r) => setTimeout(r, 20))
    processes.recycle('t-rec')
    releaseSpawn()
    const third = await thirdP
    await third.process.ready
    expect(third.process.closed).toBe(false)
    third.process.detach(60_000)
    await third.process.done
    expect(third.process.closed).toBe(true)

    await processes.closeAll()
  })
})

describe('quotaRejectionOf', () => {
  it('detects structured ACP quota/rate-limit rejections and extracts only verified reset timestamps', () => {
    const iso = '2030-03-18T14:20:00.000Z'
    const fromIso = quotaRejectionOf(new AcpError('Plan quota exhausted', -32005, {
      status: 'RESOURCE_EXHAUSTED',
      reason: 'QUOTA_EXCEEDED',
      resetTime: iso,
    }), 1000)
    expect(fromIso).toEqual({
      reason: 'Plan quota exhausted',
      at: 1000,
      type: 'RESOURCE_EXHAUSTED',
      resetsAt: Date.parse(iso),
    })

    const fromSeconds = quotaRejectionOf(new AcpError('Rate limit exceeded', -32005, {
      httpStatus: 429,
      resetsAt: 1900000000,
    }), 2000)
    expect(fromSeconds).toEqual({
      reason: 'Rate limit exceeded',
      at: 2000,
      type: '429',
      resetsAt: 1900000000 * 1000,
    })

    const noReset = quotaRejectionOf(new AcpError('RESOURCE_EXHAUSTED: try again later', -32005, {
      status: 'RESOURCE_EXHAUSTED',
      resetTime: 'in a few minutes',
    }), 3000)
    expect(noReset).toEqual({
      reason: 'RESOURCE_EXHAUSTED: try again later',
      at: 3000,
      type: 'RESOURCE_EXHAUSTED',
    })
    expect(noReset?.resetsAt).toBeUndefined()
  })

  it('never treats tier names, auth errors, transport exits, or ordinary errors as quota rejections', () => {
    expect(quotaRejectionOf(new AcpError('Antigravity Starter Quota', -32603))).toBeUndefined()
    expect(quotaRejectionOf(new AcpError('Quota tier: free-tier', -32603))).toBeUndefined()
    expect(quotaRejectionOf(new AcpError('Internal tool failure: file not found', -32603))).toBeUndefined()
    expect(quotaRejectionOf(new AcpError('Command failed with exit code 429', -32603))).toBeUndefined()
    expect(quotaRejectionOf(new AcpError('Authentication required', AUTH_REQUIRED, { status: 'RESOURCE_EXHAUSTED' }))).toBeUndefined()
    expect(quotaRejectionOf(new AcpError('Antigravity ended (exit code 1)', ENDED))).toBeUndefined()
    expect(quotaRejectionOf(new AcpError('Timed out', TIMED_OUT))).toBeUndefined()
    expect(quotaRejectionOf(new AcpError('Method not found', METHOD_NOT_FOUND))).toBeUndefined()
    expect(quotaRejectionOf(new Error('RESOURCE_EXHAUSTED'))).toBeUndefined()
  })
})
