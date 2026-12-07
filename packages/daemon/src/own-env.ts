// The variables the app and the daemon have that aren't the user's: Electron's (run as Node, the dev server's
// renderer, Windows' console) and those Chromium sets for its own process on Linux (the desktop entry its windows
// belong to, no accessibility bridge, its font backend). A shell, agent or program started for the user doesn't get
// them: Chrome or VS Code started from a terminal would take Superego's desktop entry, GTK apps would lose
// accessibility, and Electron apps would run as Node.

/** The variables that are the app's and the daemon's own, never passed on. */
export const OWN_VARIABLES: readonly string[] = [
  'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'ELECTRON_NO_ATTACH_CONSOLE',
  'CHROME_DESKTOP', 'NO_AT_BRIDGE', 'FC_FONTATIONS',
]

const own = new Set(OWN_VARIABLES)

/** Whether `key` is one of the app's and the daemon's own variables (`OWN_VARIABLES`). */
export const isOwnVariable = (key: string) => own.has(key)

/** `env`, set values only, without the app's and the daemon's own variables. */
export function withoutOwnVariables(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) if (value !== undefined && !own.has(key)) out[key] = value
  return out
}
