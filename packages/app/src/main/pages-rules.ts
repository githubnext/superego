// Pure security, redaction, address-matching, and frame-rule helpers for pages.ts:
// what addresses a session may hear, how secrets in headers and JSON bodies are stripped,
// how frames inherit origins, and how forwarded localhost ports are mapped back to a machine.
import type { WebContents } from 'electron'
import { RpcError, siteOf } from '@superegotools/protocol'

/** How much of a request's body a session is given (characters): past it, cut, and said to be. */
export const BODY_CAP = 64_000
/** A request's or response's header that carries the user's sign-in or other secrets: never told. */
const SECRET_HEADER = /cookie|authori[sz]ation|auth|token|secret|session|api-?key|csrf|xsrf|signature|password|credential/i
/** A JSON key whose value is a sign-in or other secret (a session's token, a password): never told. */
const SECRET_KEY = /token|secret|passw(or)?d|session|cookie|credential|api[-_]?key|authori[sz]ation|csrf|xsrf|signature|private[-_]?key/i
/** A loopback address with its port: `//localhost:5174`, as a URL or an origin has it. */
const LOOPBACK_PORT = /(\/\/(?:(?:[a-z0-9-]+\.)*localhost\.?|127\.0\.0\.1|\[::1\]):)(\d+)/gi
/** The fields of an event or result that are addresses: said as their origin when they're beyond the local pages. */
export const URL_FIELDS = new Set(['url', 'documentURL', 'baseURL', 'unreachableUrl', 'userTypedURL'])
/** What a session hears while the page itself is elsewhere: that it loads, and where to (an origin). */
export const ELSEWHERE = new Set(['Page.frameNavigated', 'Page.frameStartedLoading', 'Page.frameStoppedLoading', 'Page.loadEventFired', 'Page.domContentEventFired', 'Runtime.executionContextsCleared'])

/** A frame as Electron has it (the parts read here). */
export type FrameLike = { url: string; origin?: string; frames: FrameLike[]; parent?: FrameLike | null }
export type Box = { x: number; y: number; width: number; height: number }

export const hostOf = (url: string) => URL.parse(url)?.host || url
/** An address's origin (`https://github.com`), or nothing for one without (a `mailto:`). */
export const originOf = (url: string) => { const origin = URL.parse(url)?.origin; return origin && origin !== 'null' ? origin : '' }
export const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/**
 * `value` (a result, an event, a refusal) with each address of a forward here (`ports`: here, to the machine's) said
 * as the machine's own: `localhost:5174` here is the machine's `localhost:5173`. Everything else as it is.
 */
export function toMachine<T>(value: T, ports: ReadonlyMap<number, number>): T {
  if (!ports.size) return value
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.includes('//') ? v.replace(LOOPBACK_PORT, (whole, start: string, port: string) => ports.has(Number(port)) ? `${start}${ports.get(Number(port))}` : whole) : v
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object' && !(v instanceof Uint8Array)) return Object.fromEntries(Object.entries(v).map(([key, inner]) => [key, walk(inner)]))
    return v
  }
  return walk(value) as T
}

/**
 * Why the agent can't use what's at `url` (`what` it is: "The page is"): a site the user hasn't let it use, said so
 * the daemon can ask them (`site_not_allowed`, `{ site }`); or what isn't a web page at all.
 */
export function refusal(url: string | undefined, what: string): RpcError {
  const site = url ? siteOf(url) : undefined
  if (site) return new RpcError('site_not_allowed', `${what} on ${site}, which the user hasn't let the agent use in this thread.`, { hint: 'Ask them to allow it.', data: { site } })
  return new RpcError('not_allowed', `${what} ${url ? `at ${hostOf(url)}` : 'of another site'}, which the agent can't use.`, { hint: 'Ask the user to use it.' })
}

/** A response's body as a session is given it: JSON without its secrets (`masked`), within BODY_CAP. */
export function capBody(result: Record<string, unknown> | undefined) {
  const base64Encoded = result?.base64Encoded === true
  const raw = typeof result?.body === 'string' ? result.body : ''
  const body = base64Encoded ? raw : masked(raw)
  return { body: body.length > BODY_CAP ? body.slice(0, BODY_CAP) : body, base64Encoded, ...(body.length > BODY_CAP ? { truncated: body.length } : {}) }
}

