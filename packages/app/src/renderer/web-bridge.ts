// Superego in a browser: the same window as the desktop app, with `window.superego` over a WebSocket to the daemon that served the
// page (its Web access setting), instead of Electron's preload. That daemon is "local", and every machine it reaches is
// here too: calls for them go through it (`relay.call`) and their news comes back from it (`relay.event`). What the
// desktop keeps in its main process is kept in this browser (the app's own settings), or by that daemon for the device this
// browser is paired as (the other machines' UI it lets run: web-ui-allow.ts).
import { Channels, offers, PROTOCOL_VERSION, RELAY, RpcError, RpcPeer, versionOf, type Channel, type Hello, type Notifications } from '@superegotools/protocol'
import type { SettingsStore } from '@superegotools/settings'
import { carriesFiles, uploadAttachments } from '@superegotools/client/uploads'
import type { BridgeChannel, IosDictationEvent, IosDictationStatus, MachineEntry, SuperegoBridge, SuperegoEvent } from '../shared/bridge.ts'
import { APP } from '../shared/app-settings.ts'
import { storedThemes } from '../shared/themes.ts'
import { pageApp } from './page-app.ts'
import { askPairing, LIMITED, type Pairing } from './pair-gate.ts'
import { webUiAllow } from './web-ui-allow.ts'

const SETTINGS = 'superego.appSettings'
/** Imported themes, kept in this browser (a desktop keeps them in <dataDir>/themes). */
const THEMES = 'superego.themes'
/** Ping this often, and count the link dead after this long without a word, as the desktop's links do. */
const PING_EVERY = 5_000
const SILENCE = 15_000
/** Unsent bytes past which the WebSocket counts as full, and below which it takes more again. */
const FULL = 1024 * 1024
const ROOM = 256 * 1024

/**
 * A pairing ticket, from the link Settings showed (`#pair=…`): taken out of the address (and so out of history) before
 * anything else, and spent once.
 */
/** A machine's colour, as the serving daemon's list has it. */
const colourOf = (entry: MachineEntry) => entry.colour ? { colour: entry.colour } : {}

function takeTicket(): string | undefined {
  const ticket = new URLSearchParams(location.hash.slice(1)).get('pair') ?? undefined
  if (ticket) history.replaceState(null, '', location.pathname + location.search)
  return ticket
}

