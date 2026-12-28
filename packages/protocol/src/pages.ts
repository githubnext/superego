// Pages an app hosts, driven by a daemon: a Browser pane's page, used by the agent through Chrome DevTools Protocol
// commands the app passes on to it. The daemon asks (`page.drive`, a call from the daemon to a client: the first of its
// kind), and the app answers and tells it what the page does (`page.event`, a notification from the client). A client
// says it can host pages in its hello (`features: ['pages']`); browsers (Web access) and phones can't: their pages are
// frames.
//
// The app holds the page, so it holds the rules: only the commands in PAGE_COMMANDS pass; script runs in worlds the
// session made itself, or, deliberately, in a page's own world for a value, on a page on this computer or its network
// only (`Runtime.evaluate` there answers by value only, with no powers beyond the page's: PAGE_WORLD_PARAMS; elsewhere
// it could read or fill in a password field); every frame acted on, read or seen must be one the agent may use: a local
// one (`localPage`), or of a site (`siteOf`) the user let the agent use in that thread (`allow`) or always (in a window
// of the app, for that machine's threads: never a daemon's word); files go
// into a page beyond this computer only as the user says, each time (`upload`); the agent never types into a secret
// field (`secretField`) nor touches the user's clipboard (`clipboardKey`); and a user who takes the page over has it
// until they hand it back. A world of the session's still reads what the page's own script can (its DOM, its field
// values, `document.cookie` without HttpOnly, `localStorage`), but runs only the extension's own script, never the
// agent's. See the browser-driving plan.
import { getDomain } from 'tldts'
import { loopbackOf } from './forward.ts'
import type { Json } from './settings.ts'

/**
 * What a client offers to do for its daemon, said in its hello. `pages`: host pages for `page.drive`; `page-capture`:
 * its `capture` too. `page-machines`: it takes a `page.drive` that says whose machine's page it is (`machine`), passed
 * on by the daemon it's connected to for a machine only that daemon links to. `page-holds`: asked (`held`), it says which
 * pages the user has, and from then on as they take one. `home`: it's the daemon whose machine this
 * is, and takes what a process here asks it (`home.ask`: away.ts's MachineQuestion).
 */
export const CLIENT_FEATURES = ['pages', 'page-capture', 'page-machines', 'page-holds', 'home'] as const
export type ClientFeature = (typeof CLIENT_FEATURES)[number]

/**
 * A page as attaching to it finds it. `unseen`: no window shows it (none is open, or none draws its pane), so the agent
 * uses it out of the user's sight; it changes as a window comes to show it, or stops (`PAGE_EVENTS.seen`). `host`: the
 * computer whose app has it, said by a daemon passing the page on (`page-machines`).
 */
export type PageInfo = { url: string; title: string; unseen?: boolean; host?: string }

/**
 * Where a pane points its page, as the thread's machine has it (`attach`'s `open`): an app without the pane's page
 * opens it there, unseen, to be used (and adopted by the next window to show the pane). A web address (`url`, the
 * machine's own: its `localhost` is forwarded), or one of the thread's HTML files (`path`; another thread's folder's,
 * given `thread`); neither, a blank page.
 */
export type PageOpen = { url?: string; path?: string; thread?: string }

/**
 * Whether an app has a pane's page (`page.drive` `find`), to choose which app to use: `shown` in the user's sight,
 * `drawn` by its pane in a window (behind something now), `kept` (in a window that doesn't draw it now, or in none),
 * `none`.
 */
export type PageFound = { page: 'shown' | 'drawn' | 'kept' | 'none' }

