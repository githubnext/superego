// Local per-thread MCP transport for Antigravity (`agy acp`): a loopback HTTP server in the daemon, paired with a
// tiny self-contained stdio bridge (`BRIDGE_SCRIPT`) that `agy` spawns as a standard ACP stdio MCP server on both
// `session/new` and `session/resume`.
//
// Why an inline `-e` stdio bridge over loopback HTTP:
// - Standard ACP v1 requires stdio MCP on every server; `agy` spawns it with `ELECTRON_RUN_AS_NODE=1` on both Node and
//   packaged Electron (`Superego.app` / AppImage) with no extra files to bundle outside `app.asar`.
// - Loopback HTTP (`127.0.0.1:0`) with a per-transport 256-bit random Bearer token (passed only via env, never argv)
//   avoids Unix socket path length limits on macOS and leaves no temp files behind if a process crashes.
// - One transport lives with a thread's `AgyProcess` across turns: each turn binds its own `McpToolProvider` and
//   `AbortSignal` before `session/new`/`session/resume` and unbinds when the turn ends. Calls outside an active turn,
//   after cancellation, or after revocation are rejected without touching any handler.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { McpStdioServer } from './acp.ts'
import { MCP_SERVER_NAME } from './shared.ts'

export { MCP_SERVER_NAME }

/** Default MCP protocol version used when a client doesn't specify one. */
const DEFAULT_PROTOCOL_VERSION = '2025-11-25'

/** JSON-RPC 2.0 error codes used by the MCP server. */
const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INTERNAL_ERROR = -32603
const NO_ACTIVE_TURN = -32000

/** A tool offered to Antigravity over MCP. */
export type McpToolDefinition = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

/** Content returned by a tool call over MCP. */
export type McpToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

/** The result of running a tool over MCP. */
export type McpToolResult = {
  content: McpToolContent[]
  isError?: boolean
}

/** Context passed to a tool call handler, scoped to the active turn and cancellable. */
export type McpToolCallContext = {
  /** The thread this transport belongs to. */
  thread: string
  /** The JSON-RPC request id of this MCP call. */
  requestId: string | number
  /** Aborted when the turn stops/ends, the client sends `notifications/cancelled`, the bridge disconnects, or the transport closes. */
  signal: AbortSignal
  /** Optional MCP `_meta` attached to the `tools/call` request. */
  meta?: Record<string, unknown>
}

/** Generic typed list/call provider bound to an active turn. */
export type McpToolProvider = {
  list(signal: AbortSignal): Promise<readonly McpToolDefinition[]> | readonly McpToolDefinition[]
  call(name: string, args: Record<string, unknown>, context: McpToolCallContext): Promise<McpToolResult>
}

/** A handle returned by `bindTurn`: call `unbind()` when the turn ends. */
export type McpTurnBinding = {
  readonly turnId: number
  unbind(): void
}

/** Verification and failure events observed on the local MCP bridge. */
export type McpBridgeEvent =
  | { kind: 'verified'; count: number; at: number }
  | { kind: 'error'; error: string; at: number }

type JsonRpcMessage = {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: unknown
}

type ActiveTurn = {
  id: number
  providers: ReadonlyMap<string, McpToolProvider>
  controller: AbortController
  cleanup: () => void
  /** In-flight `tools/call` requests for this turn, keyed by `<server>\0<requestId>`. */
  inFlight: Map<string, AbortController>
}

type VerificationState =
  | { kind: 'unverified' }
  | { kind: 'verified'; count: number; at: number }
  | { kind: 'error'; error: string }

type TransportState =
  | {
      kind: 'open'
      token: Buffer
      tokenHex: string
      url: string
      active: ActiveTurn | undefined
      verification: VerificationState
    }
  | {
      kind: 'closed'
      closePromise: Promise<void>
      verification: VerificationState
    }

/**
 * Self-contained Node.js stdio-to-HTTP JSON-RPC bridge run by `agy` with `ELECTRON_RUN_AS_NODE=1`.
 * Reads NDJSON lines from stdin, forwards each concurrently to `SUPEREGO_MCP_URL` with `SUPEREGO_MCP_TOKEN`,
 * writes JSON-RPC responses back to stdout, and aborts all in-flight HTTP requests when stdin closes.
 */
