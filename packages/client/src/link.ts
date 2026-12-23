// A link to one machine's daemon. It connects, says hello, relays notifications, and reconnects with backoff when the
// transport drops. While down, calls fail fast and a client keeps showing what it last knew (stale, not gone). It pings
// the daemon, so a dead link is noticed in seconds on any transport, not when ssh gives up.
// No Node imports: the app's main process uses it, and a daemon or a browser can.
import { Channels, offers, PROTOCOL_VERSION, RpcError, versionOf, type Channel, type Hello, type Notifications, type RpcPeer } from '@superegotools/protocol'
import { type ConnectionState, type MachineEntry, type MachineId } from './shared.ts'
import { carriesFiles, uploadAttachments } from './uploads.ts'

export type Transport = {
  peer: RpcPeer
  closed: Promise<void>
  close(): void
  /** Called once if the transport asks for browser sign-in before hello answers (e.g. Tailscale SSH check mode). */
  onAuthUrl?(listener: (url: string) => void): (() => void) | void
}

/** Errors that another attempt can't fix: the link waits for the user (or a restart) instead of retrying. */
const FINAL = new Set(['version_mismatch', 'wrong_machine', 'duplicate_machine', 'needs_login', 'tailscale_auth', 'host_key_changed', 'host_key_unknown'])

/** What a `gate` may refuse with that no later try changes: the machine stopped by itself, or there's no such machine any more. */
const GATE_FINAL = new Set(['asleep', 'gone'])
/** How long a link whose gate didn't answer waits before each try again, the last repeated. */
const GATE_RETRY = [5_000, 30_000, 120_000]

/** Errors that are a state of their own, not a failure. */
const stateOf = (kind: string): ConnectionState =>
  kind === 'needs_login' || kind === 'tailscale_auth' ? 'needs-login' : kind.startsWith('host_key') ? 'host-key' : 'disconnected'

const TAILSCALE_AUTH_MESSAGE = 'Tailscale SSH requires an additional check.'

export type LinkOptions = {
  id: MachineId
  label: string
  open(): Promise<Transport>
  /**
   * Asked before every `open`, the first and each try again: the transport is opened only once it resolves. A throw is
   * the link's error, and it's asked again (`gateRetry`'s waits), unless it's `asleep` or `gone`: the link ends there.
   */
  gate?(): Promise<void>
  gateRetry?: readonly number[]
  /** Fail a call that was sent and whose answer never came (the connection went) as `undecided`, not as the transport's end. */
  undecided?: boolean
  onEvent(method: string, params: unknown): void
  /** Check who answered before the link counts as connected; throw to refuse it. */
  verify?(hello: Hello): void
  /** What the link calls itself in hello: its kind, and a name for people (the computer it runs on). */
  client?: string
  clientLabel?: string
  /** What it offers the daemon back, said in hello (`CLIENT_FEATURES`: `pages`). */
  features?: string[]
  /**
   * Answer the daemon's calls to this client (`page.drive`): given each connection's peer as it opens, before hello,
   * to `handle` methods on and `notify` through. Its connection's end closes them.
   */
  serve?(peer: RpcPeer): void
  /** How often to ping, and how long a silence closes the transport (which reconnects), in ms. */
  heartbeat?: { every: number; timeout: number }
  /** How long hello may take once the transport is open, in ms; past it the transport is closed and tried again. */
  helloTimeout?: number
  /** How long to keep the transport alive waiting for browser sign-in (e.g. Tailscale SSH check mode), in ms. */
  authTimeout?: number
}

export class Link {
  readonly id: MachineId
  readonly label: string
  state: ConnectionState = 'connecting'
  error: { kind: string; message: string } | undefined
  authUrl: string | undefined
  /** The last hello from the daemon: who it is and what it offers. Kept while disconnected. */
  hello: Hello | undefined
  #options: LinkOptions
  #transport: Transport | undefined
  #stopped = false
  #delay = 500
  /** Its loop, over once it's stopped (or gave up) and what it had open has closed. */
  #ended: Promise<void> = Promise.resolve()
  /** Ends the wait it's in (before a try, or on its gate), if it's in one. */
  #wake: (() => void) | undefined

  constructor(options: LinkOptions) {
    this.id = options.id
    this.label = options.label
    this.#options = options
  }