/**
 * What a daemon asks of the page of a thread's pane, in the app that hosts it (`page.drive`). A `session` is the
 * daemon's name for one attachment: `attach` starts it (the page found by its thread and pane, on the machine of the
 * daemon asking), `send` passes a DevTools command to it, `detach` ends it. `handBack`: the user's take-over ends (they
 * handed it back, or a message they sent to the thread says go on), for the thread's pane or all of its panes: answered,
 * the user has none of those here, `true` if they had until then. `held` (`page-holds`): say which of the machine's pages
 * the user has, each as a `PAGE_EVENTS.takenOver` with `PageHeld`, then `PAGE_EVENTS.held`; whoever asked last hears of
 * them from then on, whichever connection they were taken over on.
 *
 * A frame of another site runs in a process of its own (site isolation), with its own DevTools target: `frames` lists
 * those of the page (`PageFrame`), and `send`'s `frame` sends a command to one (its node ids, execution contexts and
 * coordinates its own: a node's box is in the frame's view, from its `<iframe>`'s content box). Input, navigation and
 * screenshots go to the page only: a point in the page lands in a frame as the user's click would. The same rules hold
 * in each frame as in the page.
 *
 * The app may be on another computer than the daemon (the thread's machine): it loads that machine's `localhost`
 * through a forward, and says every address back in the machine's own terms, so the agent sees its own `localhost`.
 * `find` says whether an app has the pane's page (`PageFound`), so the daemon uses the one showing it; one without it
 * opens it unseen, at `attach`'s `open`. `allow` lets the agent use a site in that thread alone, as the user answered
 * the daemon's ask: "Always" is said to the app itself, in its window, never by a daemon. `capture` takes a still of
 * an address on a page of its own, no pane's, under the same rules (`PageCaptureRequest`), from an app that offers
 * `page-capture`.
 */
export type PageDrive =
  | { op: 'attach'; session: string; thread: string; pane: string; open?: PageOpen }
  | { op: 'find'; thread: string; pane: string }
  | { op: 'send'; session: string; method: string; params?: Json; frame?: string }
  | { op: 'frames'; session: string }
  | { op: 'detach'; session: string }
  | { op: 'handBack'; thread: string; pane?: string }
  | { op: 'held' }
  | { op: 'site'; thread: string; url: string }
  | { op: 'allow'; thread: string; site: string }
  | { op: 'answer'; session: string; dialog?: number; accept: boolean; value?: string }
  | { op: 'upload'; thread: string; site: string; files: string[] }
  | ({ op: 'capture'; thread: string } & PageCaptureRequest)

/**
 * A still of a web page to take (`page.drive` `capture`, `superego.pages.capture`): `url` loaded on a page of its own
 * that no window shows, laid out at `width`×`height` CSS pixels, in `scheme` (`prefers-color-scheme`), drawn at `scale`
 * device pixels a CSS pixel, and captured once it has loaded and come to rest, or `timeout` ms have gone (then as it
 * is). Under the same rules as the agent's use of a page in `thread`: the page and every frame in it local to the
 * thread's machine, or of a site the user let the agent use there (else `site_not_allowed`, naming it). The page goes
 * once it's captured.
 */
export type PageCaptureRequest = { url: string; width: number; height: number; scheme?: 'light' | 'dark'; scale?: number; timeout?: number }

/** A still taken (`capture`): a PNG, base64, its size in pixels, and the address it ended at (the machine's own). */
export type PageCapture = { data: string; mimeType: 'image/png'; width: number; height: number; url: string }

/**
 * A frame of the page run apart from it (`page.drive` `frames`): its frame id (what `send`'s `frame` names), its
 * parent frame's (owning its `<iframe>`, in the page or in another such frame), and its address: only its origin when
 * it's of a site the agent may not use (`allowed` false: refused there, `site_not_allowed`, so the user can be asked).
 */
export type PageFrame = { frame: string; parent: string; url: string; allowed: boolean }

/**
 * Whether the agent may use a page at an address in a thread (`site`): `site` is what the user is asked about (none for
 * a local page, nor for one that isn't a web page), `allowed` whether they said yes (in the thread, or always), or
 * needn't (a local page).
 */
export type PageSite = { site?: string; allowed: boolean }

/** The methods a client hosting pages answers (called by the daemon). */
export type PageMethods = {
  /** `machine` (`page-machines`): the machine of the daemon asking, by its link's id, when that isn't the one the client is connected to. */
  'page.drive': { params: PageDrive & { machine?: string }; result: PageInfo | PageSite | PageFrame[] | PageFound | PageCapture | Json | null }
}

/**
 * What a driven page did, for the session attached to it: a DevTools event of a domain the session enabled (Network
 * events without headers or bodies), or the app's own (`PAGE_EVENTS`); `frame`, from a frame run apart (`PageFrame`)
 * rather than the page.
 */