/** A body that's JSON with every secret key's value (SECRET_KEY) as `•••`, laid out as it was; any other as it is. */
export function masked(body: string): string {
  if (!/^\s*[[{]/.test(body)) return body
  let found = false
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch {
    // Not JSON after all (a page's own format): nothing to read keys from.
    return body
  }
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, v]) => {
      if (SECRET_KEY.test(key) && v !== null && v !== '' && typeof v !== 'boolean') { found = true; return [key, '•••'] }
      return [key, walk(v)]
    }))
  }
  const out = walk(parsed)
  return found ? JSON.stringify(out, null, /\n\s/.test(body) ? 2 : undefined) : body
}

/** Headers as a session hears them: none that carry the user's sign-in or other secrets. */
function safeHeaders(headers: unknown): Record<string, string> | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  return Object.fromEntries(Object.entries(headers as Record<string, unknown>).filter(([name, value]) => typeof value === 'string' && !SECRET_HEADER.test(name)).map(([name, value]) => [name, String(value).slice(0, 500)]))
}

/**
 * The address a page or frame is judged by: its URL, or for a document made blank (`about:blank`, `srcdoc`) or from
 * data, the origin it runs as (`origin`: a blank one is its maker's, so script there reaches that site), unless that's
 * opaque (`null`): then the URL, judged as its parent's.
 */
export function addressOf(url: string, origin: string | undefined): string {
  return /^(about|data):/.test(url) && origin && origin !== 'null' && /^https?:/.test(origin) ? origin : url
}

/** Whether a frame at `url` may be, by `ok` (a page's rule): one `ok` takes, or one its parent made (blank, `srcdoc`, `data:`) in one. */
export function frameAllowed(ok: (url: string) => boolean, url: string, parentOk: boolean): boolean {
  const scheme = URL.parse(url)?.protocol ?? ''
  if (!url || scheme === 'about:' || scheme === 'data:') return parentOk
  if (scheme === 'blob:') return ok(url.slice('blob:'.length))
  return ok(url)
}

/** The addresses of the frames in `contents` that `ok` doesn't take (`frameAllowed`), however deep. */
export function foreignIn(contents: WebContents, ok: (url: string) => boolean): string[] {
  const main = contents.mainFrame as unknown as FrameLike | null
  if (!main) return []
  const out: string[] = []
  const walk = (frame: FrameLike, parentOk: boolean) => {
    const address = addressOf(frame.url, frame.origin)
    const allowed = frameAllowed(ok, address, parentOk)
    if (!allowed) out.push(address)
    for (const child of frame.frames) walk(child, allowed)
  }
  const mainOk = ok(addressOf(contents.getURL(), main.origin))
  for (const child of main.frames) walk(child, mainOk)
  return out
}

/**
 * The address a frame that asks something (a dialog) is judged by: `addressOf`, going up to its parent while it has
 * none of its own (a `data:` or sandboxed frame), so a blank frame inside another site's isn't taken as the page's.
 */
export function frameAddress(frame: FrameLike | null | undefined): string {
  for (let at = frame; at; at = at.parent ?? undefined) {
    const address = addressOf(at.url, at.origin)
    if (address && !/^(about|data):/.test(address)) return address
    if (!at.parent) return address || 'about:blank'
  }
  return 'about:blank'
}

/**
 * A network event as a session hears it: which request, where to, how it went; its headers (`ok`: to a page the agent
 * may use) but none with a secret (`safeHeaders`), never a body.
 */
export function network(method: string, params: Record<string, unknown>, ok: boolean): Record<string, unknown> | undefined {
  const request = params.request as { url?: string; method?: string; headers?: unknown } | undefined
  const response = params.response as { url?: string; status?: number; statusText?: string; mimeType?: string; headers?: unknown } | undefined
  const headers = (given: unknown) => { const safe = ok ? safeHeaders(given) : undefined; return safe && Object.keys(safe).length ? { headers: safe } : {} }
  switch (method) {
    case 'Network.requestWillBeSent': return { requestId: params.requestId, frameId: params.frameId, type: params.type, timestamp: params.timestamp, request: { url: request?.url, method: request?.method, ...headers(request?.headers) } }
    case 'Network.responseReceived': return { requestId: params.requestId, type: params.type, timestamp: params.timestamp, response: { url: response?.url, status: response?.status, statusText: response?.statusText, mimeType: response?.mimeType, ...headers(response?.headers) } }
    case 'Network.loadingFinished': return { requestId: params.requestId, timestamp: params.timestamp }
    case 'Network.loadingFailed': return { requestId: params.requestId, timestamp: params.timestamp, errorText: params.errorText, canceled: params.canceled }
    default: return undefined
  }
}
