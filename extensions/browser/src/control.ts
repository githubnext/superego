// Who has a Browser pane's page, and what the user can do about it: the one place that says so, for whatever draws it
// (the pane, its card minimized, a phone). Worked out (`controlOf`) from what each party knows for sure:
//
// - the app showing the page (`PageHere`: its web view's events): who has it here now, and whether the agent may use the
//   site it's on. Only the desktop's own page has these; a framed one, or one another computer shows, has none. One no
//   window here has drawn yet (the agent opened it out of sight) has a `PageHere` that doesn't say who has it;
// - the daemon, live: the pages its agent holds, the step it's on, and a picture of the page after its last one (LIVE);
//   and those the user has, as the apps connected to it say (TAKEN);
// - the thread, over restarts (KEPT): the sites refused there, and how each page was left;
// - what waits on the user: the browser's own asks (ASKS), and the thread's status (any question at all).
//
// Nothing is worked out from words: not from a question's, a message's or the page's.
import { siteOf, type PageSite, type Status } from '@superegotools/protocol'
import { TOOLS, type BrowserTool, type SiteAsk, type StepImage } from './shared.ts'

/** The pages the agent holds now, by pane, in the thread's scope; none, `{}`. */
export const LIVE = 'browser.live'
export type LivePages = Record<string, LivePage>
/** A page the agent holds: on which computer, whether no window shows it there, its newest step, and how the page was after it. */
export type LivePage = { host: string; unseen: boolean; step?: Step; preview?: StepImage }
/** A step by its tool alone: never what it typed, ran or went to, nor the page's words. */
export type Step = { tool: BrowserTool; state: 'working' | 'done' | 'failed' }

/**
 * The pages the user has now, by pane, in the thread's scope, and on which computer: as its app says, connected. One left
 * so (`PaneHold`) and not here isn't known: its app went (or the daemon just started), and may still have it.
 */
export const TAKEN = 'browser.taken'
export type TakenPages = Record<string, string>

/** What's kept with the thread, in its scope: null until it's read (then nothing is known of its refusals). */
export const KEPT = 'browser.kept'
export type Kept = { refused?: string[]; holds?: Record<string, PaneHold> }
/**
 * How a pane's page was left: the user took it over, on `host` (`taken`; `wanted`, and the agent has been refused it
 * since); they handed it back (`handedBack`), until the agent's next run; or the agent was stopped having used it
 * (`stopped`). Gone once the agent has the page again.
 */
export type PaneHold = { state: 'taken' | 'wanted' | 'handedBack' | 'stopped'; host?: string }

/**
 * Hand a pane's page back: `{ thread, pane }`, the user's alone. Answered once the app where they have it said they no
 * longer do (else it fails, saying why), with what telling the agent to go on takes then (`HandedBack`).
 */
export const HAND_BACK = 'browser.handBack'
export type HandedBack = { next: Next }
/**
 * How the agent is told to go on: with a message in the thread (`message`), or, as it waits for an answer
 * (`question`), by the user answering that themselves. Never answered for them.
 */
export type Next = 'message' | 'question'
export const nextOf = (status: Status): Next => status.state === 'blocked' ? 'question' : 'message'

/** The page as this window's app has it: who has it (null: nobody; none: this window hasn't heard), and whether the agent may use its site. */
export type PageHere = { by?: 'agent' | 'user' | null | undefined; access?: PageSite }

export type BrowserMode =
  /** The agent asks to use a site, or to put files into a page there (`ask`). */
  | 'site' | 'upload'
  /** The agent has the page: at work, or waiting on the user (a question in the thread). */
  | 'driving' | 'waiting'
  /** The user has it: and the agent hasn't asked for it since, or has, and was refused. */
  | 'taken' | 'blocked'
  /** Nobody has it: handed back and the agent not gone on, the agent stopped, its site refused, or none of these. */
  | 'handedBack' | 'stopped' | 'refused' | 'idle'

export type BrowserControl = {
  mode: BrowserMode
  /** Who has the page, and whether that's in this window's app; `host`, the computer it's on, where that's known. */
  by?: 'agent' | 'user'
  here: boolean
  host?: string
  /**
   * The user took it over on `host`, and whether they still have it isn't known: the app there isn't connected. Nobody is
   * said to have it (no `by`), and handing it back fails until it is.
   */
  unknown?: true
  /** The site the page is on (none: this computer or its network), and what the agent may do there, only where it's known. */
  site?: string
  access?: 'allowed' | 'refused'
  ask?: SiteAsk
  /** The agent's newest step, and a picture of the page after it, only while it has the page. */
  step?: Step
  preview?: StepImage
  next: Next
}

