import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { artifactUrl, CHANNEL, type BridgeChannel, type BridgeWebView, type CallResult, type ChannelEvent, type SuperegoBridge, type SuperegoEvent, type WebViewEvent, type WebViewPane, type WebViewPartition } from '../shared/bridge.ts'

/**
 * The bridge as this (isolated) world has it: its calls answer with what happened (CallResult), not by throwing. An error
 * crosses the context bridge with its message only, and the window acts on an RPC error's `kind` (no_model,
 * profile_not_allowed, profile_missing): `window.superego` is made in the page's own world (below), where it throws
 * errors that keep it.
 */
const bridge = {
  call: (machine: string, method: string, params: unknown) => ipcRenderer.invoke(CHANNEL.call, machine, method, params) as Promise<CallResult>,
  machines: () => ipcRenderer.invoke(CHANNEL.machines),
  artifactUrl,
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  forward: (machine: string, url: string) => ipcRenderer.invoke(CHANNEL.forward, machine, url) as Promise<CallResult>,
  onEvent(listener) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  webView: ({ url, partition, pane, machine }: { url: string; partition: WebViewPartition; pane?: WebViewPane; machine?: string }) => webView(url, partition, pane, machine ?? pane?.machine),
  async channel(machine: string, kind: string, params: unknown): Promise<CallResult> {
    const response = await ipcRenderer.invoke(CHANNEL.open, machine, kind, params) as CallResult
    return response.ok ? { ok: true, result: held(response.result as string) } : response
  },
} satisfies Omit<SuperegoBridge, 'call' | 'channel' | 'forward'> & Record<'call' | 'channel', (machine: string, method: string, params: unknown) => Promise<CallResult>> & { forward(machine: string, url: string): Promise<CallResult> }

// One IPC listener for the window; every watch subscribes here instead.
const listeners = new Set<(event: SuperegoEvent) => void>()
ipcRenderer.on(CHANNEL.event, (_event: IpcRendererEvent, event: SuperegoEvent) => { for (const listener of listeners) listener(event) })

// The window's channels: the main process holds each on the machine's link and passes its data on, one chunk at a time
// (the next once this window has read it, so credit runs from the daemon to the reader).
const channels = new Map<string, { data(bytes: Uint8Array): void; closed(reason?: string): void }>()
ipcRenderer.on(CHANNEL.data, (_event: IpcRendererEvent, event: ChannelEvent) => {
  const channel = channels.get(event.id)
  if ('data' in event) channel?.data(event.data)
  else channel?.closed(event.reason)
})

function held(id: string): BridgeChannel {
  let reader: ((bytes: Uint8Array) => void | Promise<void>) | undefined
  const waiting: Uint8Array[] = []
  const closers = new Set<(reason?: string) => void>()
  let closed: { reason?: string } | undefined
  let reading = Promise.resolve()
  const read = (bytes: Uint8Array) => {
    reading = reading.then(async () => {
      try { await reader!(bytes) } catch (error) { console.error(error) }
      ipcRenderer.send(CHANNEL.ack, id)
    })
  }
  channels.set(id, {
    data: (bytes) => { if (reader) read(bytes); else waiting.push(bytes) },
    closed: (reason) => {
      channels.delete(id)
      closed = reason ? { reason } : {}
      void reading.then(() => { for (const listener of closers) listener(reason) })
    },
  })
  ipcRenderer.send(CHANNEL.start, id)
  return {
    write: (bytes) => { if (!closed) ipcRenderer.send(CHANNEL.write, id, bytes) },
    onData: (listener) => { reader = listener; for (const bytes of waiting.splice(0)) read(bytes) },
    onClose: (listener) => { if (closed) listener(closed.reason); else closers.add(listener) },
    close: () => { if (!closed) ipcRenderer.send(CHANNEL.close, id) },
  }
}

// The window's web views (main/web-views.ts): told what to do by id, and what each tells its pane passed on to it.
const views = new Map<string, (event: WebViewEvent) => void>()
ipcRenderer.on(CHANNEL.viewEvent, (_event: IpcRendererEvent, { id, event }: { id: string; event: WebViewEvent }) => views.get(id)?.(event))

function webView(url: string, partition: WebViewPartition, pane: WebViewPane | undefined, machine: string | undefined): BridgeWebView {
  const id = crypto.randomUUID()
  const waiting: WebViewEvent[] = []
  let listener: ((event: WebViewEvent) => void) | undefined
  views.set(id, (event) => { if (listener) listener(event); else waiting.push(event) })
  ipcRenderer.send(CHANNEL.viewOpen, id, url, partition, pane ?? null, machine ?? null)
  const op = (name: string, ...args: unknown[]) => ipcRenderer.send(CHANNEL.view, id, name, ...args)
  return {
    place: (rect, shown) => op('place', rect, shown),
    load: (to) => op('load', to),
    go: (by) => op('go', by),
    claim: () => op('claim'),
    reload: (by) => op('reload', by ?? null),
    stop: () => op('stop'),
    focus: (on) => op('focus', on),
    reveal: (path) => op('reveal', path),
    answer: (allow) => op('answer', allow === true),
    answerOpen: (answer) => op('answerOpen', answer),
    answerDialog: (dialog, answer) => op('answerDialog', dialog, { accept: answer?.accept === true, ...(typeof answer?.value === 'string' ? { value: answer.value } : {}) }),
    drive: (to) => op('drive', to),
    snapshot: () => ipcRenderer.invoke(CHANNEL.viewSnapshot, id) as Promise<Uint8Array | null>,
    run: (code) => ipcRenderer.invoke(CHANNEL.viewRun, id, code),
    capture: (rect) => ipcRenderer.invoke(CHANNEL.viewCapture, id, rect) as Promise<Uint8Array | null>,
    onEvent: (next) => { listener = next; for (const event of waiting.splice(0)) next(event) },
    close: () => { views.delete(id); op('close') },
  }
}

// Run in the page's world, from its source alone (no closure): `raw` comes over the bridge, its functions proxied.
contextBridge.executeInMainWorld({
  func: (raw: typeof bridge) => {
    const answer = (response: CallResult) => {
      if (response.ok) return response.result
      throw Object.assign(new Error(response.error.message), { kind: response.error.kind, data: response.error.data })
    }
    const superego: SuperegoBridge = {
      ...raw,
      call: async (machine, method, params) => answer(await raw.call(machine, method, params)),
      channel: async (machine, kind, params) => answer(await raw.channel(machine, kind, params)) as BridgeChannel,
      forward: async (machine, url) => answer(await raw.forward(machine, url)) as string,
    }
    Object.defineProperty(globalThis, 'superego', { value: Object.freeze(superego), enumerable: true })
  },
  args: [bridge],
})

// The native menu (main/context-menu.ts) is for content, as selection is: a right-click on the chrome (what the styles
// make unselectable, and that isn't a field or an image) gets none. An image is always content, even one kept from
// being selected so it can be dragged (the lightbox's). Last to hear it, after the app's own menus.
window.addEventListener('contextmenu', (event) => {
  const target = event.target instanceof Element ? event.target : null
  if (!target || target.closest('img, input, textarea, [contenteditable]:not([contenteditable="false"])')) return
  if (getComputedStyle(target).userSelect === 'none') event.preventDefault()
})
