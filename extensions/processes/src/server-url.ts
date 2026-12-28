// Where the servers a process runs say they're listening: the local web addresses in its output (Vite's "Local:
// http://localhost:5173/", Next's "- Local: http://localhost:3000", Rails' "Listening on http://127.0.0.1:3000"), kept
// with the process (`ProcessInfo.urls`) for the Processes pane's Open in Browser and the mat beside its thread. Only an
// address on this machine or its network: localhost, 127.x, 0.0.0.0 (written as localhost, which reaches it), [::1],
// and the private ranges (10.x, 172.16–31.x, 192.168.x); not a site it merely mentions.

/** The most addresses kept of a run: one that prints ever new ones (a proxy's log) doesn't grow its record for ever. */
const MOST_URLS = 20
const URL_PATTERN = /\bhttps?:\/\/(?:localhost|\[::1?\]|(?:\d{1,3}\.){3}\d{1,3})(?::\d{1,5})?(?:\/[^\s"'`<>)\]]*)?/gi

/** Whether `host` (an IPv4 address, `localhost`, `[::1]`) is this machine or on its network. */
function local(host: string): boolean {
  if (host === 'localhost' || host === '[::1]' || host === '[::]') return true
  const parts = host.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n > 255)) return false
  const [a, b] = parts as [number, number, number, number]
  return a === 127 || (a === 0 && host === '0.0.0.0') || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

/** `address` as the Browser opens it, when it's a web address on this machine or its network; else none. */
export function localUrl(address: string): string | undefined {
  const url = URL.parse(address)
  if (!url || !/^https?:$/.test(url.protocol) || !local(url.hostname)) return undefined
  // Listening on every address: this machine's own reaches it.
  if (url.hostname === '0.0.0.0' || url.hostname === '[::]') url.hostname = 'localhost'
  return url.href
}

export const originOf = (url: string) => new URL(url).origin

/**
 * `known` and the local web addresses `text` (plain, colours stripped) adds to it, in the order printed: one per
 * origin, the first, so a server's own request log adds nothing.
 */
export function serverUrls(text: string, known: string[] = []): string[] {
  const urls = [...known]
  for (const [found] of text.matchAll(URL_PATTERN)) {
    if (urls.length >= MOST_URLS) break
    // A sentence's end isn't the address's.
    const url = localUrl(found.replace(/[.,;:!?]+$/, ''))
    if (url && !urls.some((u) => originOf(u) === originOf(url))) urls.push(url)
  }
  return urls
}