  entry(): MachineEntry {
    return {
      id: this.id, label: this.label, state: this.state,
      ...(this.error ? { error: this.error.message, errorKind: this.error.kind } : {}),
      ...(this.authUrl ? { authUrl: this.authUrl } : {}),
      ...(this.hello ? { machine: { id: this.hello.machine.id, hostname: this.hello.machine.hostname }, features: this.hello.features, extensions: this.hello.extensions, keepsRunning: this.hello.machine.keepsRunning, ...(this.hello.machine.problems?.length ? { problems: this.hello.machine.problems } : {}), version: versionOf(this.hello) } : {}),
    }
  }

  /** Whether the daemon offers `feature`: `threads`, `ext:git`, `ext:git@^1.2` (see `offers`). */
  has(feature: string) { return offers(this.hello, feature) }

  get stopped() { return this.#stopped }

  start() {
    this.#ended = this.#loop()
  }

  /** Try now, if it's waiting to try again. */
  nudge() { this.#wake?.() }

  /** Call the daemon. Inline attachments go ahead as uploads on their own channels. */
  async call(method: string, params: unknown): Promise<unknown> {
    if (!this.#transport || this.state !== 'connected') throw new RpcError('disconnected', `${this.label} is not connected`)
    const peer = this.#transport.peer
    const sent = carriesFiles(method, params) ? await uploadAttachments(peer, method, params) : params
    if (!this.#options.undecided) return peer.call(method, sent)
    if (peer.closed) throw new RpcError('disconnected', `${this.label} is not connected`)
    try {
      return await peer.call(method, sent)
    } catch (error) {
      // An answer that is an error comes on an open connection; one closed by now took the call and never said.
      if (peer.closed) throw new RpcError('undecided', `${this.label} went before it answered ${method}: it may have done it`)
      throw error
    }
  }

  /** Open a channel of `kind` on the daemon (a terminal's, say): it ends with this connection, and isn't opened again. */
  async channel(kind: string, params: unknown): Promise<Channel> {
    if (!this.#transport || this.state !== 'connected') throw new RpcError('disconnected', `${this.label} is not connected`)
    return Channels.of(this.#transport.peer).open(kind, params)
  }

  /** Let it go. Resolves once its transport has closed (its ssh has ended), or there was none. */
  stop(): Promise<void> {
    this.#stopped = true
    this.#wake?.()
    this.#transport?.close()
    return this.#ended
  }

  /** Wait `ms`, or until it's stopped or nudged. */
  #wait(ms: number) {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => { this.#wake = undefined; resolve() }, ms)
      this.#wake = () => { clearTimeout(timer); this.#wake = undefined; resolve() }
    })
  }

  /** Whether the machine may be reached now, as the gate says; false when the link was stopped meanwhile. */
  async #allowed(gate: () => Promise<void>) {
    const stopped = new Promise<false>((resolve) => { this.#wake = () => { if (this.#stopped) resolve(false) } })
    try { return await Promise.race([gate().then(() => true), stopped]) } finally { this.#wake = undefined }
  }

  #set(state: ConnectionState, error?: { kind: string; message: string }, authUrl?: string) {
    if (this.#stopped) return
    this.state = state
    this.error = error
    this.authUrl = state === 'needs-login' ? authUrl : undefined
    this.#options.onEvent('$connection', this.entry())
  }

  /** Ping every few seconds; close the transport after a silence, so the loop reconnects. */
  #heartbeat(transport: Transport, onSilence: () => void) {
    const { every, timeout } = this.#options.heartbeat ?? { every: 5_000, timeout: 15_000 }
    const timer = setInterval(() => {
      if (Date.now() - transport.peer.lastReceived > timeout) {
        onSilence()
        transport.close()
        return
      }
      transport.peer.call('ping', {}).catch(() => {})
    }, every)
    ;(timer as { unref?(): void }).unref?.()
    return () => clearInterval(timer)
  }

  async #loop() {
    /** Tries the gate refused in a row. */
    let refused = 0
    while (!this.#stopped) {
      this.#set('connecting')
      let final = false
      if (this.#options.gate) {
        try {
          if (!await this.#allowed(this.#options.gate)) return
          refused = 0
        } catch (error) {
          const kind = error instanceof RpcError ? error.kind : 'error'
          this.#set('disconnected', { kind, message: error instanceof Error ? error.message : String(error) })
          if (this.#stopped || GATE_FINAL.has(kind)) return
          const waits = this.#options.gateRetry ?? GATE_RETRY
          await this.#wait(waits[Math.min(refused++, waits.length - 1)]!)
          continue
        }
      }
      let opened: Transport | undefined
      try {
        const transport = await this.#options.open()
        opened = transport
        // Stopped while it opened (an ssh slow to start): it's closed, not answered and kept.
        if (this.#stopped) { transport.close(); await transport.closed; return }
        this.#transport = transport
        this.#options.serve?.(transport.peer)
        // What it offers as this connection last heard, from before hello answers too: a change told right behind the
        // answer (a profile's extensions, loading as a restarted daemon starts) arrives before the answer is read. The
        // last told is the newest, the answer's included.
        let offered: Notifications['features.changed'] | undefined
        let answered = false
        transport.peer.onAny((method, params) => {
          // Channels are this connection's own business, not news for the windows.
          if (method.startsWith('ch.')) return
          // What it offers changed since hello (an extension set up, torn down, switched off): `has` follows.
          if (method === 'features.changed') {
            const { features, extensions } = params as Notifications['features.changed']
            offered = { features, extensions }
            if (answered && this.hello) {
              this.hello = { ...this.hello, ...offered }
              this.#options.onEvent('$machines', this.entry())
            }
          }
          this.#options.onEvent(method, params)
        })
        // A transport that opened but never answers (a via command that hangs, a daemon wedged) would otherwise stay
        // connecting for good. Long enough for `connect --start` to start a daemon on the far side first. When ssh asks
        // for a browser check (Tailscale SSH check mode), keep the same ssh process alive until auth finishes or the
        // longer auth timeout expires, so finishing in the browser completes this very connection.
        const helloCall = transport.peer.call<Hello>('hello', {
          client: this.#options.client ?? 'superego-app', version: PROTOCOL_VERSION,
          ...(this.#options.clientLabel ? { label: this.#options.clientLabel } : {}),
          ...(this.#options.features?.length ? { features: this.#options.features } : {}),
        })
        const hello = await new Promise<Hello>((resolve, reject) => {
          let settled = false
          const finish = (fn: () => void) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            offAuth?.()
            fn()
          }
          let timer = setTimeout(() => finish(() => reject(new RpcError('timeout', `${this.label} did not answer`))), this.#options.helloTimeout ?? 30_000)
          ;(timer as { unref?(): void }).unref?.()
          const offAuth = transport.onAuthUrl?.((url) => {
            if (settled || this.#stopped) return
            clearTimeout(timer)
            timer = setTimeout(() => finish(() => reject(new RpcError('timeout', `${this.label} sign-in timed out`))), this.#options.authTimeout ?? 300_000)
            ;(timer as { unref?(): void }).unref?.()
            this.#set('needs-login', { kind: 'tailscale_auth', message: TAILSCALE_AUTH_MESSAGE }, url)
          })
          helloCall.then(
            (value) => finish(() => resolve(value)),
            (error) => finish(() => reject(error)),
          )
        })
        if (hello.version !== PROTOCOL_VERSION) {
          throw new RpcError('version_mismatch', `${hello.machine.hostname} speaks protocol generation ${hello.version}, this client ${PROTOCOL_VERSION}`, { hint: 'Update the side that is older.' })
        }
        this.#options.verify?.(hello)
        this.hello = { ...hello, ...offered }
        answered = true
        this.#delay = 500
        this.#set('connected')
        let silent = false
        const stopBeat = this.#heartbeat(transport, () => { silent = true })
        await transport.closed
        stopBeat()
        this.#transport = undefined
        this.#set('disconnected', silent ? { kind: 'timeout', message: 'No answer; reconnecting' } : { kind: 'closed', message: 'Connection lost' })
      } catch (error) {
        opened?.close()
        this.#transport = undefined
        const kind = error instanceof RpcError ? error.kind : 'error'
        final = FINAL.has(kind)
        const message = error instanceof Error ? error.message : String(error)
        const hint = error instanceof RpcError && error.hint ? ` ${error.hint}` : ''
        this.#set(stateOf(kind), { kind, message: message + hint })
      }
      // Over once what it had open has closed (its ssh has ended). A gated one's next is opened only after that, too.
      if (this.#stopped || final) { await opened?.closed; return }
      if (this.#options.gate) await opened?.closed
      await this.#wait(this.#delay)
      this.#delay = Math.min(this.#delay * 2, 30_000)
    }
  }
}
