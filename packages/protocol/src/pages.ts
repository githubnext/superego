// Pages an app hosts, driven by a daemon: a Browser pane's page, used by the agent through Chrome DevTools Protocol
// commands the app passes on to it. The daemon asks (`page.drive`, a call from the daemon to a client: the first of its
// kind), and the app answers and tells it what the page does (`page.event`, a notification from the client). A client
// says it can host pages in its hello (`features: ['pages']`); browsers (Web access) and phones can't: their pages are
// frames.
//
// The app holds the page, so it holds the rules: only the commands in PAGE_COMMANDS pass, script runs only in worlds the
// session made itself (never the page's own world; a world of its own still reads the page's DOM, its field values and
// what its origin keeps in script's reach: `document.cookie` without HttpOnly, `localStorage`), every frame acted on,
// read or seen must be a local one (`localPage`), the agent never types into a secret field (`secretField`) nor touches
// the user's clipboard (`clipboardKey`), and a user who takes the page over has it until they hand it back. See the
// browser-driving plan.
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
 * The app's own events on a session. `takenOver`: the user took the page (clicked or typed in it, used its toolbar, or
 * Take over), so every command is refused until they hand it back; `handedBack`: they did; `detached`: the session is
 * over (the pane closed, the page went somewhere else entirely, the app's window closed), `{ reason }`; `blocked`: the
 * page tried to go somewhere the agent may not take it, and didn't (`PageBlocked`).
 */
export const PAGE_EVENTS = { takenOver: 'superego.takenOver', handedBack: 'superego.handedBack', detached: 'superego.detached', blocked: 'superego.blocked' } as const

/**
 * What the page tried while the agent had it, and wasn't let: open a window (in the user's browser, or a mail app), or
 * go to a page beyond this computer and its network (a link, a redirect, a script). `url` is the address, or only its
 * origin when it isn't local.
 */
export type PageBlocked = { what: 'window' | 'navigation'; url: string }

/**
 * How `page.drive` fails, by its error's kind. `no_page`: no app here shows that pane's page; `not_shown`: its page is
 * kept but isn't in a window now, or isn't in the user's sight there; `taken_over`: the user has it; `not_local`: it's
 * beyond this computer and its network, or what the command reaches is (a frame of another site's in it);
 * `not_allowed`: a command the app doesn't pass on, or one it refuses as it stands (typing into a secret field, the
 * clipboard's keys); `timeout`: the page didn't answer in time.
 */
export type PageErrorKind = 'no_page' | 'not_shown' | 'taken_over' | 'not_local' | 'not_allowed' | 'timeout'

/**
 * The DevTools commands a session may send, and nothing else: reading the page (its accessibility tree, its layout,
 * a screenshot), acting in it as the user does (trusted input), going somewhere, answering its dialogs, and script in
 * worlds of the session's own (`Page.createIsolatedWorld`; `Runtime.evaluate`, `Runtime.callFunctionOn` and
 * `DOM.resolveNode` only with an execution context it made). No commands for cookies, storage, targets or the browser;
 * script in a world of the session's still reaches what the page's own script can (its DOM, its fields' values, its
 * origin's storage), so a page is only driven where the site rule allows.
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

/** The editing commands a key event may carry (`Input.dispatchKeyEvent`'s `commands`): none that reaches the clipboard. */
export const KEY_COMMANDS: ReadonlySet<string> = new Set(['selectAll', 'undo', 'redo'])

/** A key event as `Input.dispatchKeyEvent` takes it (the parts that say which key). */
export type KeyEvent = { key?: unknown; code?: unknown; windowsVirtualKeyCode?: unknown; modifiers?: unknown }

/**
 * Whether a key event is one that copies, cuts or pastes on some platform, whatever the commands it carries: ⌘ or Ctrl
 * with C, X or V (Shift and Alt too: paste and match style), Ctrl+Insert, Shift+Insert, Shift+Delete, and the keyboards'
 * own Copy, Cut and Paste keys. The clipboard is the user's: what's on it (a password, often) isn't the agent's to read
 * or overwrite.
 */
export function clipboardKey(event: KeyEvent): boolean {
  const bits = typeof event.modifiers === 'number' ? event.modifiers : 0
  const ctrl = (bits & 2) !== 0, meta = (bits & 4) !== 0, shift = (bits & 8) !== 0
  const key = typeof event.key === 'string' ? event.key.toLowerCase() : ''
  const code = typeof event.code === 'string' ? event.code : ''
  const vk = typeof event.windowsVirtualKeyCode === 'number' ? event.windowsVirtualKeyCode : 0
  if (['copy', 'cut', 'paste'].includes(key)) return true
  const letter = code.startsWith('Key') ? code.slice(3).toLowerCase() : key.length === 1 ? key : String.fromCharCode(vk).toLowerCase()
  if ((ctrl || meta) && (['c', 'x', 'v'].includes(letter) || ['c', 'x', 'v'].includes(key) || [67, 86, 88].includes(vk))) return true
  const insert = key === 'insert' || code === 'Insert' || vk === 45
  const del = key === 'delete' || code === 'Delete' || vk === 46
  return (insert && (ctrl || shift)) || (del && shift)
}

/** Whether a field takes what the agent must never type: a password, a one-time code, a card's number or code. */
export function secretField(attributes: Readonly<Record<string, string>>): boolean {
  const type = attributes.type?.toLowerCase()
  const autocomplete = attributes.autocomplete?.toLowerCase() ?? ''
  if (type === 'password' || /\b(one-time-code|current-password|new-password)\b/.test(autocomplete) || /\bcc-/.test(autocomplete)) return true
  // Named as one, without saying so the standard way.
  const named = `${attributes.name ?? ''} ${attributes.id ?? ''}`
  return /(^|[^a-z])(cvc|cvv|csc|otp|one-?time-?code|card-?number|cc-?(num|number|csc|exp))([^a-z]|$)/i.test(named)
}

/** DevTools' flat attribute list (`[name, value, name, value…]`) as a record. */
export function attributesOf(flatList: readonly string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i + 1 < (flatList?.length ?? 0); i += 2) out[flatList![i]!.toLowerCase()] = flatList![i + 1]!
  return out
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/

/**
 * Whether `host` is this computer or on its network: reached over plain `http://`. Loopback, `0.0.0.0` (where dev
 * servers bind and say they are), private and link-local addresses, a tailnet's (100.64.0.0/10), IPv6's loopback,
 * unique local (fc00::/7) and link-local (fe80::/10) ones.
 */
export function isLocalHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '')
  if (name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.local') || name === '[::1]') return true
  if (/^\[f[cd][0-9a-f]{0,2}:/.test(name) || /^\[fe[89ab][0-9a-f]?:/.test(name)) return true
  const ip = IPV4.exec(name)
  if (!ip) return false
  const [a, b] = [Number(ip[1]), Number(ip[2])]
  return name === '0.0.0.0' || a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)
    || (a === 100 && b >= 64 && b <= 127)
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
