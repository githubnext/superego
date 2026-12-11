// Which install of the app owns this computer: the one whose code its daemon, its service and its command line
// (`~/.local/bin/<id>`) run. An install is where that code is: an app (a macOS .app, an AppImage, a Linux package's
// folder) or a checkout. Two installs sharing a computer fight over its one daemon (each starting its own as the other's
// restarts), so a client checks that what runs is its own install's, and says so when it isn't (`foreignParts`).
//
// The app checks as it links to this computer's daemon (and offers to take the rest over); `<id> daemon status` says
// the same. Each passes the command it would run the daemon with, and what the running daemon said it runs (`hello`'s
// `machine.command`).
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import type { AppConfig } from '@superegotools/protocol'
import { isDefaultInstance, serviceCommand, serviceInstalled, servicePath, type ServiceContext } from './service.ts'

/**
 * The install `command` runs from: the app or checkout holding the code it runs (its script, a .js or .ts file, or an
 * AppImage), else its program. Undefined for a command that names no path.
 *
 * - `/Applications/Superego.app/Contents/Resources/app.asar/out/main/daemon.js` → `/Applications/Superego.app`
 * - `/opt/Superego/resources/app.asar/out/main/daemon.js` → `/opt/Superego`
 * - `~/dev/superego/app/src/daemon.ts`, `~/dev/superego/app/out/main/daemon.js` → `~/dev/superego`
 * - an AppImage's command (`appImageCommand`) → the AppImage file
 *
 * Its folders as they really are: a checkout reached through a link (`~/dev` → `/Volumes/dev`) is one install, however
 * a command names it. The file itself isn't followed: a link to it is a copy of its own (a test's stand-in app).
 */
export function installOf(command: readonly string[]): string | undefined {
  const paths = command.flatMap((word) => word.match(/\/[^\s'"]+/g) ?? [])
  // appImageCommand: bash running the AppImage, `-e` and the loader after it.
  const appImage = command[0]?.endsWith('bash') && command[1] === '-c' && command[3] === 'bash' ? command[4] : undefined
  const code = appImage ?? paths.findLast((path) => /\.(m?js|ts)$/.test(path)) ?? paths[0]
  if (!code) return undefined
  const path = real(resolve(code))
  const bundle = path.match(/^(.*?\.app)(\/|$)/)
  if (bundle) return bundle[1]
  const packaged = path.indexOf(`${sep}resources${sep}app.asar`)
  if (packaged > 0) return path.slice(0, packaged)
  const checkout = path.match(/^(.*?)\/(app|packages)\/(src|out|bin|[^/]+\/src)\//)
  if (checkout) return checkout[1]
  return path
}

/** `path` with its folders' links followed, as far as they're there (not inside an asar, nor of a deleted install). */
function real(path: string): string {
  let dir = dirname(path)
  let rest = basename(path)
  while (dir !== dirname(dir) && !existsSync(dir)) {
    rest = join(basename(dir), rest)
    dir = dirname(dir)
  }
  try { return join(realpathSync(dir), rest) } catch { return path }
}

/**
 * A running daemon's install that's no install at all now: macOS's temporary copy of this same app (translocation,
 * gone once that copy quits), or one deleted since. That daemon is only out of date: restarting it runs this install's.
 */
function stale(install: string, mine: string | undefined): boolean {
  if (/\/AppTranslocation\/[^/]+\/d\//.test(install)) return Boolean(mine) && basename(install) === basename(mine!)
  return !existsSync(install)
}

/**
 * What `~/.local/bin/<id>` runs: a link's target, or the words of its script's last `exec`. Undefined when there's none,
 * or it says nothing that can be read.
 */
export function commandLineCommand(path: string): string[] | undefined {
  let stat
  try { stat = lstatSync(path) } catch { return undefined }
  if (stat.isSymbolicLink()) return [resolve(dirname(path), readlinkSync(path))]
  let text
  try { text = readFileSync(path, 'utf8') } catch { return undefined }
  const exec = text.split('\n').filter((line) => !line.trimStart().startsWith('#')).map(shellWords).findLast((words) => words.includes('exec'))
  return exec && exec.slice(exec.indexOf('exec') + 1)
}

/** A line's words as sh reads them: quotes ('…', "…", and \ outside them) taken off, `$` left as it is. */
function shellWords(line: string): string[] {
  const words: string[] = []
  let word: string | undefined
  for (let at = 0; at < line.length; at++) {
    const c = line[at]!
    if (/\s/.test(c)) { if (word !== undefined) words.push(word); word = undefined; continue }
    word ??= ''
    if (c === "'") { const end = line.indexOf("'", at + 1); word += line.slice(at + 1, end < 0 ? undefined : end); at = end < 0 ? line.length : end }
    else if (c === '"') {
      for (at++; at < line.length && line[at] !== '"'; at++) word += line[at] === '\\' && at + 1 < line.length ? line[++at] : line[at]
    } else if (c === '\\') word += line[++at] ?? ''
    else word += c
  }
  if (word !== undefined) words.push(word)
  return words
}

/** Where `~/.local/bin/<id>` is. */
export const commandLinePath = (app: AppConfig, home = homedir()) => join(home, '.local', 'bin', app.id)

/** A part of this computer's Superego that another install has: what it is, the install, and the file that says so. */
export type ForeignPart =
  | { part: 'service'; install: string; file: string; command: string[] }
  | { part: 'daemon'; install: string; command: string[] }
  | { part: 'command-line'; install: string; file: string }

/**
 * The parts of this computer's Superego another install than `ours` (the command this install runs the daemon with)
 * has: an installed service running another's daemon, the running daemon (`running`, its command as its hello said) of
 * another (not one of a temporary copy of this app, or of an install since deleted: that's merely out of date), and a
 * command line running another's. Empty when it's all this install's, or not there. A copy with a data
 * dir or socket of its own (tests) has no service or command line of the computer's: only its daemon is looked at.
 */
export function foreignParts(context: ServiceContext, { ours, running }: { ours: readonly string[]; running?: readonly string[] }): ForeignPart[] {
  const mine = installOf(ours)
  const other = (command: readonly string[] | undefined) => {
    const install = command && installOf(command)
    return install && install !== mine ? install : undefined
  }
  const parts: ForeignPart[] = []
  if (serviceInstalled(context)) {
    const command = serviceCommand(context)
    const install = other(command)
    if (install) parts.push({ part: 'service', install, file: servicePath(context), command: command! })
  }
  const daemon = other(running)
  if (daemon && !stale(daemon, mine)) parts.push({ part: 'daemon', install: daemon, command: [...running!] })
  if (isDefaultInstance(context.app)) {
    const file = commandLinePath(context.app, context.home)
    const install = other(commandLineCommand(file))
    if (install) parts.push({ part: 'command-line', install, file })
  }
  return parts
}

/** A path for people: under the home folder as `~/…`. */
export function homePath(path: string, home = homedir()): string {
  return path === home ? '~' : path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path
}
