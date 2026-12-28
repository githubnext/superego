// The Agent Client Protocol (ACP v1) as `agy acp` speaks it: JSON-RPC 2.0, one message a line (NDJSON), over the
// process's stdin and stdout. `AcpClient` is the client side, on a process of its own: its requests (`initialize`,
// `session/new`, `session/resume`, `session/set_config_option`, `session/prompt`, `session/close`), its notifications
// (`session/cancel`), and what `agy` sends it: `session/update` notifications and requests of its own
// (`session/request_permission`), answered by a handler.
//
// A thread's `agy` is kept running between its turns (`AgyProcess`): a turn starts without spawning `agy` and
// resuming its session. Between turns it waits, and a few idle minutes on it goes (`AgyProcesses`); the next turn
// starts another, resuming the session. A daemon restart loses it the same way.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { ThreadMcpTransport } from './mcp.ts'
import { MCP_SERVER_NAME, type QuotaRejection } from './shared.ts'

/** JSON-RPC's and ACP's error codes this client tells apart. */
export const AUTH_REQUIRED = -32000
export const METHOD_NOT_FOUND = -32601
export const INTERNAL_ERROR = -32603
/** Not JSON-RPC's: the process ended (or was closed) before it answered. */
export const ENDED = -1
/** Not JSON-RPC's: it took too long to answer. */
export const TIMED_OUT = -2

/** An ACP request that failed: JSON-RPC's error (`code`, `message`, `data`), or the process gone (`ENDED`). */
export class AcpError extends Error {
  readonly code: number
  readonly data: unknown
  constructor(message: string, code: number, data?: unknown) {
    super(message)
    this.name = 'AcpError'
    this.code = code
    this.data = data
  }
}

/** Whether `error` is ACP's "Authentication required". */
export const authRequired = (error: unknown) => error instanceof AcpError && error.code === AUTH_REQUIRED

const QUOTA_REASONS = /^(?:QUOTA_EXCEEDED|RATE_LIMIT_EXCEEDED|MODEL_CAPACITY_EXHAUSTED|USAGE_LIMIT_EXCEEDED|TOO_MANY_REQUESTS|RESOURCE_EXHAUSTED)$/i
const QUOTA_MESSAGE = /\bRESOURCE_EXHAUSTED\b|\b(?:quota|usage limit|rate limit)\s+(?:exceeded|exhausted|reached|depleted)\b|\b(?:exceeded|exhausted|reached)\b[^.\n]{0,40}\b(?:quota|usage limit|rate limit)\b|\btoo many requests\b|\b(?:http|status(?:\s+code)?)\s*[:=]?\s*429\b/i
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/

