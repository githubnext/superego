// Data-only views: UI a daemon half declares as data, which the window draws with its own components. No code of
// the extension's runs in the window, so a view from a remote machine or a project's profile needs no consent to run
// code there. What one shows is blocks (blocks.ts), the schema agents draw with: text, a list, a table, inputs, and
// buttons that run the extension's own actions on its machine, with that machine's authority. The window checks the
// declarations (packages/app data-view-check.ts) and the blocks (`blockErrors`) as they land.

/** The live value every daemon publishes its extensions' data views in (`value.watch`), as `DataViewInfo[]`. */
export const DATA_VIEWS = 'view.list'

/**
 * The core's live value of the extensions the user installed on a machine that have a UI half (`ProfileRef[]`, each
 * `extension: true`): the window installs their UI as the app's, drawn for the threads that have them.
 */
export const INSTALLED_UIS = 'extensions.uis'

/**
 * The core's live value of the project profiles allowed to run on a machine (`profile.allow`), each by its folder and
 * the hash it was allowed at (`{ dir, hash }[]`): changed by an allow from anywhere (a window, the command line), so the
 * window loads a project's profile, and its spaces, as soon as it's allowed.
 */
export const PROFILES_ALLOWED = 'profile.allowed'

/**
 * What a thread's agent asks the user to allow (`profile.requestAllow`), oldest first, in the thread's scope; the action
 * that answers one (`{ id, allow }`, the user's consent: a window's alone); and the read of one of its files (`{ id, index }`).
 */
export const PROFILE_APPROVALS = 'profile-approvals.waiting'
export const PROFILE_APPROVAL_ANSWER = 'profile-approvals.answer'
export const PROFILE_APPROVAL_FILE = 'profile-approvals.file'
/** One of them: the project's profile `name` in `dir`, and every file allowing it covers (a path in `dir`, or absolute outside it). */
export type ProfileApproval = { id: string; at: number; name: string; dir: string; files: string[] }
/** A file of one as it was when asked: its text (`cut`: only its start), or that it isn't text. */
export type ProfileApprovalFile = { text: string; cut?: boolean } | { binary: true }

/** One temporary local project approval, or null. expiresAt is Unix milliseconds. */
export const PROFILE_DEVELOPMENT = 'profile.development'
export type ProfileDevelopment = { dir: string; name: string; hash: string; expiresAt: number }
/** Invalidate profile UI on change, including denial. A signal, never permission to load remote UI. */
export const PROFILE_CHANGED = 'profile.changed'
export type ProfileChange = { revision: number; dir?: string; error?: string }

/** The machine setting of the user's default profile: what new threads start with where their project has none of its own. */
export const DEFAULT_PROFILE_SETTING = 'profile.default'

/** The places a data view can be drawn in: beside the thread, a pane. */
export type DataPlace = 'beside' | 'pane'
export const DATA_PLACES: DataPlace[] = ['beside', 'pane']

/** The glyphs a data view can take, by name: its tab's. */
export const DATA_ICONS = ['list', 'table', 'folder', 'file', 'bell', 'check', 'gear', 'globe', 'sparkle', 'terminal', 'wrench', 'chats', 'archive', 'columns', 'play', 'stop'] as const
export type DataIcon = (typeof DATA_ICONS)[number]

/**
 * A data view, as a daemon half declares it (`superego.view`). What it shows is blocks (`Block[]`; `[]` or null:
 * nothing yet), read from a live value of the extension's or a method of its:
 * - a `window` view (beside every thread, the same whichever is shown): the value is the blocks; the method is called with `{}`
 * - a `thread` view (beside the thread, or a pane): the value is a scoped value, each thread's blocks in its
 *   scope (or a plain value holding each thread's by its id; the window watches only that thread's); the method is
 *   called with `{ thread }`
 * A method is read again as the thread moves on (a window view: as any thread on the machine does), and after one of
 * the view's buttons ran. Its buttons run this extension's actions (`<name>.<action>`, exposed to the UI), with their
 * `params` and the inputs' values by id; a thread view's say their thread in `params`. Blocks bind to nothing: to
 * change what it shows, set the value again (the inputs keep what the user typed).
 */
export type DataView = {
  title: string
  icon?: DataIcon
  context: 'window' | 'thread'
  /** The places it can be drawn in. A `window` view fits `beside`; a `thread` view, `beside` and `pane`. */
  fits: DataPlace[]
  /** Where it goes unless the user's layout says otherwise; none: not placed, offered in the pane menu's More views. */
  default?: DataPlace | DataPlace[] | false
  /** On a phone, where it goes by default instead. */
  narrow?: DataPlace | DataPlace[] | false
  /** Order among the views in a place (100 when unset). */
  order?: number
  /** Its blocks' source: a live value of this extension's (`<name>.<key>`), or a method of its. One of the two. */
  value?: string
  method?: string
  /** A `thread` view that fits `pane`: what it shows, for the agent's pane_open (unset: the agent isn't told of it). */
  about?: string
}

/** A data view as the window is told of it: its id, the extension it's of, and (a profile's) the profiles' folders. */
export type DataViewInfo = DataView & { id: string; extension: string; profiles?: string[] }

/**
 * The places that went with the rail in 5.73 (the sidebar is the core's): a data view's are dropped as it's declared
 * (`withoutGonePlaces`), and one that fits only those is refused.
 */
export const GONE_DATA_PLACES: readonly string[] = ['sidebar', 'rail', 'drawer']

const gone = (place: string) => GONE_DATA_PLACES.includes(place)
const kept = <P,>(placement: P | P[] | false | undefined): P | P[] | false | undefined => {
  if (!Array.isArray(placement)) return typeof placement === 'string' && gone(placement) ? undefined : placement
  const left = placement.filter((p) => !gone(p as string))
  return left.length ? left : undefined
}

/** `view` without the places that are gone (`GONE_DATA_PLACES`): its defaults' too, none left where those were all. */
export function withoutGonePlaces(view: DataView): DataView {
  const { default: placed, narrow, ...rest } = view
  const at = kept(placed)
  const phone = kept(narrow)
  return { ...rest, fits: view.fits.filter((p) => !gone(p)), ...(at !== undefined ? { default: at } : {}), ...(phone !== undefined ? { narrow: phone } : {}) }
}

/**
 * Why a data view's declaration can't be taken, if it can't: a message for the extension's author. The places that
 * are gone don't count (`withoutGonePlaces`), unless they're all it fits.
 */
export function dataViewProblem(view: DataView): string | undefined {
  if (!view.title) return 'needs a title'
  if (view.context !== 'window' && view.context !== 'thread') return 'needs a context, window or thread'
  if (!Array.isArray(view.fits) || !view.fits.length) return 'fits no place'
  const fits = view.fits.filter((p) => !gone(p))
  if (!fits.length) return `fits only ${view.fits.join(', ')}, gone in 5.73: make it a pane`
  // A pane is a thread's.
  const bad = fits.find((p) => !DATA_PLACES.includes(p) || (view.context === 'window' && p === 'pane'))
  if (bad) return `can't be drawn in ${bad}${view.context === 'window' ? ' (a window view fits beside)' : ' (a thread view fits beside and pane)'}`
  if (Boolean(view.value) === Boolean(view.method)) return 'needs one source: a value or a method'
  if (view.icon && !DATA_ICONS.includes(view.icon)) return `has no icon ${view.icon}`
  return undefined
}
