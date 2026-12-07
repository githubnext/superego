// Run as an AppImage, a process starts with the AppImage's environment: its runtime sets APPIMAGE (the file), APPDIR
// (where it's mounted, a /tmp/.mount_* folder), ARGV0 and OWD, and its AppRun puts the mount first in PATH,
// LD_LIBRARY_PATH, XDG_DATA_DIRS and GSETTINGS_SCHEMA_DIR. That's for the process's own start. Everything it starts
// would inherit it: the daemon, and from it every agent and terminal (where it confuses the user's tools: mise, a
// library the AppImage carries loaded into their programs, `superego` found inside the mount). So the app, the daemon
// and the command line leave it as they start, and keep only where the AppImage is.
//
// The mount is no place to run anything from that outlives the process the AppImage started: it's unmounted once that
// process (and whatever inherited the runtime's keepalive pipe from it) exits, and an update replaces the file it came
// from. What runs on its own (the daemon, its successor, the command line) runs from the AppImage file instead
// (`appImageCommand`): mounted again, for as long as it runs, and whatever version the file is by then.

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
 * path, when it runs as one. Run without FUSE (`--appimage-extract-and-run`: APPDIR is the copy it extracted), what
 * runs from the AppImage is to be extracted too, as APPIMAGE_EXTRACT_AND_RUN says to its runtime: it's left in the
 * environment, for every AppImage started from here.
 */
export function leaveAppImage(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const appImage = env.APPDIR ? env.APPIMAGE : undefined
  const extracted = Boolean(env.APPDIR && /(^|\/)appimage_extracted_[^/]*\/?$/.test(env.APPDIR))
  const clean = withoutAppImage(env)
  if (clean === env) return appImage
  for (const key of Object.keys(env)) if (!(key in clean)) delete env[key]
  Object.assign(env, clean)
  if (extracted) env.APPIMAGE_EXTRACT_AND_RUN = '1'
  return appImage
}

/**
 * The command that runs `entry`, a file of the app's build (out/main/<entry>: `daemon.js`, `cli.js`), on the Electron
 * in the AppImage `appImage` as Node, with ELECTRON_RUN_AS_NODE=1 in its environment. The AppImage mounts itself for it
 * and runs its AppRun, which runs the Electron with the arguments: Node's `-e` finds the entry in the mount (APPDIR, so
 * it's whichever version the file is now) and runs it with the arguments after `--` (`process.argv` as if Node ran the
 * entry by its path). AppRun adds `--no-sandbox`, which Node refuses as an option, before them all unless it's among
 * them already: it is, and the entry never sees it.
 */
export function appImageCommand(appImage: string, entry: string): string[] {
  return [appImage, '-e', appImageLoader(entry), '--', NO_SANDBOX]
}

const NO_SANDBOX = '--no-sandbox'

/** The `-e` code `appImageCommand` runs (CommonJS): the entry in the mount, with the arguments it would have run with. */
export function appImageLoader(entry: string): string {
  return [
    `const entry = process.env.APPDIR + ${JSON.stringify(`/resources/app.asar/out/main/${entry}`)}`,
    // [execPath, '--no-sandbox', ...args] → [execPath, entry, ...args]; and nothing it forks runs this again.
    `process.argv.splice(1, 1, entry)`,
    `process.execArgv.length = 0`,
    `import(require('node:url').pathToFileURL(entry).href).catch((error) => { console.error(error); process.exit(1) })`,
  ].join('; ')
}