export type PageEvent = { session: string; method: string; params?: Json; frame?: string }

/**
 * The app's own events on a session. `takenOver`: the user took the page (clicked or typed in it, used its toolbar, or
 * Take over), so every command is refused until they hand it back; `handedBack`: they did (heard by the session they
 * took it from, over already); `detached`: the session is
 * over (the pane closed, the page went somewhere else entirely, the app's window closed), `{ reason }`; `blocked`: the
 * page tried to go somewhere the agent may not take it, and didn't (`PageBlocked`); `seen` (`{ unseen }`): a window
 * came to show the page, or none does any more (`PageInfo.unseen`). Of the pages the user has: `takenOver` with
 * `PageHeld` (in a session unknown until then), one said as asked (`held`), or taken with no session on it; `held`
 * (`{ machine, host? }`, of no session), every one was said; `away`, from a daemon passing a page on: the app with it
 * isn't connected, so whether they still have it isn't known.
 */
/**
 * What a session draws in the page for the user (its pointer, an outline), as elements of this name: the app removes
 * them as the session ends (the run over, the page taken over), so they don't outlast the agent's use of it.
 */
export const AGENT_MARKS = 'superego-agent'

export const PAGE_EVENTS = {
  takenOver: 'superego.takenOver', handedBack: 'superego.handedBack', detached: 'superego.detached', blocked: 'superego.blocked',
  dialog: 'superego.dialog', left: 'superego.left', seen: 'superego.seen', held: 'superego.held', away: 'superego.away',
} as const

/** A page the user has: whose machine's (as the app was asked), which pane's, and on which computer (`PageInfo.host`). */
export type PageHeld = { machine: string; thread: string; pane: string; host?: string }

/**
 * The dialog the page's pane shows now (`PAGE_EVENTS.dialog`, `{ dialog }`; null once there's none), drawn in place of
 * a native one: `alert`, `confirm`, `prompt` (`value`, the answer so far) or `beforeunload` (the page asks to stay).
 * The session answers it (`page.drive` `answer`), unless it's a frame's of a site the agent may not use: then its
 * `message` is empty, `url` an origin, and it's the user's. `PAGE_EVENTS.left` (`{ url }`): the page asked to stay as
 * the agent took it elsewhere, and was left.
 */
export type PageDialogInfo = { id: number; type: 'alert' | 'confirm' | 'prompt' | 'beforeunload'; message: string; value?: string; url: string }

/**
 * What the page tried while the agent had it, and wasn't let: open a window (a page's, or a mail app), or
 * go to a page the agent may not use (a link, a redirect, a script): one of a site the user hasn't let it use (`site`).
 * `url` is the address, or only its origin when it's a page the agent may not use.
 */
export type PageBlocked = { what: 'window' | 'navigation'; url: string; site?: string }

/**
 * How `page.drive` fails, by its error's kind. `no_page`: no app shows that pane's page, or can open it; `taken_over`: the user has it;
 * `site_not_allowed`: the page, or what the command reaches (a frame in it, where it would go), is of a site the user
 * hasn't let the agent use in the thread: the error's `data` is `{ site }`, to ask them (`SiteRefusal`);
 * `upload_not_allowed`: files would go into a page beyond this computer and its network, which the user is asked about
 * each time (`page.drive` `upload` is their yes): `data` is `UploadRefusal`;
 * `not_allowed`: a command the app doesn't pass on, or one it refuses as it stands (typing into a secret field, the
 * clipboard's keys, a page that isn't a web page); `timeout`: the page didn't answer in time.
 */
export type PageErrorKind = 'no_page' | 'taken_over' | 'site_not_allowed' | 'upload_not_allowed' | 'not_allowed' | 'timeout'

/** A `site_not_allowed` error's data: the site to ask the user about. */
export type SiteRefusal = { site: string }
/** An `upload_not_allowed` error's data: the files (as the page would get them) and the site to ask the user about. */
export type UploadRefusal = { site: string; files: string[] }

