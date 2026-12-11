// The app's command line on the PATH, from Settings → App & CLI → Command line: `~/.local/bin/<id>`. A packaged app writes a script
// that runs the CLI built into it (out/main/cli.js) on its own Electron as Node; run from a checkout, it links the app's
// bin, as `pnpm link:cli` does. Not from an app macOS runs translocated (translocation.ts): the script would run it from
// a temporary copy, gone after the next restart. From an AppImage, the script runs the CLI from the AppImage file, not
// the app's mount (a /tmp/.mount_* folder, gone once the app quits): the file an update replaces in place.
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { appImageCommand, askLoginShell, withoutOwnVariables } from '@superegotools/daemon/client'
import type { AppConfig } from '@superegotools/protocol'
import type { CommandLineInfo } from '../shared/bridge.ts'

export type CommandLineOptions = {
  app: AppConfig
  /** The app's directory (Electron's `app.getAppPath()`): the checkout's app, or the bundle's app.asar. */
  appPath: string
  packaged: boolean
  /** The executable a script runs the CLI on: the packaged app's own. */
  executable: string
  /** The AppImage the app runs from (its `executable` is in the AppImage's mount): the script runs the CLI from it. */
  appImage?: string
  /** Run by macOS from a temporary copy: nothing to install until it's moved to Applications. */
  translocated?: boolean
  home?: string
  /** The user's login shell, asked what it would run; unset, nobody is asked. */
  shell?: string
}

export function commandLine({ app, appPath, packaged, executable, appImage, translocated = false, home = homedir(), shell }: CommandLineOptions) {
  const path = join(home, '.local', 'bin', app.id)

  /** What belongs at `path`: a script's text, or a link's target. */
  function wanted(): { kind: 'script'; script: string } | { kind: 'link'; target: string } | null {
    if (packaged) {
      const cli = join(appPath, 'out', 'main', 'cli.js')
      return existsSync(cli) ? { kind: 'script', script: script(app, appImage ? appImageCommand(appImage, 'cli.js') : [executable, cli]) } : null
    }
    let pkg: { bin?: string | Record<string, string> }
    try { pkg = JSON.parse(readFileSync(join(appPath, 'package.json'), 'utf8')) as typeof pkg } catch { return null }
    const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[app.id]
    return bin ? { kind: 'link', target: join(appPath, bin) } : null
  }

  function state(): CommandLineInfo['state'] {
    let stat
    try { stat = lstatSync(path) } catch { return 'missing' }
    const want = wanted()
    if (!want) return 'other'
    if (want.kind === 'link') return stat.isSymbolicLink() && readlinkSync(path) === want.target ? 'installed' : 'other'
    return stat.isFile() && readFileSync(path, 'utf8') === want.script ? 'installed' : 'other'
  }

  // A login shell is slow to start: asked once, and again after a change, or after it didn't answer.
  let found: Promise<Which> | undefined
  const lookup = () => found ??= (shell ? which(shell, app.id) : Promise.resolve({ found: path })).then((answer) => {
    if ('error' in answer) found = undefined
    return answer
  })

  return {
    path,
    async info(): Promise<CommandLineInfo> {
      const now = state()
      const info: CommandLineInfo = { path, kind: wanted()?.kind ?? null, state: now, ...(translocated ? { translocated } : {}) }
      if (now !== 'installed') return info
      const answer = await lookup()
      if ('error' in answer) return { ...info, lookupError: answer.error }
      return answer.found === path ? info : { ...info, shadowed: answer.found }
    },
    /** Put this app's command at `path`, over whatever is there. */
    install() {
      if (translocated) throw new Error(`Move ${app.name} to Applications first: from a temporary folder, the command would stop working`)
      const want = wanted()
      if (!want) throw new Error(packaged ? `This build of ${app.name} has no command line` : `${app.name}'s package.json names no bin for ${app.id}`)
      mkdirSync(join(home, '.local', 'bin'), { recursive: true })
      rmSync(path, { force: true })
      if (want.kind === 'link') symlinkSync(want.target, path)
      else writeFileSync(path, want.script, { mode: 0o755 })
      found = undefined
    },
    /** Take it away, if it's this app's. */
    uninstall() {
      if (state() === 'installed') rmSync(path, { force: true })
      found = undefined
    },
  }
}

/** The script a packaged app installs: its CLI on its own Electron as Node, by `command` (the executable, the CLI's file). */
export function script(app: AppConfig, command: string[]): string {
  return `#!/bin/sh
# ${app.name}'s command line, installed from its Settings: the copy inside the app, so it updates with it.
ELECTRON_RUN_AS_NODE=1 exec ${command.map(quote).join(' ')} "$@"
`
}

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

/** What a login shell runs for a name: its path, null for nothing; or why the shell didn't say. */
type Which = { found: string | null } | { error: string }

/** What `name` is to a login, interactive shell (where PATH is set up). */
async function which(shell: string, name: string): Promise<Which> {
  // Between markers: an interactive shell's startup files may print what they like.
  const mark = '__superego_which__'
  const { stdout, error } = await askLoginShell(shell, `printf '${mark}%s${mark}' "$(command -v ${name})"`, { env: withoutOwnVariables(process.env) })
  const match = stdout.match(new RegExp(`${mark}(.*?)${mark}`))
  if (match) return { found: match[1] || null }
  const why = `Couldn't ask your login shell (${shell}) where ${name} is: ${error ?? 'it printed nothing'}`
  console.error(why)
  return { error: why }
}
