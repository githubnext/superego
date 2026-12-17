// Console, exception, and network request buffers for Driver (driver.ts): keeps the newest LOG_KEPT of each
// across the page and its frames run apart, tracks how far the agent has read, and formats capped summaries.

/** How many console messages and requests are kept to read back (the newest). */
export const LOG_KEPT = 300
/** How many characters the console, the network, a request's body or a script's value give at most. */
export const READ_CAP = 4_000

const LEVELS = ['debug', 'log', 'info', 'warning', 'error'] as const
export type LogLevel = (typeof LEVELS)[number]

/** A console message kept: its order, how severe, what it said. */
type Logged = { n: number; level: LogLevel; text: string }

/** A request kept: its order, what and where (`frame`: of a frame run apart's), how it went. */
export type TrackedRequest = {
  n: number; id: string; frame?: string; method: string; url: string; type: string; started: number
  status?: number; statusText?: string; mime?: string; ms?: number; failed?: string
  requestHeaders?: Record<string, string>; responseHeaders?: Record<string, string>
}

/** A request by its id and the process it's of (each numbers its own). */
export const requestKey = (id: string, from: string | undefined) => `${from ?? ''}\n${id}`

export class DriverLog {
  #console: Logged[] = []
  #consoleRead = 0
  #logged = 0
  #requests = new Map<string, TrackedRequest>()
  #networkRead = 0
  #requested = 0
  #errors: string[] = []

  recordRequest(params: Record<string, any>, from: string | undefined) {
    const { requestId, type, timestamp, request } = params
    if (typeof requestId !== 'string') return
    const key = requestKey(requestId, from)
    this.#requests.delete(key)
    this.#requests.set(key, {
      n: ++this.#requested, id: requestId, ...(from !== undefined ? { frame: from } : {}),
      method: String(request?.method ?? 'GET'), url: String(request?.url ?? ''), type: String(type ?? 'Other'),
      started: Number(timestamp ?? 0), ...(request?.headers ? { requestHeaders: request.headers } : {}),
    })
    if (this.#requests.size > LOG_KEPT) this.#requests.delete(this.#requests.keys().next().value!)
  }

  recordResponse(params: Record<string, any>, from: string | undefined) {
    const { requestId, response } = params
    const kept = this.#requests.get(requestKey(requestId, from))
    if (!kept) return
    Object.assign(kept, {
      status: response?.status, statusText: response?.statusText, mime: response?.mimeType,
      ...(response?.headers ? { responseHeaders: response.headers } : {}),
    })
  }

  recordRequestDone(params: Record<string, any>, from: string | undefined) {
    const { requestId, timestamp, errorText, canceled } = params
    const kept = this.#requests.get(requestKey(requestId, from))
    if (!kept) return
    if (typeof timestamp === 'number' && kept.started) kept.ms = Math.round((timestamp - kept.started) * 1000)
    if (errorText) kept.failed = canceled ? 'canceled' : String(errorText)
  }

  recordException({ exceptionDetails }: Record<string, any>) {
    const text = exceptionDetails?.exception?.description ?? exceptionDetails?.text ?? 'An exception'
    this.#error(text)
    this.#log('error', text)
  }

  recordConsole({ type, args }: Record<string, any>) {
    const text = (args as { value?: unknown; description?: string }[] ?? []).map((a) => a.description ?? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value))).join(' ')
    if (type === 'error' || type === 'assert') this.#error(text)
    const level: LogLevel = type === 'error' || type === 'assert' ? 'error' : type === 'warning' ? 'warning' : type === 'debug' ? 'debug' : type === 'info' ? 'info' : 'log'
    this.#log(level, text)
  }

  recordLogEntry({ entry }: Record<string, any>) {
    if (entry?.level === 'error') this.#error(entry.text ?? '')
    const level: LogLevel = LEVELS.includes(entry?.level) ? entry.level : entry?.level === 'verbose' ? 'debug' : 'info'
    this.#log(level, `${entry?.text ?? ''}${entry?.url ? ` (${entry.url})` : ''}`)
  }

  clearErrors() {
    this.#errors = []
  }

  takeErrors(): string[] {
    return this.#errors.splice(0)
  }

  requestByNumber(n: number): TrackedRequest | undefined {
    return [...this.#requests.values()].find((r) => r.n === n)
  }

  readConsole(untrusted: string, { level = 'debug', all }: { level?: LogLevel; all?: boolean } = {}): string {
    const floor = LEVELS.indexOf(level)
    const from = all ? 0 : this.#consoleRead
    const kept = this.#console.filter((m) => m.n > from && LEVELS.indexOf(m.level) >= floor)
    this.#consoleRead = this.#logged
    if (!kept.length) return `Nothing ${all ? 'kept' : 'new'} in the console${level !== 'debug' ? ` at ${level} or above` : ''}.`
    return `${untrusted}\n${capFromEnd(kept.map((m) => `[${m.level}] ${m.text}`), READ_CAP)}`
  }

  readNetworkList(untrusted: string, { failed, match, all }: { failed?: boolean; match?: string; all?: boolean } = {}): string {
    const from = all ? 0 : this.#networkRead
    const kept = [...this.#requests.values()].filter((r) => r.n > from && (!failed || r.failed || (r.status ?? 0) >= 400) && (!match || r.url.includes(match)))
    this.#networkRead = this.#requested
    if (!kept.length) return `No ${failed ? 'failed ' : ''}requests${match ? ` to addresses with ${JSON.stringify(match)}` : ''} ${all ? 'kept' : 'since the last read'}.`
    return `${untrusted}\n${capFromEnd(kept.map((r) => `#${r.n} ${requestLine(r)}`), READ_CAP)}\n(browser_network { request: <#> } for one's headers and body.)`
  }

  formatRequestDetail(untrusted: string, kept: TrackedRequest, body: string): string {
    const headers = (h: Record<string, string> | undefined) => h ? Object.entries(h).map(([name, value]) => `  ${name}: ${value}`).join('\n') : '  (none told)'
    return `${untrusted}\n#${kept.n} ${requestLine(kept)}\nRequest headers:\n${headers(kept.requestHeaders)}\nResponse headers:\n${headers(kept.responseHeaders)}${body ? `\nBody:\n${body}` : ''}`
  }

  #error(text: string) {
    const line = text.split('\n')[0]!.slice(0, 300)
    if (this.#errors.length < 20) this.#errors.push(line)
  }

  #log(level: LogLevel, text: string) {
    this.#console.push({ n: ++this.#logged, level, text: text.slice(0, 1000) })
    if (this.#console.length > LOG_KEPT) this.#console.shift()
  }
}

/** A request, in a line: `GET 200 Fetch 34ms http://…`. */
function requestLine(r: TrackedRequest) {
  const how = r.failed ? `failed (${r.failed})` : r.status !== undefined ? String(r.status) : 'pending'
  return `${r.method} ${how} ${r.type}${r.ms !== undefined ? ` ${r.ms}ms` : ''} ${r.url}`
}

/** Lines within `cap` characters, the newest kept: what's left out said first. */
function capFromEnd(lines: string[], cap: number) {
  const out: string[] = []
  let size = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.length > 600 ? `${lines[i]!.slice(0, 600)}…` : lines[i]!
    if (size + line.length + 1 > cap) return [`… ${i + 1} older not shown`, ...out].join('\n')
    out.unshift(line)
    size += line.length + 1
  }
  return out.join('\n')
}