export const BRIDGE_SCRIPT = [
  'try { process.chdir(require("node:os").tmpdir()); } catch (error) { console.error("Antigravity bridge: could not leave the worktree:", error); }',
  'const http = require("node:http");',
  'const url = new URL(process.env.SUPEREGO_MCP_URL);',
  'const token = process.env.SUPEREGO_MCP_TOKEN || "";',
  'const active = new Set();',
  'let buf = "";',
  'const write = (line) => { if (!process.stdout.destroyed) process.stdout.write(line + "\\n"); };',
  'const writeError = (id, code, message) => write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }));',
  'function send(line) {',
  '  let id;',
  // Only sniff the id here for transport errors. The server parses the original line and reports malformed JSON.
  '  try { const m = JSON.parse(line); if (m && m.id !== undefined && m.id !== null) id = m.id; } catch {}',
  '  let settled = false;',
  '  const finish = () => { if (settled) return false; settled = true; active.delete(req); return true; };',
  '  const req = http.request({',
  '    hostname: url.hostname, port: url.port, path: url.pathname, method: "POST",',
  '    headers: { "content-type": "application/json", "authorization": "Bearer " + token, "content-length": Buffer.byteLength(line) },',
  '  }, (res) => {',
  '    let body = "";',
  '    res.setEncoding("utf8");',
  '    res.on("data", (c) => { body += c; });',
  '    res.on("end", () => {',
  '      if (!finish()) return;',
  '      const trimmed = body.trim();',
  '      const status = res.statusCode || 0;',
  '      if (status >= 400) {',
  '        if (id !== undefined) {',
  '          let code = -32000;',
  '          let message = "MCP bridge rejected (" + status + ")";',
  '          if (trimmed) {',
  '            try {',
  '              const parsed = JSON.parse(trimmed);',
  '              if (parsed && parsed.error && typeof parsed.error === "object") {',
  '                if (typeof parsed.error.code === "number") code = parsed.error.code;',
  '                if (typeof parsed.error.message === "string" && parsed.error.message) message = parsed.error.message;',
  '              }',
  // A body that isn't JSON (a proxy's page, a crash's text) is what was said: it goes in the message, clipped.
  '            } catch { message += ": " + trimmed.slice(0, 500); }',
  '          }',
  '          writeError(id, code, message);',
  '        } else if (trimmed) {',
  '          write(trimmed);',
  '        }',
  '        return;',
  '      }',
  '      if (trimmed) write(trimmed);',
  '    });',
  '    res.on("close", () => {',
  '      if (!finish()) return;',
  '      if (id !== undefined) writeError(id, -32000, "MCP bridge connection closed");',
  '    });',
  '  });',
  '  active.add(req);',
  '  req.on("error", (err) => {',
  '    if (!finish()) return;',
  '    if (id !== undefined) writeError(id, -32000, err.message);',
  '  });',
  '  req.end(line);',
  '}',
  'process.stdin.setEncoding("utf8");',
  'process.stdin.on("data", (chunk) => {',
  '  buf += chunk;',
  '  let i;',
  '  while ((i = buf.indexOf("\\n")) >= 0) {',
  '    const line = buf.slice(0, i).trim();',
  '    buf = buf.slice(i + 1);',
  '    if (line) send(line);',
  '  }',
  '});',
  'const shutdown = () => { for (const r of active) r.destroy(); active.clear(); process.exit(0); };',
  'process.stdin.on("end", shutdown);',
  'process.stdin.on("close", shutdown);',
].join('\n')