export function controlOf({ pane, url, page, computer, live, taken, kept, asks, status }: {
  pane: string
  /** Where the pane points, for its site until the page has loaded. */
  url?: string | undefined
  /** None: the page isn't this app's to say (a browser's, a phone's). */
  page?: PageHere | undefined
  /** This computer's name, as the daemon's `host` says it. */
  computer?: string | undefined
  live: LivePages | null | undefined
  taken: TakenPages | null | undefined
  kept: Kept | null | undefined
  asks: readonly SiteAsk[]
  status: Status
}): BrowserControl {
  const held = live?.[pane]
  const hold = kept?.holds?.[pane]
  const elsewhere = (at: string | undefined) => !page || at === undefined || at.toLowerCase() !== computer?.toLowerCase()
  // Said to be held on this computer, the app here knows better, where this window has heard from it: it may have been
  // restarted since.
  const heldAt = (at: string | undefined) => at !== undefined && (page?.by === undefined || elsewhere(at))
  const theirs = taken?.[pane]
  const by = page?.by ?? (heldAt(held?.host) ? 'agent' : heldAt(theirs) ? 'user' : undefined)
  const at = by === 'agent' ? held?.host : by && theirs
  const here = Boolean(page?.by) || !elsewhere(at)
  const unknown = !by && theirs === undefined && (hold?.state === 'taken' || hold?.state === 'wanted') && elsewhere(hold.host)
  const host = here ? computer : at ?? (unknown ? hold?.host : undefined)

  const site = page?.access?.site ?? (page?.access?.allowed || !url ? undefined : siteOf(url))
  const refused = site !== undefined && Boolean(kept?.refused?.includes(site))
  const access = refused ? 'refused' as const : site !== undefined && kept && page?.access?.site && page.access.allowed ? 'allowed' as const : undefined
  const next = nextOf(status)
  const ask = asks.find((a) => a.pane === pane || a.also?.includes(pane))

  const mode = ((): BrowserMode => {
    if (ask) return ask.files ? 'upload' : 'site'
    if (by === 'agent') return next === 'question' ? 'waiting' : 'driving'
    if (by === 'user') return hold?.state === 'wanted' ? 'blocked' : 'taken'
    if (hold?.state === 'handedBack' && status.state !== 'working') return 'handedBack'
    if (hold?.state === 'stopped') return 'stopped'
    return refused ? 'refused' : 'idle'
  })()
  // A picture only while the agent has the page, of a site it may still use.
  const drawn = by === 'agent' && !refused && page?.access?.allowed !== false ? held?.preview : undefined
  return {
    mode, here, next, ...(by ? { by } : {}), ...(host ? { host } : {}), ...(unknown ? { unknown } : {}), ...(site ? { site } : {}), ...(access ? { access } : {}), ...(ask ? { ask } : {}),
    ...(by === 'agent' && held?.step ? { step: held.step } : {}), ...(drawn ? { preview: drawn } : {}),
  }
}

/** A step in words, as it's done, under way, or having failed. */
const STEPS: Record<BrowserTool, [done: string, working: string, failed: string]> = {
  [TOOLS.snapshot]: ['Read the page', 'Reading the page', "Couldn't read the page"],
  [TOOLS.click]: ['Clicked', 'Clicking', "Couldn't click"],
  [TOOLS.type]: ['Typed in a field', 'Typing in a field', "Couldn't type"],
  [TOOLS.press]: ['Pressed a key', 'Pressing a key', "Couldn't press a key"],
  [TOOLS.navigate]: ['Loaded a page', 'Loading a page', "Couldn't load a page"],
  [TOOLS.screenshot]: ['Took a screenshot', 'Taking a screenshot', "Couldn't take a screenshot"],
  [TOOLS.select]: ['Chose in a list', 'Choosing in a list', "Couldn't choose in a list"],
  [TOOLS.hover]: ['Pointed at something', 'Pointing at something', "Couldn't point at something"],
  [TOOLS.scroll]: ['Scrolled', 'Scrolling', "Couldn't scroll"],
  [TOOLS.upload]: ['Used a file field', 'Using a file field', "Couldn't use a file field"],
  [TOOLS.dialog]: ['Answered a dialog', 'Answering a dialog', "Couldn't answer a dialog"],
  [TOOLS.wait]: ['Waited for the page', 'Waiting for the page', 'Waited in vain'],
  [TOOLS.console]: ['Read the console', 'Reading the console', "Couldn't read the console"],
  [TOOLS.network]: ['Read the requests', 'Reading the requests', "Couldn't read the requests"],
  [TOOLS.eval]: ['Ran a script', 'Running a script', "Couldn't run a script"],
}
export const stepLabel = ({ tool, state }: Step): string => STEPS[tool][state === 'done' ? 0 : state === 'working' ? 1 : 2]
