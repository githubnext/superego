// JSON-RPC 2.0, one message per line. Transport-agnostic: a unix socket, ssh stdio, or Electron IPC all carry the
// same lines. Both ends use the same `RpcPeer`: either side may call, handle, or notify.
//
// The writer has two queues. Calls, results and notifications (control) are written at once. Bulk data (a channel's
// chunks, see channels.ts) waits in its source and is pulled only while the transport takes more, so a control message
// never queues behind more than the one chunk already handed over.

type RpcErrorData = { kind: string; hint?: string; data?: Record<string, unknown> }
type RpcErrorObject = { code: number; message: string; data?: RpcErrorData }

type Request = { jsonrpc: '2.0'; id: number; method: string; params?: unknown }
type Response = { jsonrpc: '2.0'; id: number; result?: unknown; error?: RpcErrorObject }
type Notification = { jsonrpc: '2.0'; method: string; params?: unknown }
type Message = Request | Response | Notification

/**
 * An error to throw from an action, method or hook for a clean message: the caller gets `message` (and `hint`), not a
 * stack. `kind` says what went wrong (`not_found`, `invalid_params`, …).
 */
export class RpcError extends Error {
  readonly kind: string
  /** Its JSON-RPC error code: -32000 unless given. */
  readonly code: number
  /** What to do about it, in a line. */
  readonly hint?: string
  /** What the caller may act on, as data (JSON): which site wasn't allowed, say. */
  readonly data?: Record<string, unknown>
  constructor(kind: string, message: string, options: { code?: number; hint?: string; data?: Record<string, unknown> } = {}) {
    super(message)
    this.kind = kind
    this.code = options.code ?? -32000
    this.hint = options.hint
    if (options.data) this.data = options.data
  }
}

export type Handler = (params: any) => unknown
export type NotificationHandler = (params: any) => void

/**
 * Writes one line. Return false when the transport's buffer is full (as `socket.write` does), then call `drain()` on
 * the peer once it empties; a transport that can't tell returns nothing and is never considered full.
 */
export type Send = (line: string) => boolean | void

/** Bulk data waiting to be written: `next()` gives its next line when it may send one now (it has credit), else nothing. */
export type DataSource = { next(): string | undefined }

export class RpcPeer {
  #send: Send
  #next = 1
  #full = false
  #sources: DataSource[] = []
  #turn = 0
  /** When the last line came from the other end (`Date.now()`), for heartbeats. */
  lastReceived = Date.now()
  #pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  #handlers = new Map<string, Handler>()
  #resolve: ((method: string) => Handler | undefined) | undefined
  #listeners = new Map<string, Set<NotificationHandler>>()
  #any = new Set<(method: string, params: unknown) => void>()
  #closed: Error | undefined
  #closeListeners = new Set<(reason: Error) => void>()

  constructor(send: Send) {
    this.#send = send
  }

  /** Feed one line received from the other end. Malformed lines are ignored. */
  receive(line: string): void {
    this.lastReceived = Date.now()
    if (!line.trim()) return
    let message: Message
    try { message = JSON.parse(line) } catch { return }
    if ('id' in message && 'method' in message) void this.#dispatch(message)
    else if ('id' in message) this.#settle(message)
    else if ('method' in message) {
      for (const listener of this.#listeners.get(message.method) ?? []) listener(message.params)
      for (const listener of this.#any) listener(message.method, message.params)
    }
  }

  call<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (this.#closed) return Promise.reject(this.#closed)
    const id = this.#next++
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      this.#write({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params?: unknown): void {
    if (!this.#closed) this.#write({ jsonrpc: '2.0', method, params })
  }

  /** Write a pre-serialized JSON-RPC line directly (must end with `\n`), avoiding repeated JSON.stringify on fan-out. */
  notifyRaw(line: string): void {
    if (!this.#closed) this.#line(line)
  }

  handle(method: string, handler: Handler): void {
    this.#handlers.set(method, handler)
  }

  /** Answer methods with no handler of their own by looking one up when they're called: ones registered since. */
  handleOthers(resolve: (method: string) => Handler | undefined): void {
    this.#resolve = resolve
  }

  on(method: string, listener: NotificationHandler): () => void {
    let set = this.#listeners.get(method)
    if (!set) this.#listeners.set(method, (set = new Set()))
    set.add(listener)
    return () => set.delete(listener)
  }

  /** Every notification, for relays that forward them without knowing their names. */
  onAny(listener: (method: string, params: unknown) => void): () => void {
    this.#any.add(listener)
    return () => this.#any.delete(listener)
  }

  get methods(): string[] {
    return [...this.#handlers.keys()]
  }

  /** Reject every pending call; later calls reject at once. */
  close(reason = new RpcError('closed', 'Connection closed')): void {
    if (this.#closed) return
    this.#closed = reason
    for (const pending of this.#pending.values()) pending.reject(reason)
    this.#pending.clear()
    for (const listener of this.#closeListeners) listener(reason)
    this.#closeListeners.clear()
  }

  get closed(): boolean { return Boolean(this.#closed) }

  /** Called once, when the peer closes. */
  onClose(listener: (reason: Error) => void): () => void {
    if (this.#closed) { listener(this.#closed); return () => {} }
    this.#closeListeners.add(listener)
    return () => this.#closeListeners.delete(listener)
  }

  /** The transport took what it held: write more data. */
  drain(): void {
    this.#full = false
    this.pump()
  }

  /** Add a source of bulk data; it is pulled from whenever the transport has room (see `pump`). */
  addSource(source: DataSource): () => void {
    this.#sources.push(source)
    return () => { this.#sources = this.#sources.filter((s) => s !== source) }
  }

  /** Write data from the sources, taking turns, until the transport is full or none may send. */
  pump(): void {
    while (!this.#full && !this.#closed) {
      let line: string | undefined
      for (let tried = 0; tried < this.#sources.length && line === undefined; tried++) {
        line = this.#sources[this.#turn++ % this.#sources.length]!.next()
      }
      if (line === undefined) return
      this.#line(line)
    }
  }

  #line(line: string) {
    if (this.#send(line) === false) this.#full = true
  }

  #write(message: Message) {
    this.#line(JSON.stringify(message) + '\n')
  }

  #settle(response: Response) {
    const pending = this.#pending.get(response.id)
    if (!pending) return
    this.#pending.delete(response.id)
    if (response.error) {
      const { data, message, code } = response.error
      pending.reject(new RpcError(data?.kind ?? 'error', message, { code, hint: data?.hint, ...(data?.data ? { data: data.data } : {}) }))
    } else pending.resolve(response.result ?? null)
  }

  async #dispatch(request: Request) {
    const handler = this.#handlers.get(request.method) ?? this.#resolve?.(request.method)
    try {
      if (!handler) throw new RpcError('unknown_method', `Unknown method ${request.method}`, { code: -32601 })
      const result = await handler(request.params ?? {})
      if (!this.#closed) this.#write({ jsonrpc: '2.0', id: request.id, result: result ?? null })
    } catch (error) {
      if (this.#closed) return
      const rpc = error instanceof RpcError ? error : new RpcError('internal', error instanceof Error ? error.message : String(error))
      this.#write({ jsonrpc: '2.0', id: request.id, error: { code: rpc.code, message: rpc.message, data: { kind: rpc.kind, hint: rpc.hint, ...(rpc.data ? { data: rpc.data } : {}) } } })
    }
  }
}

/** Split a stream of text chunks into lines. */
export function lineSplitter(onLine: (line: string) => void): (chunk: string) => void {
  let buffer = ''
  return (chunk) => {
    buffer += chunk
    for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      onLine(line)
    }
  }
}