/** Constant-time check for `Authorization: Bearer <token>`. */
function authorized(header: string | undefined, expected: Buffer | undefined): boolean {
  if (!header || !expected) return false
  const prefix = 'Bearer '
  if (!header.startsWith(prefix)) return false
  const given = Buffer.from(header.slice(prefix.length), 'utf8')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** Read a request body as UTF-8, up to `limit` bytes. */
function readBody(req: IncomingMessage, limit = 16 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > limit) {
        req.destroy()
        reject(new Error('Request body too large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  if (res.writableEnded || res.destroyed) return
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

function sendNoContent(res: ServerResponse) {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(204)
  res.end()
}

/**
 * Per-thread local MCP transport: owns one loopback HTTP server and revocable bearer token, reused across turns
 * of a thread's `AgyProcess`. Each turn binds its `McpToolProvider` and `AbortSignal` with `bindTurn`, and unbinds
 * when the turn ends. Closing the transport revokes the token, aborts all in-flight calls, and closes the server.
 */
export class ThreadMcpTransport {
  readonly thread: string
  readonly name: string
  readonly version: string
  #server: Server
  #state: TransportState
  #nextTurn = 0
  #onHealth: ((event: McpBridgeEvent) => void) | undefined

  private constructor(
    thread: string,
    name: string,
    version: string,
    server: Server,
    tokenHex: string,
    url: string,
    onHealth?: (event: McpBridgeEvent) => void,
  ) {
    this.thread = thread
    this.name = name
    this.version = version
    this.#server = server
    this.#state = {
      kind: 'open',
      token: Buffer.from(tokenHex, 'utf8'),
      tokenHex,
      url,
      active: undefined,
      verification: { kind: 'unverified' },
    }
    this.#onHealth = onHealth
  }

  /** Start a new per-thread MCP transport listening on `127.0.0.1:0`. */
  static async start({ thread, name = MCP_SERVER_NAME, version = '1.0.0', onHealth }: {
    thread: string
    name?: string
    version?: string
    onHealth?: (event: McpBridgeEvent) => void
  }): Promise<ThreadMcpTransport> {
    const tokenHex = randomBytes(32).toString('hex')
    let transport!: ThreadMcpTransport
    const server = createServer((req, res) => { void transport.#handleHttp(req, res) })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    const address = server.address() as AddressInfo
    const url = `http://127.0.0.1:${address.port}/rpc`
    transport = new ThreadMcpTransport(thread, name, version, server, tokenHex, url, onHealth)
    return transport
  }

  get closed() { return this.#state.kind === 'closed' }
  get url() { return this.#state.kind === 'open' ? this.#state.url : undefined }
  get activeTurnId() { return this.#state.kind === 'open' ? this.#state.active?.id : undefined }
  /** Set once a client completes `tools/list` during an active turn on this transport. */
  get verified() {
    const v = this.#state.verification
    return v.kind === 'verified' ? { count: v.count, at: v.at } : undefined
  }
  /** Last `tools/list` error observed on this transport, if any. */
  get lastError() {
    const v = this.#state.verification
    return v.kind === 'error' ? v.error : undefined
  }

  /** Update the health listener (used across reused turns on the same process). */
  setHealthListener(onHealth: ((event: McpBridgeEvent) => void) | undefined) {
    this.#onHealth = onHealth
  }

  /**
   * Standard ACP stdio `McpServerConfig` for `session/new` and `session/resume`.
   * Uses `process.execPath` with `ELECTRON_RUN_AS_NODE=1` so it works identically in Node and packaged Electron.
   */
  get serverConfig(): McpStdioServer {
    return this.#serverConfigOf(this.name)
  }

  /** ACP stdio configs for every server name active on the current turn. */
  serverConfigs(names: readonly string[]): McpStdioServer[] {
    return names.map((name) => this.#serverConfigOf(name))
  }

  #serverConfigOf(name: string): McpStdioServer {
    if (this.#state.kind === 'closed') throw new Error('ThreadMcpTransport is closed')
    const url = name === this.name ? this.#state.url : `${this.#state.url}/${encodeURIComponent(name)}`
    return {
      name,
      command: process.execPath,
      args: ['-e', BRIDGE_SCRIPT],
      env: [
        { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        { name: 'SUPEREGO_MCP_URL', value: url },
        { name: 'SUPEREGO_MCP_TOKEN', value: this.#state.tokenHex },
      ],
    }
  }

  /**
   * Bind the active turn's tool provider(s) and cancellation signal. Any previously bound turn is unbound and its
   * in-flight calls are aborted first so stale calls can never cross turn boundaries.
   */
  bindTurn(providerOrMap: McpToolProvider | ReadonlyMap<string, McpToolProvider>, signal?: AbortSignal): McpTurnBinding {
    if (this.#state.kind === 'closed') throw new Error('ThreadMcpTransport is closed')
    this.#unbindCurrent('Superseded by a new turn')
    const providers: ReadonlyMap<string, McpToolProvider> = providerOrMap instanceof Map
      ? new Map(providerOrMap)
      : new Map([[this.name, providerOrMap as McpToolProvider]])
    const id = ++this.#nextTurn
    const controller = new AbortController()
    const onAbort = () => {
      this.#abortTurn(turn, signal?.reason ?? new Error('Turn aborted'))
    }
    const cleanup = () => { signal?.removeEventListener('abort', onAbort) }
    const turn: ActiveTurn = { id, providers, controller, cleanup, inFlight: new Map() }
    if (signal?.aborted) {
      controller.abort(signal.reason ?? new Error('Turn aborted'))
    } else if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }
    this.#state.active = turn
    return {
      turnId: id,
      unbind: () => {
        if (this.#state.kind === 'open' && this.#state.active?.id === id) this.#unbindCurrent('Turn ended')
      },
    }
  }

  /** Revoke the bearer token, abort all in-flight calls, and close the local HTTP server. Safe to call repeatedly. */
  close(): Promise<void> {
    if (this.#state.kind === 'closed') return this.#state.closePromise
    const verification = this.#state.verification
    this.#unbindCurrent('MCP transport closed')
    const closePromise = new Promise<void>((resolve) => {
      this.#server.closeAllConnections?.()
      this.#server.close(() => resolve())
    })
    this.#state = { kind: 'closed', closePromise, verification }
    return closePromise
  }

  #abortTurn(turn: ActiveTurn, reason: unknown) {
    const error = reason instanceof Error ? reason : new Error(String(reason))
    if (!turn.controller.signal.aborted) turn.controller.abort(error)
    for (const call of turn.inFlight.values()) {
      if (!call.signal.aborted) call.abort(error)
    }
    turn.inFlight.clear()
  }

  #unbindCurrent(reason: string) {
    if (this.#state.kind !== 'open' || !this.#state.active) return
    const current = this.#state.active
    this.#state.active = undefined
    current.cleanup()
    this.#abortTurn(current, new Error(reason))
  }

  #activeTurn(): ActiveTurn | undefined {
    return this.#state.kind === 'open' ? this.#state.active : undefined
  }

  #serverNameOf(url: string | undefined): string | undefined {
    if (url === '/rpc') return this.name
    if (!url?.startsWith('/rpc/')) return undefined
    const raw = url.slice('/rpc/'.length)
    if (!raw || raw.includes('/')) return undefined
    try { return decodeURIComponent(raw) } catch { return undefined }
  }

  async #handleHttp(req: IncomingMessage, res: ServerResponse) {
    if (this.#state.kind !== 'open' || !authorized(req.headers.authorization, this.#state.token)) {
      sendJson(res, 401, { jsonrpc: '2.0', id: null, error: { code: NO_ACTIVE_TURN, message: 'Unauthorized' } })
      return
    }
    const serverName = req.method === 'POST' ? this.#serverNameOf(req.url) : undefined
    if (!serverName) {
      res.writeHead(404)
      res.end()
      return
    }
    let raw: string
    try {
      raw = await readBody(req)
    } catch (error) {
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: INVALID_REQUEST, message: error instanceof Error ? error.message : String(error) } })
      return
    }
    let message: JsonRpcMessage
    try {
      message = JSON.parse(raw) as JsonRpcMessage
    } catch {
      sendJson(res, 200, { jsonrpc: '2.0', id: null, error: { code: PARSE_ERROR, message: 'Invalid JSON' } })
      return
    }
    if (!message || typeof message !== 'object' || typeof message.method !== 'string') {
      sendJson(res, 200, { jsonrpc: '2.0', id: message?.id ?? null, error: { code: INVALID_REQUEST, message: 'Invalid JSON-RPC request' } })
      return
    }
    const hasId = message.id !== undefined && message.id !== null
    if (!hasId) {
      this.#handleNotification(serverName, message.method, message.params)
      sendNoContent(res)
      return
    }
    const id = message.id as string | number
    try {
      const result = await this.#handleRequest(serverName, id, message.method, message.params, res)
      sendJson(res, 200, { jsonrpc: '2.0', id, result })
    } catch (error) {
      const code = error instanceof RpcFailure ? error.code : INTERNAL_ERROR
      const msg = error instanceof Error ? error.message : String(error)
      sendJson(res, 200, { jsonrpc: '2.0', id, error: { code, message: msg } })
    }
  }

  #handleNotification(serverName: string, method: string, params: unknown) {
    if (method === 'notifications/cancelled') {
      const requestId = (params as { requestId?: string | number } | undefined)?.requestId
      if (requestId === undefined || requestId === null) return
      const key = `${serverName}\0${requestId}`
      const active = this.#activeTurn()
      const inFlight = active?.inFlight.get(key)
      if (inFlight && !inFlight.signal.aborted) {
        const reason = (params as { reason?: string } | undefined)?.reason ?? 'Cancelled by client'
        inFlight.abort(new Error(reason))
      }
      active?.inFlight.delete(key)
    }
  }

  async #handleRequest(serverName: string, id: string | number, method: string, params: unknown, res: ServerResponse): Promise<unknown> {
    const isHost = serverName === this.name
    switch (method) {
      case 'initialize': {
        const requested = (params as { protocolVersion?: unknown } | undefined)?.protocolVersion
        const protocolVersion = typeof requested === 'string' && requested ? requested : DEFAULT_PROTOCOL_VERSION
        return {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: serverName, version: this.version },
        }
      }
      case 'ping':
        return {}
      case 'tools/list': {
        const turn = this.#activeTurn()
        const provider = turn && !turn.controller.signal.aborted ? turn.providers.get(serverName) : undefined
        if (!turn || !provider) return { tools: [] }
        let tools: readonly McpToolDefinition[]
        try {
          tools = await provider.list(turn.controller.signal)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (isHost) {
            this.#state.verification = { kind: 'error', error: message }
            this.#onHealth?.({ kind: 'error', error: message, at: Date.now() })
          }
          throw error
        }
        if (this.#activeTurn()?.id !== turn.id || turn.controller.signal.aborted) return { tools: [] }
        if (isHost) {
          const at = Date.now()
          this.#state.verification = { kind: 'verified', count: tools.length, at }
          this.#onHealth?.({ kind: 'verified', count: tools.length, at })
        }
        return {
          tools: tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        }
      }
      case 'tools/call': {
        const turn = this.#activeTurn()
        if (!turn || turn.controller.signal.aborted) {
          throw new RpcFailure(NO_ACTIVE_TURN, 'No active turn for tool call')
        }
        const provider = turn.providers.get(serverName)
        if (!provider) {
          throw new RpcFailure(NO_ACTIVE_TURN, `No MCP server ${serverName} bound for this turn`)
        }
        const p = params as { name?: unknown; arguments?: unknown; _meta?: unknown } | undefined
        if (!p || typeof p.name !== 'string' || !p.name) {
          throw new RpcFailure(INVALID_PARAMS, 'tools/call requires a tool name')
        }
        const args = p.arguments && typeof p.arguments === 'object' && !Array.isArray(p.arguments)
          ? p.arguments as Record<string, unknown>
          : {}
        const meta = p._meta && typeof p._meta === 'object' && !Array.isArray(p._meta)
          ? p._meta as Record<string, unknown>
          : undefined

        const callController = new AbortController()
        const key = `${serverName}\0${id}`
        turn.inFlight.set(key, callController)
        const onTurnAbort = () => {
          if (!callController.signal.aborted) callController.abort(turn.controller.signal.reason ?? new Error('Turn aborted'))
        }
        const onDisconnect = () => {
          if (!res.writableEnded && !callController.signal.aborted) callController.abort(new Error('MCP client disconnected'))
        }
        turn.controller.signal.addEventListener('abort', onTurnAbort, { once: true })
        res.once('close', onDisconnect)
        try {
          const result = await provider.call(p.name, args, {
            thread: this.thread,
            requestId: id,
            signal: callController.signal,
            ...(meta ? { meta } : {}),
          })
          // Discard stale results if the turn ended, was superseded, or this call was cancelled.
          if (this.#activeTurn()?.id !== turn.id || callController.signal.aborted) {
            throw new RpcFailure(NO_ACTIVE_TURN, 'Tool call cancelled or turn ended')
          }
          return {
            content: result.content,
            ...(result.isError ? { isError: true } : {}),
          }
        } finally {
          turn.inFlight.delete(key)
          turn.controller.signal.removeEventListener('abort', onTurnAbort)
          res.off('close', onDisconnect)
        }
      }
      default:
        throw new RpcFailure(METHOD_NOT_FOUND, `Method not found: ${method}`)
    }
  }
}

class RpcFailure extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}