/**
 * The DevTools commands a session may send, and nothing else: reading the page (its accessibility tree, its layout,
 * a screenshot, a response's body), acting in it as the user does (trusted input, files for a file field), going
 * somewhere, and script in worlds of the session's own (`Page.createIsolatedWorld`;
 * `Runtime.evaluate`, `Runtime.callFunctionOn` and `DOM.resolveNode` only with an execution context it made), or in a
 * local page's own world by value (PAGE_WORLD_PARAMS). No request's body (a sign-in's carries the password). No commands for cookies, storage, targets or the browser; script
 * still reaches what the page's own script can (its DOM, its fields' values, its origin's storage), so a page is only
 * driven where the site rule allows.
 */
export const PAGE_COMMANDS: ReadonlySet<string> = new Set([
  'Accessibility.enable', 'Accessibility.disable', 'Accessibility.getFullAXTree', 'Accessibility.getPartialAXTree',
  'DOM.enable', 'DOM.disable', 'DOM.getDocument', 'DOM.describeNode', 'DOM.resolveNode', 'DOM.scrollIntoViewIfNeeded',
  'DOM.getContentQuads', 'DOM.getBoxModel', 'DOM.getNodeForLocation', 'DOM.focus', 'DOM.setFileInputFiles', 'DOM.getFrameOwner',
  'Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.insertText',
  'Page.enable', 'Page.disable', 'Page.navigate', 'Page.reload', 'Page.getNavigationHistory', 'Page.navigateToHistoryEntry',
  'Page.captureScreenshot', 'Page.getLayoutMetrics', 'Page.createIsolatedWorld', 'Page.getFrameTree',
  'Page.setLifecycleEventsEnabled',
  'Runtime.enable', 'Runtime.disable', 'Runtime.evaluate', 'Runtime.callFunctionOn', 'Runtime.releaseObject',
  'Log.enable', 'Log.disable', 'Network.enable', 'Network.disable', 'Network.getResponseBody',
])

/**
 * What `Runtime.evaluate` in a page's own world takes (its default execution context, in a frame on this computer or
 * its network):
 * the script, and how to wait for it. Its answer is by value, never an object to call on; nothing more is passed on:
 * not the console's command line API (its `copy()` writes the clipboard), not a user gesture (which would let the page
 * open windows, or copy), not script its policy (CSP) refuses.
 */
export const PAGE_WORLD_PARAMS: ReadonlySet<string> = new Set(['expression', 'contextId', 'awaitPromise', 'timeout', 'silent'])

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
 * Whether `host` is this computer or on its network: reached over plain `http://`. Loopback however spelt (`loopbackOf`:
 * `0.0.0.0` too, where dev servers bind and say they are), private and link-local addresses, a tailnet's (100.64.0.0/10), IPv6's loopback,
 * unique local (fc00::/7) and link-local (fe80::/10) ones.
 */
export function isLocalHost(host: string): boolean {
  if (loopbackOf(host)) return true
  const name = host.toLowerCase().replace(/\.$/, '')
  if (name.endsWith('.local')) return true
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

/**
 * The site a web page is of, as the user is asked about it: its registrable domain by the Public Suffix List, its
 * private part too (`github.com` for `gist.github.com`; `bbc.co.uk`; `mikker.github.io`, `myapp.up.railway.app`: each
 * name under a host shared by many is someone else's), its address for an IP. A host that is itself a public suffix
 * (`github.io`) is its own site, the narrowest. None for a local page (`localPage`: used without asking) or what isn't
 * a web page.
 */
export function siteOf(url: string): string | undefined {
  const parsed = URL.parse(url)
  if (!parsed || !/^https?:$/.test(parsed.protocol) || localPage(url)) return undefined
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  if (!host || host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return host || undefined
  return getDomain(host, { allowPrivateDomains: true, extractHostname: false }) ?? host
}

/**
 * Whether `site` is one the user can have let the agent use (`siteOf` of its own pages, and not a public suffix: a
 * grant of `up.railway.app` would read as every Railway app). A grant kept under another key (one an older rule made)
 * is dropped, never matched.
 */
export function grantableSite(site: string): boolean {
  if (siteOf(`https://${site}/`) !== site) return false
  return site.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(site) || getDomain(site, { allowPrivateDomains: true, extractHostname: false }) === site
}