/** Parse a verified vendor reset timestamp (epoch seconds/ms or ISO-8601 string). Never guesses from prose. */
function verifiedResetMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value)
  }
  if (typeof value === 'string' && ISO_TIMESTAMP.test(value.trim())) {
    const parsed = Date.parse(value.trim())
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

/** Collect structured objects from `error.data` (including nested `error` or `details` entries). */
function dataRecords(data: unknown): Record<string, unknown>[] {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []
  const root = data as Record<string, unknown>
  const out: Record<string, unknown>[] = [root]
  if (root.error && typeof root.error === 'object' && !Array.isArray(root.error)) out.push(root.error as Record<string, unknown>)
  if (Array.isArray(root.details)) {
    for (const item of root.details) if (item && typeof item === 'object' && !Array.isArray(item)) out.push(item as Record<string, unknown>)
  }
  return out
}

/**
 * Detect an actual vendor quota or rate-limit rejection from an ACP error.
 * Never treats plan tier names (such as "Antigravity Starter Quota") or ordinary transport/auth/tool errors as quota,
 * and only records `resetsAt` when the vendor provides an explicit, parseable timestamp.
 */
export function quotaRejectionOf(error: unknown, at = Date.now()): QuotaRejection | undefined {
  if (!(error instanceof AcpError)) return undefined
  if (error.code === AUTH_REQUIRED || error.code === ENDED || error.code === TIMED_OUT || error.code === METHOD_NOT_FOUND) return undefined
  let matched = false
  let type: string | undefined
  let resetsAt: number | undefined
  for (const record of dataRecords(error.data)) {
    if (typeof record.status === 'string' && record.status.toUpperCase() === 'RESOURCE_EXHAUSTED') {
      matched = true
      type ??= 'RESOURCE_EXHAUSTED'
    }
    if (typeof record.reason === 'string' && QUOTA_REASONS.test(record.reason)) {
      matched = true
      type ??= record.reason
    }
    if (record.httpStatus === 429 || record.statusCode === 429 || record.code === 429) {
      matched = true
      type ??= '429'
    }
    if (record.quotaExhausted === true || record.rateLimited === true) {
      matched = true
      type ??= record.quotaExhausted === true ? 'quota_exhausted' : 'rate_limited'
    }
    for (const key of ['resetsAt', 'resetAt', 'resetTime', 'quotaResetTime'] as const) {
      if (resetsAt === undefined && record[key] !== undefined) resetsAt = verifiedResetMs(record[key])
    }
  }
  if (!matched && QUOTA_MESSAGE.test(error.message)) matched = true
  if (!matched) return undefined
  return {
    reason: error.message,
    at,
    ...(type ? { type } : {}),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
  }
}

// ── ACP's messages, as much of them as Superego reads ───────────────────────────────────────────────────────────────
export type ContentBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
export type ConfigOption = { id: string; name?: string; currentValue?: string; options?: { value: string; name?: string; description?: string }[] }
export type McpEnvVar = { name: string; value: string }
/** Standard ACP stdio MCP server configuration. */
export type McpStdioServer = { name: string; command: string; args: string[]; env: McpEnvVar[] }
/** Optional ACP HTTP MCP server configuration (when `mcpCapabilities.http` is advertised). */
export type McpHttpServer = { type: 'http'; name: string; url: string; headers: McpEnvVar[] }
export type McpServerConfig = McpStdioServer | McpHttpServer

export type InitializeResponse = {
  protocolVersion: number
  agentInfo?: { name?: string; version?: string }
  agentCapabilities?: {
    loadSession?: boolean
    promptCapabilities?: { image?: boolean; audio?: boolean; embeddedContext?: boolean }
    sessionCapabilities?: { resume?: object; close?: object; load?: object; list?: object; fork?: object; [key: string]: unknown }
    mcpCapabilities?: { http?: boolean; sse?: boolean; [key: string]: unknown }
    _meta?: { antigravity?: { tier?: boolean; systemPrompt?: { append?: boolean }; [key: string]: unknown }; [key: string]: unknown }
    [key: string]: unknown
  }
  authMethods?: { id: string; name?: string; description?: string }[]
}

/** Whether the ACP server advertises Antigravity's `systemPrompt.append` capability on `session/new`. */
export function supportsPromptAppend(init: InitializeResponse | undefined): boolean {
  return init?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true
}
export type SessionResponse = {
  sessionId: string
  models?: { availableModels?: { modelId: string; name?: string }[]; currentModelId?: string }
  modes?: { currentModeId?: string; availableModes?: { id: string; name?: string; description?: string }[] }
  configOptions?: ConfigOption[]
  _meta?: { antigravity?: { tier?: { name?: string; id?: string; upgradeUri?: string } } }
}
/** A tool call, as `tool_call` and `tool_call_update` say it (each field, in an update, only once it changed). */
export type ToolCallInfo = {
  toolCallId: string
  /** Antigravity's own: its name for the tool, and what it was given. */
  name?: string
  args?: Record<string, unknown>
  title?: string
  kind?: string
  status?: 'pending' | 'in_progress' | 'completed' | 'failed'
  rawInput?: unknown
  rawOutput?: unknown
  content?: ToolCallContent[]
  locations?: { path: string; line?: number }[]
}
export type ToolCallContent =
  | { type: 'content'; content: { type: string; text?: string } }
  | { type: 'diff'; path: string; oldText?: string | null; newText: string }
  | { type: string; [key: string]: unknown }
export type SessionUpdate =
  | { sessionUpdate: 'agent_message_chunk' | 'agent_thought_chunk' | 'user_message_chunk'; content: { type: string; text?: string } }
  | ({ sessionUpdate: 'tool_call' | 'tool_call_update' } & ToolCallInfo)
  | { sessionUpdate: 'usage_update'; used: number; size: number }
  | { sessionUpdate: 'session_info_update'; title?: string }
  | { sessionUpdate: 'config_option_update'; configOptions: ConfigOption[] }
  | { sessionUpdate: string; [key: string]: unknown }
export type SessionNotification = { sessionId: string; update: SessionUpdate }
export type PermissionOption = { optionId: string; name?: string; kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' }
export type PermissionRequest = { sessionId: string; toolCall: ToolCallInfo; options: PermissionOption[] }
export type PermissionOutcome = { outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } }
export type StopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled'
export type PromptUsage = { inputTokens?: number; outputTokens?: number; cachedReadTokens?: number; cachedWriteTokens?: number; thoughtTokens?: number; totalTokens?: number }
export type PromptResponse = { stopReason: StopReason | string; usage?: PromptUsage }

/** What the client does with what `agy` sends it. */
export type AcpHandlers = {
  /** A `session/update` notification. */
  update?(notification: SessionNotification): void
  /** A request of `agy`'s (`session/request_permission`): its result, or throws to answer with an error. */
  request?(method: string, params: unknown): Promise<unknown>
  /** The process ended, on its own (not `close()`d): why. */
  ended?(error: AcpError): void
}

/** How long a request other than a prompt waits for its answer: `session/new` can take a while (it asks Google). */
export const REQUEST_MS = 60_000
/** The last lines of `agy`'s stderr kept, to say why it failed. */
const STDERR_LINES = 20

type Pending = { method: string; resolve(value: unknown): void; reject(error: Error): void; timer?: ReturnType<typeof setTimeout> }
type ClientState =
  | { kind: 'open' }
  | { kind: 'closed'; error: AcpError }
  | { kind: 'exited'; error: AcpError }

/** A process of `agy acp`, and the client side of its ACP connection. */
export class AcpClient {
  /** Its last lines on stderr. */
  readonly stderr: string[] = []
  /** Settles once the process exited. */
  readonly done: Promise<void>
  #child: ChildProcessWithoutNullStreams
  #handlers: AcpHandlers
  #pending = new Map<number, Pending>()
  #next = 0
  #buffer = ''
  #state: ClientState = { kind: 'open' }

  constructor({ executable, args = [], cwd, env, handlers = {} }: { executable: string; args?: string[]; cwd?: string; env?: Record<string, string>; handlers?: AcpHandlers }) {
    this.#handlers = handlers
    this.#child = spawn(executable, ['acp', ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    this.#child.stdout.setEncoding('utf8')
    this.#child.stderr.setEncoding('utf8')
    this.#child.stdout.on('data', (chunk: string) => this.#read(chunk))
    this.#child.stderr.on('data', (chunk: string) => this.#err(chunk))
    // Written to after it exited (EPIPE): said by its exit.
    this.#child.stdin.on('error', () => {})
    this.done = new Promise((resolve) => {
      let failed: Error | undefined
      this.#child.once('error', (error) => { failed = error; this.#end(error.message); resolve() })
      this.#child.once('close', (code, signal) => {
        if (!failed) this.#end(code === 0 ? 'Antigravity ended' : `Antigravity ended (${signal ?? `exit code ${code}`})`)
        resolve()
      })
    })
  }

  get closed() { return this.#state.kind !== 'open' }

  #err(chunk: string) {
    this.stderr.push(...chunk.split('\n').map((l) => l.trimEnd()).filter(Boolean))
    this.stderr.splice(0, Math.max(0, this.stderr.length - STDERR_LINES))
  }

  #rejectPending(error: AcpError) {
    for (const [id, pending] of this.#pending) { clearTimeout(pending.timer); pending.reject(error); this.#pending.delete(id) }
  }

  /** The process is gone: every request waiting fails, saying why (with what it last said on stderr). */
  #end(why: string) {
    if (this.#state.kind !== 'open') return
    const tail = this.stderr.slice(-3).join('\n')
    const error = new AcpError(!tail ? why : `${why}: ${tail}`, ENDED)
    this.#state = { kind: 'exited', error }
    this.#rejectPending(error)
    this.#handlers.ended?.(error)
  }

  #read(chunk: string) {
    this.#buffer += chunk
    let at: number
    while ((at = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, at).trim()
      this.#buffer = this.#buffer.slice(at + 1)
      if (!line) continue
      let message: { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } }
      try {
        message = JSON.parse(line) as typeof message
      } catch {
        // Not ACP's: something it printed. Kept with its stderr, to say why it failed if it does.
        this.#err(line)
        continue
      }
      if (message.method && message.id !== undefined && message.id !== null) void this.#answer(message.id, message.method, message.params)
      else if (message.method) this.#notified(message.method, message.params)
      else if (typeof message.id === 'number') this.#settle(message.id, message)
    }
  }

  #notified(method: string, params: unknown) {
    if (method !== 'session/update') return
    try {
      this.#handlers.update?.(params as SessionNotification)
    } catch (error) {
      console.error('Antigravity: handling a session update failed:', error)
    }
  }

  async #answer(id: number | string, method: string, params: unknown) {
    try {
      if (!this.#handlers.request) throw new AcpError(`${method} isn't something Superego answers`, METHOD_NOT_FOUND)
      const result = await this.#handlers.request(method, params)
      this.#write({ jsonrpc: '2.0', id, result: result ?? null })
    } catch (error) {
      const code = error instanceof AcpError ? error.code : INTERNAL_ERROR
      this.#write({ jsonrpc: '2.0', id, error: { code, message: error instanceof Error ? error.message : String(error) } })
    }
  }

  #settle(id: number, message: { result?: unknown; error?: { code: number; message: string; data?: unknown } }) {
    const pending = this.#pending.get(id)
    // Given up on (aborted, or timed out): its answer goes nowhere.
    if (!pending) return
    this.#pending.delete(id)
    clearTimeout(pending.timer)
    if (message.error) pending.reject(new AcpError(message.error.message || `${pending.method} failed`, message.error.code, message.error.data))
    else pending.resolve(message.result)
  }

  #write(message: object) {
    if (this.closed) return
    this.#child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  /**
   * A request, and its result: rejects with an `AcpError` (its error, or the process gone), after `timeoutMs` without an
   * answer (none: waits as long as it takes), or once `signal` aborts (its answer then goes nowhere).
   */
  request<T>(method: string, params: unknown, { signal, timeoutMs = REQUEST_MS }: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
    if (this.#state.kind !== 'open') return Promise.reject(this.#state.error)
    if (signal?.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
    const id = ++this.#next
    return new Promise<T>((resolve, reject) => {
      const pending: Pending = { method, resolve: resolve as (value: unknown) => void, reject }
      const forget = (error: Error) => { if (this.#pending.delete(id)) { clearTimeout(pending.timer); reject(error) } }
      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        pending.timer = setTimeout(() => forget(new AcpError(`Antigravity didn't answer ${method} within ${timeoutMs / 1000}s`, TIMED_OUT)), timeoutMs)
        pending.timer.unref?.()
      }
      signal?.addEventListener('abort', () => forget(signal.reason instanceof Error ? signal.reason : new Error('Aborted')), { once: true })
      this.#pending.set(id, pending)
      this.#write({ jsonrpc: '2.0', id, method, params })
    })
  }

  /** A notification: no answer. */
  notify(method: string, params: unknown) {
    this.#write({ jsonrpc: '2.0', method, params })
  }

  // ── ACP's methods ────────────────────────────────────────────────────────────────────────────────────────────────
  initialize(version: string) {
    return this.request<InitializeResponse>('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'superego', version },
    })
  }

  /** A new session in `cwd`, with `append` added to Antigravity's system prompt (when supported & given) and `mcpServers`. */
  newSession(cwd: string, append?: string, mcpServers: readonly McpServerConfig[] = []) {
    return this.request<SessionResponse>('session/new', { cwd, mcpServers: [...mcpServers], ...(append ? { _meta: { antigravity: { systemPrompt: { append } } } } : {}) })
  }

  /** Go on with a session this process didn't start (one of an earlier process's), without replaying its history. */
  resumeSession(sessionId: string, cwd: string, mcpServers: readonly McpServerConfig[] = []) {
    return this.request<SessionResponse>('session/resume', { sessionId, cwd, mcpServers: [...mcpServers] })
  }

  /** Change one of a session's options (`model`, `thought_level`, `mode`): the options as they are then. */
  setConfigOption(sessionId: string, configId: string, value: string) {
    return this.request<{ configOptions?: ConfigOption[] }>('session/set_config_option', { sessionId, configId, value })
  }

  /** A turn: resolves once it ended (`stopReason`), however long it takes. */
  prompt(sessionId: string, prompt: ContentBlock[]) {
    return this.request<PromptResponse>('session/prompt', { sessionId, prompt }, { timeoutMs: 0 })
  }

  /** Ask the session's turn to stop: its prompt ends `cancelled`. */
  cancel(sessionId: string) {
    this.notify('session/cancel', { sessionId })
  }

  closeSession(sessionId: string) {
    return this.request<unknown>('session/close', { sessionId })
  }

  /** End it: `agy` exits. Again does nothing. */
  close() {
    const prev = this.#state
    if (prev.kind === 'closed') return
    const error = prev.kind === 'exited' ? prev.error : new AcpError('Antigravity was closed', ENDED)
    this.#state = { kind: 'closed', error }
    if (prev.kind === 'open') this.#rejectPending(error)
    this.#child.stdin.end()
    this.#child.kill('SIGTERM')
    // One that doesn't go when asked, goes.
    const kill = setTimeout(() => this.#child.kill('SIGKILL'), 2000)
    kill.unref?.()
    void this.done.then(() => clearTimeout(kill))
  }
}

/** The turn attached to a process: what its session says and asks goes to it. */
export type TurnHandlers = {
  update(update: SessionUpdate): void
  /** `session/request_permission`, for the turn's session: the user's answer. */
  permission(request: PermissionRequest): Promise<PermissionOutcome>
}

/** A session as this process has it: started or resumed here, with its options as they are now. */
export type LoadedSession = { id: string; options: ConfigOption[]; tier?: string }

type AgyProcessState =
  | { kind: 'claimed'; recycle: boolean }
  | { kind: 'attached'; session: string; handlers: TurnHandlers; recycle: boolean }
  | { kind: 'idle'; timer: ReturnType<typeof setTimeout> | undefined }
  | { kind: 'closed' }

/** One thread's running `agy acp`: `key`, what a turn may reuse it for (its executable and flags). */
export class AgyProcess {
  readonly thread: string
  readonly key: string
  readonly client: AcpClient
  /** Its `initialize`, as it starts. */
  readonly ready: Promise<InitializeResponse>
  /** The sessions it has loaded, by id. */
  readonly sessions = new Map<string, LoadedSession>()
  /** The MCP servers its sessions get, a transport each, owned by this process and revoked when it closes. */
  readonly mcps: readonly ThreadMcpTransport[]
  #state: AgyProcessState = { kind: 'claimed', recycle: false }
  #onClosed: (process: AgyProcess) => void
  #free: Promise<void> = Promise.resolve()
  #freed: () => void = () => {}

  constructor({ thread, key, executable, args, cwd, env, version, mcps = [], onClosed }: {
    thread: string; key: string; executable: string; args: string[]; cwd?: string; env?: Record<string, string>
    /** Superego's version, as it introduces itself. */
    version: string
    /** The MCP servers its sessions get, to revoke when this process closes. */
    mcps?: readonly ThreadMcpTransport[]
    onClosed(process: AgyProcess): void
  }) {
    this.thread = thread
    this.key = key
    this.mcps = mcps
    this.#onClosed = onClosed
    this.client = new AcpClient({
      executable, args, ...(cwd ? { cwd } : {}), ...(env ? { env } : {}),
      handlers: {
        update: ({ sessionId, update }) => {
          if (this.#state.kind === 'attached' && this.#state.session === sessionId) this.#state.handlers.update(update)
        },
        request: async (method, params) => {
          if (method !== 'session/request_permission') throw new AcpError(`${method} isn't something Superego answers`, METHOD_NOT_FOUND)
          const request = params as PermissionRequest
          // Asked with no turn to ask for (it ended): nobody can answer.
          if (this.#state.kind !== 'attached' || this.#state.session !== request.sessionId) {
            return { outcome: { outcome: 'cancelled' } } satisfies PermissionOutcome
          }
          return this.#state.handlers.permission(request)
        },
        // A turn waiting on it is told by its prompt, which fails with why.
        ended: (error) => {
          console.error(`Antigravity: thread ${thread}'s agy ended:`, error.message)
          this.close()
        },
      },
    })
    this.ready = this.client.initialize(version)
    // Failing, it's the turn's to say: it's closed then, not kept.
    this.ready.catch(() => this.close())
  }

  get closed() { return this.#state.kind === 'closed' || this.client.closed }
  get done() { return this.client.done }
  get stderr() { return this.client.stderr }
  /** The transport of Superego's own tools, when it has them. */
  get mcp() { return this.mcps.find((mcp) => mcp.name === MCP_SERVER_NAME) }

  /** Claim an idle process for a new turn (clears idle timer and marks it active until `detach`). */
  claim() {
    if (this.#state.kind === 'closed') return
    if (this.#state.kind === 'idle' && this.#state.timer) clearTimeout(this.#state.timer)
    const recycle = this.#state.kind === 'claimed' || this.#state.kind === 'attached' ? this.#state.recycle : false
    this.#state = { kind: 'claimed', recycle }
  }

  /** The turn this process works for, on `session`, until `detach`. */
  attach(session: string, handlers: TurnHandlers) {
    if (this.#state.kind === 'closed') return
    if (this.#state.kind === 'idle' && this.#state.timer) clearTimeout(this.#state.timer)
    const recycle = this.#state.kind === 'claimed' || this.#state.kind === 'attached' ? this.#state.recycle : false
    this.#state = { kind: 'attached', session, handlers, recycle }
    this.#free = new Promise((resolve) => { this.#freed = resolve })
  }

  /** Once no turn is attached: the one before let go of it (or it closed). */
  get free() { return this.#free }

  /** The turn ended: wait for the next, for `idleMs` at most, then go. */
  detach(idleMs: number) {
    const recycle = this.#state.kind === 'claimed' || this.#state.kind === 'attached' ? this.#state.recycle : false
    this.#freed()
    if (this.closed || recycle) { this.close(); return }
    const timer = setTimeout(() => this.close(), idleMs)
    timer.unref?.()
    this.#state = { kind: 'idle', timer }
  }

  /** Close now if idle, or as soon as the current turn detaches so the next turn starts a fresh process. */
  closeAfterTurn() {
    if (this.#state.kind === 'idle') this.close()
    else if (this.#state.kind === 'claimed' || this.#state.kind === 'attached') this.#state.recycle = true
  }

  /** End it: `agy` exits. Again does nothing. */
  close() {
    if (this.#state.kind === 'closed') return
    if (this.#state.kind === 'idle' && this.#state.timer) clearTimeout(this.#state.timer)
    this.#state = { kind: 'closed' }
    this.#freed()
    for (const mcp of this.mcps) void mcp.close()
    this.client.close()
    this.#onClosed(this)
  }
}

/** How long a thread's `agy` waits for its next turn before it goes. */
export const IDLE_MS = 5 * 60_000

/** Each thread's running `agy`, at most one. */
export class AgyProcesses {
  #running = new Map<string, AgyProcess>()
  #taking = new Map<string, Promise<void>>()
  #inflight = new Set<Promise<void>>()
  #closing = new Set<Promise<void>>()
  #closingByThread = new Map<string, Set<Promise<void>>>()
  #tracked = new WeakMap<AgyProcess, Promise<void>>()
  #closeEpochs = new Map<string, number>()
  #pendingRecycle = new Set<string>()
  #closed = false

  #trackCleanup(process: AgyProcess) {
    const existing = this.#tracked.get(process)
    if (existing) return existing
    let byThread = this.#closingByThread.get(process.thread)
    if (!byThread) {
      byThread = new Set()
      this.#closingByThread.set(process.thread, byThread)
    }
    const cleanup = Promise.all([process.done, ...process.mcps.map((mcp) => mcp.close())]).then(() => {}, () => {}).finally(() => {
      this.#closing.delete(cleanup)
      byThread.delete(cleanup)
      if (byThread.size === 0 && this.#closingByThread.get(process.thread) === byThread) {
        this.#closingByThread.delete(process.thread)
      }
    })
    this.#tracked.set(process, cleanup)
    this.#closing.add(cleanup)
    byThread.add(cleanup)
    return cleanup
  }

  /** `thread`'s `agy` for a turn: the one running, when started as this turn would start it (`key`), else a new one. */
  async take(thread: string, key: string, make: (onClosed: (process: AgyProcess) => void) => AgyProcess | Promise<AgyProcess>): Promise<{ process: AgyProcess; reused: boolean }> {
    if (this.#closed) throw new AcpError('Antigravity was closed', ENDED)
    const epoch = this.#closeEpochs.get(thread) ?? 0
    const prev = this.#taking.get(thread) ?? Promise.resolve()
    // The take before only orders this one: its failure went to its own caller.
    const run = prev.catch(() => {}).then(() => this.#take(thread, key, epoch, make))
    const settled = run.then(() => {}, () => {})
    this.#taking.set(thread, settled)
    this.#inflight.add(settled)
    void settled.finally(() => {
      if (this.#taking.get(thread) === settled) this.#taking.delete(thread)
      this.#inflight.delete(settled)
    })
    return run
  }

  async #take(
    thread: string,
    key: string,
    epoch: number,
    make: (onClosed: (process: AgyProcess) => void) => AgyProcess | Promise<AgyProcess>,
  ): Promise<{ process: AgyProcess; reused: boolean }> {
    const stale = () => this.#closed || (this.#closeEpochs.get(thread) ?? 0) !== epoch
    if (stale()) throw new AcpError('Antigravity was closed', ENDED)
    const running = this.#running.get(thread)
    // A turn stopped just now may still be letting go of it.
    await running?.free
    if (stale()) throw new AcpError('Antigravity was closed', ENDED)
    if (running && !running.closed && running.key === key && this.#running.get(thread) === running) {
      running.claim()
      if (this.#pendingRecycle.delete(thread)) running.closeAfterTurn()
      return { process: running, reused: true }
    }
    running?.close()
    const made = await make((process) => {
      if (this.#running.get(process.thread) === process) this.#running.delete(process.thread)
      this.#trackCleanup(process)
    })
    if (stale()) {
      made.close()
      await this.#trackCleanup(made)
      throw new AcpError('Antigravity was closed', ENDED)
    }
    if (!made.closed) {
      const existing = this.#running.get(thread)
      if (existing && existing !== made) existing.close()
      this.#running.set(thread, made)
      if (this.#pendingRecycle.delete(thread)) made.closeAfterTurn()
    } else {
      this.#pendingRecycle.delete(thread)
      this.#trackCleanup(made)
    }
    return { process: made, reused: false }
  }

  has(thread: string) { return this.#running.has(thread) }

  /** End `thread`'s `agy`, if it runs (and abort any in-flight spawn for it), and wait until it has exited. */
  async close(thread: string): Promise<void> {
    this.#pendingRecycle.delete(thread)
    this.#closeEpochs.set(thread, (this.#closeEpochs.get(thread) ?? 0) + 1)
    const running = this.#running.get(thread)
    if (running) {
      this.#trackCleanup(running)
      running.close()
    }
    const taking = this.#taking.get(thread)
    if (taking) await taking
    const pending = this.#closingByThread.get(thread)
    if (pending?.size) await Promise.all([...pending])
  }

  /** Close `thread`'s `agy` if idle, or right after its current turn finishes so the next turn starts fresh. */
  recycle(thread: string) {
    const running = this.#running.get(thread)
    if (running) running.closeAfterTurn()
    if (this.#taking.has(thread)) this.#pendingRecycle.add(thread)
  }

  /** End them all, including any still starting, and wait until they're gone. */
  async closeAll() {
    this.#closed = true
    while (this.#running.size > 0 || this.#inflight.size > 0 || this.#closing.size > 0) {
      const all = [...this.#running.values()]
      for (const process of all) {
        this.#trackCleanup(process)
        process.close()
      }
      await Promise.all([...this.#inflight, ...this.#closing])
    }
  }
}
