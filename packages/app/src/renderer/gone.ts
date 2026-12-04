// What went from the UI extension API in 5.73 with the rail, the extensions' sidebars and spaces, kept as stubs that
// refuse with a word on what to do instead: an extension written before still loads, and what it called says so on its
// row in Settings (Extensions, or Profiles for a profile's UI) rather than "superego.space is not a function".

/** The version they went in. */
export const GONE_IN = '5.73'

/** What calling one says. */
export const goneWord = (name: string) => `${name} is gone in ${GONE_IN}: make it a pane`

/** The API's methods that went (`superego.space`). */
export const GONE_METHODS = ['space'] as const

/** A view's fields that went: a view with one is still taken, the field said to be gone. */
export const GONE_VIEW_FIELDS = ['railButton', 'useSteps', 'useCovers', 'action', 'withoutSidebar'] as const

/** The exports that went, by the module a profile's UI imports them from: their stubs keep its imports linking. */
export const GONE_EXPORTS: Record<'superego/ui' | 'superego/unstable', readonly string[]> = {
  'superego/ui': ['RailButton', 'useRailShortcut', 'useSpaceTitle'],
  'superego/unstable': ['useSpace', 'useProjectSpaces'],
}

/** A stub of `name` that refuses with `goneWord`, called or drawn. */
export const goneStub = (name: string) => () => { throw new Error(goneWord(name)) }

/** `module`'s stubs, by name: what's spread under its live exports. */
export const goneExports = (module: keyof typeof GONE_EXPORTS): Record<string, () => never> =>
  Object.fromEntries(GONE_EXPORTS[module].map((name) => [name, goneStub(name)]))
