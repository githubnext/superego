// Pages an app hosts, driven by a daemon: a Browser pane's page, used by the agent through Chrome DevTools Protocol
// commands the app passes on to it. The daemon asks (`page.drive`, a call from the daemon to a client: the first of its
// kind), and the app answers and tells it what the page does (`page.event`, a notification from the client). A client
// says it can host pages in its hello (`features: ['pages']`); browsers (Web access) and phones can't: their pages are
// frames.
//
// The app holds the page, so it holds the rules: only the commands in PAGE_COMMANDS pass, script runs only in worlds the
// session made itself (never the page's own), the page must be a local one (`localPage`), and a user who takes the page
// over has it until they hand it back. See the browser-driving plan.
import type { Json } from './settings.ts'

/** What a client offers to do for its daemon, said in its hello. `pages`: host pages for `page.drive`. */
export const CLIENT_FEATURES = ['pages'] as const
export type ClientFeature = (typeof CLIENT_FEATURES)[number]

/** A page as attaching to it finds it. */
export type PageInfo = { url: string; title: string }

/**
 * What a daemon asks of the page of a thread's pane, in the app that hosts it (`page.drive`). A `session` is the
 * daemon's name for one attachment: `attach` starts it (the page found by its thread and pane, on the machine of the
 * daemon asking), `send` passes a DevTools command to it, `detach` ends it. `handBack`: the user's take-over ends (a
 * message they sent to the thread says go on), for the thread's pane or all of its panes.
 */
export type PageDrive =
  | { op: 'attach'; session: string; thread: string; pane: string }
  | { op: 'send'; session: string; method: string; params?: Json }
  | { op: 'detach'; session: string }
  | { op: 'handBack'; thread: string; pane?: string }

/** The methods a client hosting pages answers (called by the daemon). */
export type PageMethods = {
  'page.drive': { params: PageDrive; result: PageInfo | Json | null }
}

/**
 * What a driven page did, for the session attached to it: a DevTools event of a domain the session enabled (Network
 * events without headers or bodies), or the app's own (`PAGE_EVENTS`).
 */
export type PageEvent = { session: string; method: string; params?: Json }

/**
 * The app's own events on a session. `takenOver`: the user took the page (clicked or typed in it, or Take over), so
 * every command is refused until they hand it back; `handedBack`: they did; `detached`: the session is over (the pane
 * closed, the page went somewhere else entirely, the app's window closed), `{ reason }`.
 */
export const PAGE_EVENTS = { takenOver: 'superego.takenOver', handedBack: 'superego.handedBack', detached: 'superego.detached' } as const

/**
 * How `page.drive` fails, by its error's kind. `no_page`: no app here shows that pane's page; `not_shown`: its page is
 * kept but isn't in a window now; `taken_over`: the user has it; `not_local`: it's beyond this computer and its network;
 * `not_allowed`: a command the app doesn't pass on; `timeout`: the page didn't answer in time.
 */
export type PageErrorKind = 'no_page' | 'not_shown' | 'taken_over' | 'not_local' | 'not_allowed' | 'timeout'

/**
 * The DevTools commands a session may send, and nothing else: reading the page (its accessibility tree, its layout,
 * a screenshot), acting in it as the user does (trusted input), going somewhere, answering its dialogs, and script in
 * worlds of the session's own (`Page.createIsolatedWorld`; `Runtime.evaluate`, `Runtime.callFunctionOn` and
 * `DOM.resolveNode` only with an execution context it made). No cookies, storage, targets or browser.
 */
export const PAGE_COMMANDS: ReadonlySet<string> = new Set([
  'Accessibility.enable', 'Accessibility.disable', 'Accessibility.getFullAXTree', 'Accessibility.getPartialAXTree',
  'DOM.enable', 'DOM.disable', 'DOM.getDocument', 'DOM.describeNode', 'DOM.resolveNode', 'DOM.scrollIntoViewIfNeeded',
  'DOM.getContentQuads', 'DOM.getBoxModel', 'DOM.getNodeForLocation', 'DOM.focus',
  'Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.insertText',
  'Page.enable', 'Page.disable', 'Page.navigate', 'Page.reload', 'Page.getNavigationHistory', 'Page.navigateToHistoryEntry',
  'Page.captureScreenshot', 'Page.getLayoutMetrics', 'Page.handleJavaScriptDialog', 'Page.createIsolatedWorld', 'Page.getFrameTree',
  'Page.setLifecycleEventsEnabled',
  'Runtime.enable', 'Runtime.disable', 'Runtime.evaluate', 'Runtime.callFunctionOn', 'Runtime.releaseObject',
  'Log.enable', 'Log.disable', 'Network.enable', 'Network.disable',
])

/** The commands that run script: only in an execution context the session made (`Page.createIsolatedWorld`). */
export const PAGE_SCRIPT_COMMANDS: ReadonlySet<string> = new Set(['Runtime.evaluate', 'Runtime.callFunctionOn', 'DOM.resolveNode'])

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/

/** Whether `host` is this computer or on its network: reached over plain `http://`. */
export function isLocalHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '')
  if (name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.local') || name === '[::1]') return true
  const ip = IPV4.exec(name)
  if (!ip) return false
  const [a, b] = [Number(ip[1]), Number(ip[2])]
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)
}

/**
 * Whether a web page is on this computer or its network: a local or link-local address, `localhost`, a `.local` name,
 * or a one-part name (`workbox:5173`, a tailnet's or the LAN's). What the agent may drive without asking, and what an
 * agent-opened page loads without asking.
 */
export function localPage(url: string): boolean {
  const parsed = URL.parse(url)
  if (!parsed || !/^https?:$/.test(parsed.protocol)) return false
  const host = parsed.hostname
  return isLocalHost(host) || (!host.includes('.') && !host.startsWith('['))
}
