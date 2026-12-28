// A page as Electron gives the app's broker (main/pages.ts) one: its URL, its frames, and its DevTools attachment,
// answering commands as a scripted page would. For the broker's tests.
export type Params = Record<string, any>
type Handler = (params: Params) => unknown
export type Frame = { url: string; origin?: string; frames: Frame[] }

/** A page as Electron gives it: its URL, its frames, and its DevTools attachment answering with `handlers`. */
export function fakePage(url: string, handlers: Record<string, Handler> = {}) {
  const listeners = new Map<string, Set<(...args: any[]) => void>>()
  const sent: [string, Params, string?][] = []
  /** What each frame run apart answers, by its DevTools session. */
  const frameHandlers: Record<string, Record<string, Handler>> = {}
  let attached = false
  const contents = {
    url,
    mainFrame: { url, origin: undefined as string | undefined, frames: [] as Frame[] },
    zoom: 1,
    getURL: () => contents.url,
    on(event: string, fn: (...args: any[]) => void) { if (!listeners.has(event)) listeners.set(event, new Set()); listeners.get(event)!.add(fn) },
    /** It goes to another page, by itself or the user. */
    go(to: string) { contents.url = contents.mainFrame.url = to; for (const fn of listeners.get('did-navigate') ?? []) fn({}, to) },
    getTitle: () => 'Ledger',
    isDestroyed: () => false,
    getZoomFactor: () => contents.zoom,
    /** Script the app runs in the page itself (clearing the agent's marks). */
    ran: [] as string[],
    async executeJavaScriptInIsolatedWorld(_world: number, scripts: { code: string }[]) { contents.ran.push(...scripts.map((s) => s.code)) },
    debugger: {
      attaches: 0,
      isAttached: () => attached,
      attach() { if (attached) throw new Error('Debugger is already attached to the target'); attached = true; contents.debugger.attaches++ },
      detach() { attached = false },
      async sendCommand(method: string, params: Params = {}, sessionId?: string) {
        sent.push([method, params, ...(sessionId !== undefined ? [sessionId] : [])] as [string, Params, string?])
        if (sessionId !== undefined) {
          const frame = frameHandlers[sessionId]
          if (!frame) throw new Error(`No session with given id`)
          const handler = frame[method]
          return handler ? handler(params) : {}
        }
        const handler = handlers[method] ?? DEFAULTS[method]
        return handler ? handler(params) : {}
      },
      on(event: string, fn: (...args: any[]) => void) { if (!listeners.has(event)) listeners.set(event, new Set()); listeners.get(event)!.add(fn) },
      off(event: string, fn: (...args: any[]) => void) { listeners.get(event)?.delete(fn) },
    },
    /** The page (or a frame run apart, by its session) says something (a DevTools event). */
    emit(method: string, params: Params, sessionId?: string) { for (const fn of listeners.get('message') ?? []) fn({}, method, params, sessionId) },
    sent,
    handlers,
    frameHandlers,
  }
  return contents
}

/** What a page answers when a test doesn't say: one frame, the focus on nothing in particular, a point on a plain element. */
export const DEFAULTS: Record<string, Handler> = {
  'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main', url: 'http://localhost:5173/' } } }),
  'Page.createIsolatedWorld': (p) => ({ executionContextId: p.worldName === 'superego-pages' ? 900 : 7 }),
  'Runtime.evaluate': () => ({ result: { objectId: 'focused' } }),
  'DOM.describeNode': () => ({ node: { backendNodeId: 3, nodeName: 'INPUT', attributes: ['type', 'email'] } }),
  'DOM.getNodeForLocation': () => ({ backendNodeId: 3, frameId: 'main' }),
  'Page.getLayoutMetrics': () => ({ cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 } }),
  'Page.captureScreenshot': () => ({ data: 'AAAA' }),
}

