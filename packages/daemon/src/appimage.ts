// Run as an AppImage, a process starts with the AppImage's environment: its runtime sets APPIMAGE (the file), APPDIR
// (where it's mounted, a /tmp/.mount_* folder), ARGV0 and OWD, and electron-builder's AppRun puts the mount first in
// PATH, LD_LIBRARY_PATH, XDG_DATA_DIRS and GSETTINGS_SCHEMA_DIR, and the system's data folders last in XDG_DATA_DIRS.
// That's for the process's own start. Everything it starts would inherit it: the daemon, and from it every agent and
// terminal (where it confuses the user's tools: mise, a library the AppImage carries loaded into their programs,
// `superego` found inside the mount, desktop files read twice). So the app, the daemon and the command line leave it as
// they start, and keep only where the AppImage is. AppRun only adds to the lists' ends, so what's left between is the
// user's own value.
//
// The mount is no place to run anything from that outlives the process the AppImage started: it's unmounted once that
// process (and whatever inherited the runtime's keepalive pipe from it) exits, and an update replaces the file it came
// from. What runs on its own (the daemon, its successor, the command line) runs from the AppImage file instead
// (`appImageCommand`): mounted again, for as long as it runs, and whatever version the file is by then.
//
// That needs FUSE: the AppImage's runtime is static (electron-builder's `toolsets.appimage`, package.ts), so any
// setuid `fusermount` (FUSE 3's or 2's) and /dev/fuse do, no libfuse. Without them the runtime can only extract the
// AppImage (`--appimage-extract-and-run`, or APPIMAGE_EXTRACT_AND_RUN set): into one folder per AppImage, shared by
// every process run that way, and deleted as any of them exits, so the command line exiting would take the daemon's
// and the app's files away. Nothing here runs the AppImage extracted: `appImageCommand` mounts it whatever the user's
// environment says (`withoutInherited`), and the app run extracted with no FUSE to mount it says so and quits (start.ts). The tar.gz is the
// package for a computer without FUSE.
//
// Nor does anything started from the AppImage keep another's mount: a process run from one holds files of its mount
// open that it doesn't close as it starts another (the mount's folder, Electron's V8 snapshot), and the mount is only
// unmounted lazily, so the app's would live, and the AppImage file it came from with it (one an update replaced), for
// as long as the daemon it started did. What starts from the AppImage closes what it inherited first (`withoutInherited`).
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** What the AppImage runtime sets. */
const OWN = ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD'] as const
/** The lists AppRun puts the mount into. */
const LISTS = ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR'] as const
/** A file's setuid bit (Node's fs.constants has none). */
const SETUID = 0o4000
/** What AppRun appends to XDG_DATA_DIRS, after the user's own (or nothing). */
const DATA_DIRS_SUFFIX = ['/usr/share/gnome', '/usr/local/share/', '/usr/share/']

/**
 * `env` without the AppImage's additions: its own variables gone, the mount's entries out of the lists, and AppRun's
 * system folders off the end of XDG_DATA_DIRS (each copy of them: a daemon an older build started, every start adding
 * them again, had several). A list left empty goes too: the user had none. Unchanged when it isn't an AppImage's (no
 * APPDIR).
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
    const kept = value.split(':').filter((entry) => !inMount(entry))
    if (key === 'XDG_DATA_DIRS') {
      const n = DATA_DIRS_SUFFIX.length
      while (kept.length >= n && DATA_DIRS_SUFFIX.every((dir, i) => kept[kept.length - n + i] === dir)) kept.length -= n
    }
    if (kept.some(Boolean)) clean[key] = kept.join(':')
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

/** Whether this process runs from an AppImage extracted (`--appimage-extract-and-run`), not mounted: before `leaveAppImage`. */
export function appImageExtracted(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.APPIMAGE && env.APPDIR && /(^|\/)appimage_extracted_[^/]*\/?$/.test(env.APPDIR))
}

/**
 * Why the AppImage's runtime couldn't mount it in `env`, as the runtime looks: no /dev/fuse, or no setuid-root
 * `fusermount*` on the PATH (unless FUSERMOUNT_PROG names one). Undefined when it could.
 */
export function fuseMissing(env: NodeJS.ProcessEnv = process.env, devFuse = '/dev/fuse'): string | undefined {
  if (!existsSync(devFuse)) return `There's no ${devFuse}`
  if (env.FUSERMOUNT_PROG) return undefined
  for (const dir of (env.PATH ?? '').split(':').filter(Boolean)) {
    let names: string[]
    try { names = readdirSync(dir) } catch { continue }
    for (const name of names.filter((name) => name.startsWith('fusermount'))) {
      try {
        const stat = statSync(join(dir, name))
        if (stat.uid === 0 && stat.mode & SETUID) return undefined
      } catch { /* gone, or unreadable: not this one */ }
    }
  }
  return 'There\'s no fusermount on the PATH'
}

/**
 * The command that runs `entry`, a file of the app's build (out/main/<entry>: `daemon.js`, `cli.js`), on the Electron
 * in the AppImage `appImage` as Node, with ELECTRON_RUN_AS_NODE=1 in its environment. The AppImage mounts itself for it,
 * never extracted (APPIMAGE_EXTRACT_AND_RUN is taken out: see the top), and runs its AppRun, which runs the Electron
 * with the arguments: Node's `-e` finds the entry in the mount (APPDIR, so it's whichever version the file is now) and
 * runs it with the arguments after `--` (`process.argv` as if Node ran the entry by its path). AppRun adds
 * `--no-sandbox` (which Node refuses as an option) before them all where the system has no user namespaces, unless
 * it's among them already: it is, and the entry never sees it. It holds nothing of the mount it was started from
 * (`withoutInherited`).
 */
export function appImageCommand(appImage: string, entry: string): string[] {
  return withoutInherited([appImage, '-e', appImageLoader(entry), '--', NO_SANDBOX])
}

/** Bash: close every descriptor this shell has past stdio. */
export const CLOSE_INHERITED = 'for fd in /proc/$$/fd/*; do fd=${fd##*/}; case $fd in *[!0-9]*|0|1|2) ;; *) eval "exec $fd>&-" ;; esac; done 2>/dev/null'

/**
 * `command` (an AppImage's), run by bash once it has closed every descriptor it inherited past stdio, and with no
 * APPIMAGE_EXTRACT_AND_RUN: mounted, holding nothing of the mount of what started it. Bash, which the AppImage's AppRun
 * needs anyway: sh (dash) can't close a descriptor past 9.
 */
export function withoutInherited(command: readonly string[]): string[] {
  return ['/bin/bash', '-c', `${CLOSE_INHERITED}; unset APPIMAGE_EXTRACT_AND_RUN; exec "$@"`, 'bash', ...command]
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
