// Run as an AppImage, the app starts with the AppImage's environment: its runtime sets APPIMAGE (the file), APPDIR
// (where it's mounted, a /tmp/.mount_* folder), ARGV0 and OWD, and its AppRun puts the mount first in PATH,
// LD_LIBRARY_PATH, XDG_DATA_DIRS and GSETTINGS_SCHEMA_DIR. That's for the app's own start. Everything the app starts
// would inherit it: the daemon, and from it every agent and terminal (where it confuses the user's tools: mise, a
// library the AppImage carries loaded into their programs, `superego` found inside the mount). So the app leaves it
// at its start, as it leaves its own variables (start.ts), and keeps only where the AppImage is, for whatever needs
// it (an updater replaces that file).

/** What the AppImage runtime sets. */
const OWN = ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD'] as const
/** The lists AppRun puts the mount into. */
const LISTS = ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR'] as const

/**
 * `env` without the AppImage's additions: its own variables gone, and the mount's entries out of the lists (a list
 * left empty goes too). Unchanged when it isn't an AppImage's (no APPDIR).
 */
export function withoutAppImage(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const mount = env.APPDIR?.replace(/\/+$/, '')
  if (!mount) return env
  const inMount = (entry: string) => entry === mount || entry.startsWith(`${mount}/`)
  const clean: NodeJS.ProcessEnv = { ...env }
  for (const key of OWN) delete clean[key]
  for (const key of LISTS) {
    const value = clean[key]
    if (value === undefined) continue
    const kept = value.split(':').filter((entry) => entry && !inMount(entry))
    if (kept.length) clean[key] = kept.join(':')
    else delete clean[key]
  }
  return clean
}

/**
 * Take the AppImage's environment out of this process's, before anything is started from it. Returns the AppImage's
 * path, when it runs as one.
 */
export function leaveAppImage(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const appImage = env.APPDIR ? env.APPIMAGE : undefined
  const clean = withoutAppImage(env)
  if (clean === env) return appImage
  for (const key of Object.keys(env)) if (!(key in clean)) delete env[key]
  Object.assign(env, clean)
  return appImage
}
