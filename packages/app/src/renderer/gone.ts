// What went from the UI extension API: with the one sidebar (5.73: the rail, the extensions' sidebars and spaces; 5.75:
// the Threads list's folds, order and last threads), and with cards (5.83: asks). Kept as stubs that refuse with a word
// on what to do instead: an extension written before still loads, and what it called says so on its row in Settings
// (Extensions, or Profiles for a profile's UI) rather than "superego.space is not a function", or reading undefined.

/** When something went, and what to do instead. */
export type Went = { in: string; instead: string }

/** The version the rail, the extensions' sidebars and spaces went in. */
export const GONE_IN = '5.73'

const PANE: Went = { in: GONE_IN, instead: 'make it a pane' }
const ORDER: Went = { in: GONE_IN, instead: 'the sidebar keeps its own order' }
const SORTED: Went = { in: '5.75', instead: 'the sidebar keeps its own order' }
const FOLDS: Went = { in: '5.75', instead: 'the sidebar folds its own projects' }
const NARROWED: Went = { in: '5.75', instead: 'the sidebar says what a narrowing hides' }
const OPEN: Went = { in: '5.75', instead: 'a window action\'s openProject(id) opens a project as its row does' }
const LISTED: Went = { in: '5.75', instead: 'a window action\'s projectsShown() lists the sidebar\'s projects' }
const GROUPED: Went = { in: '5.75', instead: 'useProjects().projects (a window action\'s c.projects) has every machine\'s threads by project' }
const UNREAD: Went = { in: '5.75', instead: 'the protocol\'s unreadThreads (then waitingThreads) over useProjects().projects' }
const HELD: Went = { in: '5.75', instead: 'the sidebar\'s order doesn\'t move as threads work' }
const CARDS: Went = { in: '5.83', instead: 'use cards' }
const THREAD_CARDS: Went = { in: '5.83', instead: 'use useThreadCards' }

/** What calling or reading one says. */
export const goneWord = (name: string, went: Went = PANE) => `${name} is gone in ${went.in}: ${went.instead}`

/** The API's methods that went (`superego.space`), and when. */
export const GONE_METHODS: Readonly<Record<string, Went>> = { space: PANE, asks: CARDS }

/** A view's fields that went: a view with one is still taken, the field said to be gone. */
export const GONE_VIEW_FIELDS = ['railButton', 'useSteps', 'useCovers', 'action', 'withoutSidebar'] as const

/** The exports that went, by the module a profile's UI imports them from: their stubs keep its imports linking. */
export const GONE_EXPORTS: Record<'superego/ui' | 'superego/unstable', Readonly<Record<string, Went>>> = {
  'superego/ui': { RailButton: PANE, useRailShortcut: PANE, useSpaceTitle: PANE, useThreadAsks: THREAD_CARDS },
  'superego/unstable': {
    useSpace: PANE, useProjectSpaces: PANE, SORT: ORDER, GROUP_BY_NAME: ORDER, sortOf: SORTED,
    useFold: FOLDS, fold: FOLDS, shownRows: FOLDS, NarrowedFooter: NARROWED, showProject: OPEN,
    groupProjects: GROUPED, unreadList: UNREAD,
  },
}

/** What `useProjects()` gave that went. */
export const GONE_FROM_PROJECTS: Readonly<Record<string, Went>> = { sidebar: LISTED, lastThread: OPEN, hold: HELD }

/** What a window action's context had that went. */
export const GONE_FROM_CONTEXT: Readonly<Record<string, Went>> = { sidebar: LISTED, lastThread: OPEN, fold: FOLDS }

/** A stub of `name` that refuses with `goneWord`, called or drawn. */
export const goneStub = (name: string, went?: Went) => () => { throw new Error(goneWord(name, went)) }

/** `module`'s stubs, by name: what's spread under its live exports. */
export const goneExports = (module: keyof typeof GONE_EXPORTS): Record<string, () => never> =>
  Object.fromEntries(Object.entries(GONE_EXPORTS[module]).map(([name, went]) => [name, goneStub(name, went)]))

/**
 * `target` with `gone`'s fields as getters that refuse with the word (`of`: what they were read from, `useProjects()`):
 * reading one throws rather than giving undefined. Not enumerable, so spreading or listing it never reads them.
 */
export function withGone<T extends object>(target: T, gone: Readonly<Record<string, Went>>, of: string): T {
  for (const [field, went] of Object.entries(gone)) {
    Object.defineProperty(target, field, { get: () => { throw new Error(goneWord(`${of}.${field}`, went)) }, enumerable: false, configurable: true })
  }
  return target
}