/** Pair this browser with a ticket or a code: the daemon sets its device cookie. */
async function pair(given: { ticket: string } | { code: string }): Promise<Pairing> {
  const response = await fetch('/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(given), credentials: 'same-origin' })
  return response.ok ? 'ok' : response.status === 429 ? 'limited' : 'wrong'
}

/**
 * Whether the daemon lets this browser in (its cookie, or the tailnet device it's on): the WebSocket only says so by
 * closing. One of the user's own tailnet devices may be `waiting` to be approved, under the name Settings lists it by.
 */
async function admitted(): Promise<Pairing | { waiting: string }> {
  const response = await fetch('/rpc', { cache: 'no-store', credentials: 'same-origin' })
  if (response.status === 429) return 'limited'
  if (response.status === 401) {
    const body = response.headers.get('content-type')?.includes('json') ? await response.json() as { waiting?: unknown } : {}
    return typeof body.waiting === 'string' ? { waiting: body.waiting } : 'wrong'
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return 'ok'
}

/** App settings, kept in localStorage. */
const store: SettingsStore = {
  load: () => { try { return JSON.parse(localStorage.getItem(SETTINGS) ?? '{}') } catch { return {} } },
  save: async (values) => localStorage.setItem(SETTINGS, JSON.stringify(values)),
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseDictationEvent(detail: unknown): IosDictationEvent | undefined {
  if (!isRecord(detail) || typeof detail.type !== 'string') return
  if (detail.type === 'level' && typeof detail.level === 'number' && typeof detail.duration === 'number') {
    return { type: 'level', level: detail.level, duration: detail.duration }
  }
  if (detail.type === 'download' && typeof detail.progress === 'number') {
    return { type: 'download', progress: detail.progress }
  }
  if (detail.type === 'stopped' && (detail.reason === undefined || typeof detail.reason === 'string')) {
    return detail.reason === undefined ? { type: 'stopped' } : { type: 'stopped', reason: detail.reason }
  }
  if (detail.type === 'error' && typeof detail.message === 'string') {
    return { type: 'error', message: detail.message }
  }
}

function iosBridge(): SuperegoBridge['ios'] {
  type Handler = { postMessage(message: { v: number; op: string }): Promise<unknown> }
  const handler = (globalThis as { webkit?: { messageHandlers?: { superegoIOS?: Handler } } }).webkit?.messageHandlers?.superegoIOS
  if (typeof handler?.postMessage !== 'function') return
  const call = (op: string) => handler.postMessage({ v: 1, op })
  return {
    async capabilities() {
      const reply = await call('capabilities')
      if (!Array.isArray(reply) || !reply.every((item) => typeof item === 'string')) throw new Error('Invalid iOS capabilities')
      return reply
    },
    dictation: {
      async status(): Promise<IosDictationStatus> {
        const reply = await call('dictation.status')
        if (!isRecord(reply) || typeof reply.ready !== 'boolean' || typeof reply.downloading !== 'boolean' || (reply.progress !== undefined && typeof reply.progress !== 'number')) {
          throw new Error('Invalid iOS dictation status')
        }
        return reply.progress === undefined
          ? { ready: reply.ready, downloading: reply.downloading }
          : { ready: reply.ready, downloading: reply.downloading, progress: reply.progress }
      },
      async prepare() {
        const reply = await call('dictation.prepare')
        if (!isRecord(reply) || typeof reply.ready !== 'boolean') throw new Error('Invalid iOS dictation prepare reply')
        return { ready: reply.ready }
      },
      async start() {
        const reply = await call('dictation.start')
        if (!isRecord(reply) || typeof reply.started !== 'boolean') throw new Error('Invalid iOS dictation start reply')
        return { started: reply.started }
      },
      async stop() {
        const reply = await call('dictation.stop')
        if (!isRecord(reply) || typeof reply.text !== 'string' || typeof reply.duration !== 'number') {
          throw new Error('Invalid iOS dictation stop reply')
        }
        return { text: reply.text, duration: reply.duration }
      },
      async cancel() {
        const reply = await call('dictation.cancel')
        if (!isRecord(reply) || typeof reply.cancelled !== 'boolean') throw new Error('Invalid iOS dictation cancel reply')
        return { cancelled: reply.cancelled }
      },
      onEvent(listener) {
        const target = globalThis as { addEventListener?: Window['addEventListener']; removeEventListener?: Window['removeEventListener'] }
        if (typeof target.addEventListener !== 'function') return () => {}
        const onNative = (event: Event) => {
          const parsed = parseDictationEvent((event as CustomEvent).detail)
          if (parsed) listener(parsed)
        }
        target.addEventListener('superego-ios-dictation', onNative)
        return () => target.removeEventListener?.('superego-ios-dictation', onNative)
      },
    },
  }
}

export function webBridge(): SuperegoBridge {
  const listeners = new Set<(event: SuperegoEvent) => void>()
  const emit = (event: SuperegoEvent) => { for (const listener of listeners) listener(event) }
  // The machines as the daemon last listed them: itself, then those it reaches. While it's away, all of them are.
  let entries: MachineEntry[] = [{ id: 'local', label: location.hostname, state: 'connecting' }]
  const setEntries = (next: MachineEntry[]) => { entries = next; emit({ machine: '$machines', method: '$machines', params: entries }) }
  /** This page's own daemon's entry, changed. */
  const setEntry = (next: Partial<MachineEntry>) => setEntries(entries.map((m) => m.id === 'local' ? { ...m, ...next } : m))
  /** Away, and every machine reached through it with it. */
  const away = (state: MachineEntry['state']) => setEntries(entries.map((m) => m.state === 'disabled' ? m : { ...m, state, copied: undefined }))
  let machinesSub: string | undefined
  /** How many times it connected: once more, it may have missed news. */
  let connected = 0
  // The other machines' UI this window lets run: kept by the daemon, for this browser's device.
  const ui = webUiAllow((method, params) => send(method, params), emit)

  // ── The daemon, over a WebSocket that reconnects ───────────────────────────────────────────────────────────────
  let peer: RpcPeer | undefined
  let socket: WebSocket | undefined
  let ready: Promise<RpcPeer> = Promise.reject(new RpcError('disconnected', 'Not connected'))
  ready.catch(() => {})
  let retry = 500
  // Not paired, or not any more: the page asks for a code, or to be approved (see pair-gate.ts).
  let asking = false
  const ask = (why?: string, waiting?: string) => {
    if (asking) return
    asking = true
    away('disconnected')
    void askPairing((code) => pair({ code }), {
      ...(why ? { why } : {}),
      ...(waiting ? { waiting: { name: waiting, admitted: async () => (await admitted()) === 'ok' } } : {}),
    }).then(() => {
      asking = false
      retry = 500
      connect()
    })
  }
  const connect = () => {
    ready = new Promise((resolve, reject) => {
      let opened = false
      let mismatch = false
      const ws = socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/rpc`)
      // Full past FULL unsent bytes, as a socket's write says; it takes more once the browser has sent down to ROOM.
      let waiting = false
      const wait = () => {
        if (ws.readyState !== WebSocket.OPEN) return
        if (ws.bufferedAmount > ROOM) { setTimeout(wait, 20); return }
        waiting = false
        next.drain()
      }
      const next = new RpcPeer((line) => {
        if (ws.readyState !== WebSocket.OPEN) return true
        ws.send(line.trimEnd())
        if (ws.bufferedAmount < FULL) return true
        if (!waiting) { waiting = true; setTimeout(wait, 20) }
        return false
      })
      ws.onmessage = (message) => next.receive(String(message.data))
      // What it offers as this connection last heard, from before its entry is made from hello too: the last told is
      // the newest (a profile's extensions, loading as a restarted daemon starts, told right behind hello's answer).
      let offered: Pick<MachineEntry, 'features' | 'extensions'> | undefined
      next.onAny((method, params) => {
        // Channels are this connection's own business, not news for the window.
        if (method.startsWith('ch.')) return
        if (method === 'relay.event') {
          const relayed = params as Notifications['relay.event']
          return emit({ machine: relayed.machine, method: relayed.method, params: relayed.params })
        }
        if (method === 'machines.changed') {
          const { sub, value } = params as Notifications['machines.changed']
          // Its own entry is kept as this page knows it: the extensions it offers, how this connection stands; its colour, as the list says.
          if (sub === machinesSub) setEntries(value.map((m) => m.id === 'local' ? { ...m, ...entries.find((e) => e.id === 'local'), ...colourOf(m) } : m))
          return
        }
        if (method === 'web.uiChanged') return ui.heard(method, params)
        // What it offers changed since hello: `has` follows.
        if (method === 'features.changed') {
          const { features, extensions } = params as Notifications['features.changed']
          offered = { features, extensions }
          setEntry(offered)
        }
        emit({ machine: 'local', method, params })
      })
      let beat: ReturnType<typeof setInterval> | undefined
      ws.onopen = async () => {
        opened = true
        try {
          const hello = await next.call<Hello>('hello', { client: 'web', version: PROTOCOL_VERSION })
          if (hello.version !== PROTOCOL_VERSION) throw new RpcError('version_mismatch', `${hello.machine.hostname} speaks protocol generation ${hello.version}, this page ${PROTOCOL_VERSION}.`)
          // A link gone quiet (a phone that slept, a network that changed) closes, and this reconnects.
          beat = setInterval(() => {
            if (Date.now() - next.lastReceived > SILENCE) ws.close()
            else next.call('ping', {}).catch(() => {})
          }, PING_EVERY)
          const self: MachineEntry = {
            id: 'local', label: hello.machine.hostname, state: 'connected', machine: { id: hello.machine.id, hostname: hello.machine.hostname },
            features: hello.features, extensions: hello.extensions, version: versionOf(hello),
          }
          const { sub, value } = await next.call<{ sub: string; value: MachineEntry[] }>('machines.watch', {})
          machinesSub = sub
          setEntries(value.map((m) => m.id === 'local' ? { ...self, ...offered, ...colourOf(m) } : m))
          peer = next
          retry = 500
          resolve(next)
          // Allowed or revoked in another window meanwhile: this one hears it now.
          if (connected++) void ui.reconnected().catch((error: Error) => console.error(`The UI this window allows: ${error.message}`))
        } catch (error) {
          reject(error)
          // A close during the handshake already rejected the call and scheduled another attempt.
          if (ws.readyState !== WebSocket.OPEN) return
          const errorKind = error instanceof RpcError ? error.kind : 'error'
          mismatch = errorKind === 'version_mismatch'
          const message = error instanceof Error ? error.message : String(error)
          console.error('Web connection failed', error)
          setEntry({ state: 'disconnected', errorKind, error: mismatch ? `${message} Reload this page.` : message })
          ws.close()
        }
      }
      ws.onclose = () => {
        clearInterval(beat)
        next.close()
        peer = undefined
        machinesSub = undefined
        away('disconnected')
        reject(new RpcError('disconnected', 'Not connected'))
        if (mismatch) return
        const again = () => { setTimeout(connect, retry); retry = Math.min(retry * 2, 10_000) }
        // Refused at the door, or only the network? The socket doesn't say; the daemon does.
        if (opened) return again()
        void admitted().then((state) => state === 'ok' ? again()
          : typeof state === 'object' ? ask(undefined, state.waiting)
          : ask(state === 'limited' ? LIMITED : `This browser isn’t paired with ${location.hostname}.`), again)
      }
    })
    ready.catch(() => {})
  }
  const ticket = takeTicket()
  // Calls wait for a ticket to be spent, so the first connection is a paired one.
  const starting = !ticket ? Promise.resolve(connect()) : admitted().catch(() => 'wrong' as const)
    // Paired already (a link opened again): the ticket stays unspent.
    .then((state) => state === 'ok' ? 'ok' : pair({ ticket }))
    .then((paired) => paired === 'ok' ? connect() : ask(paired === 'limited' ? LIMITED : 'That link has expired or was used already.'), () => connect())

  // ── The app's own endpoint, here in the page ───────────────────────────────────────────────────────────────────
  const app = pageApp(emit, { store, answers: ui.answers, themes: storedThemes({ get: () => localStorage.getItem(THEMES), set: (value) => localStorage.setItem(THEMES, value) }), actions: {
    /** This page's own connection, or the serving daemon's link to another machine. */
    'machine.reconnect': {
      info: { id: 'machine.reconnect', title: 'Reconnect a machine', runs: 'app', expose: ['ui'] },
      run: async ({ id }: { id: string }) => {
        if (id !== 'local') return (peer ?? await ready).call('machine.reconnect', { id })
        socket?.close()
        return null
      },
    },
    ...ui.actions,
  } })

  /** A call on the daemon, its larger attachments sent ahead as uploads (see @superegotools/client's uploads.ts). */
  const send = async (method: string, params: unknown) => {
    await starting
    const to = peer ?? await ready
    if (carriesFiles(method, params)) return to.call(method, await uploadAttachments(to, method, params))
    return to.call(method, params)
  }

  return {
    async call(machine, method, params) {
      if (machine === APP) return app.call(method, params)
      if (machine === 'local') return send(method, params)
      if (!entries.some((m) => m.id === machine)) throw new RpcError('not_found', `No machine ${machine} here`)
      return send('relay.call', { machine, method, params })
    },
    machines: async () => entries,
    // Another machine's through this page's own daemon, where that carries them (`away`).
    async channel(machine, kind, params) {
      await starting
      const channels = Channels.of(peer ?? await ready)
      if (machine === 'local') return bridgeChannel(await channels.open(kind, params))
      if (!entries.some((m) => m.id === machine)) throw new RpcError('not_found', `No machine ${machine} here`)
      const own = entries.find((m) => m.id === 'local')
      if (!own || !offers(own, 'away')) throw new RpcError('unsupported', `Update Superego on ${own?.label ?? location.hostname} to use this on its other machines`)
      return bridgeChannel(await channels.open(RELAY, { machine, kind, params }))
    },
    // Another machine's, through this daemon: `<thread>@<machine>` (see the daemon's web.ts).
    artifactUrl: (machine, thread, path) =>
      `/artifact/${encodeURIComponent(machine === 'local' ? thread : `${thread}@${machine}`)}/${path.split('/').map(encodeURIComponent).join('/')}`,
    onEvent(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    web: true,
    ios: iosBridge(),
  }
}

/** A protocol channel as a bridge hands it to the window. */
export function bridgeChannel(channel: Channel): BridgeChannel {
  const listeners = new Set<(reason?: string) => void>()
  let closed: { reason?: string } | undefined
  const end = (reason?: string) => {
    if (closed) return
    closed = reason ? { reason } : {}
    // Its own half too, once the other side ended: nothing more will be written.
    channel.end()
    for (const listener of listeners) listener(reason)
  }
  channel.ended.then(() => end(), (error: Error) => end(error.message))
  return {
    write: (bytes) => { channel.write(bytes).catch(() => {}) },
    onData: (listener) => channel.onData(listener),
    onClose: (listener) => { if (closed) listener(closed.reason); else listeners.add(listener) },
    close: () => channel.abort('Closed'),
  }
}
