// Transports to a daemon. Locally, its unix socket. Elsewhere, `ssh -T <target> <command>`, where the command
// (`<id> connect --start` by default) splices stdio to that machine's daemon, or any command doing the same (`via`).
// ssh does all authentication; transports parse nothing but lines.
import { spawn, spawnSync } from 'node:child_process'
import { connectSocket, dataDirOwner, homePath, isListening, ownerName } from '@superegotools/daemon/client'
import { lineSplitter, RpcError, RpcPeer } from '@superegotools/protocol'
import type { Transport } from './link.ts'
import { remoteCommand, type AppConfig } from '@superegotools/protocol'
import { apartArgs, classifySsh, controlPath, linkArgs, tailscaleAuthUrl } from './ssh.ts'
import type { MachineConfig } from './shared.ts'

export type { Transport } from './link.ts'

const windows = process.platform === 'win32'
/** How long a transport's program has to end once it's asked to, before it's made to. */
const KILL_AFTER = 5_000

/**
 * The daemon on this computer, at `socket`. `start` launches one when nothing answers (how depends on the client: the
 * app runs Electron as Node, the CLI runs Node, so it is the caller's), and says whether it's still on its way: it's
 * waited for until it listens or isn't coming. With its data folder, `dataDir`, one that holds the folder and doesn't
 * listen (stuck starting, or stopping) is named in the failure.
 */
export async function openLocal(socket: string, start?: () => () => boolean, dataDir?: string): Promise<Transport> {
  if (start && !(await isListening(socket))) {
    const coming = start()
    while (!(await isListening(socket)) && coming()) await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const { peer, socket: conn } = await connectSocket(socket).catch((error: unknown) => {
    const owner = dataDir && dataDirOwner(dataDir)
    if (!owner) throw error
    throw new Error(`${ownerName(owner)} holds ${homePath(dataDir)} but isn't listening on ${socket}`, { cause: error })
  })
  return { peer, closed: new Promise((resolve) => conn.once('close', () => resolve())), close: () => conn.destroy() }
}

/** A configured machine, by its route. With `dataDir`, ssh rides the shared master there when a login made one. */
export const openMachine = (config: MachineConfig, app: AppConfig, dataDir?: string) =>
  config.via ? openVia(config.via) : openSsh(config.target, config.command ?? remoteCommand(app), dataDir && controlPath(dataDir, config.target))

/** A machine an extension owns, by its route: nothing of this computer's is forwarded there (`apartArgs`). */
export const openApart = ({ via, target, command }: Pick<MachineConfig, 'via' | 'target' | 'command'>, app: AppConfig) =>
  via ? openVia(via) : openStdio('ssh', ['-T', ...apartArgs(), '--', target, command ?? remoteCommand(app)])

/** The arguments of `ssh` for a link to `target` running `command`. */
export const sshLinkArgs = (target: string, command: string, control?: string) => ['-T', ...linkArgs(control), '--', target, command]

export function openSsh(target: string, command: string, control?: string): Promise<Transport> {
  return openStdio('ssh', sshLinkArgs(target, command, control))
}

/** A machine behind any shell command that pipes stdin and stdout to a daemon. */
export function openVia(command: string): Promise<Transport> {
  // On Windows, cmd.exe reads the command, given as it was written (verbatim: Node's quoting is for programs, not cmd).
  if (windows) return openStdio(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], true)
  return openStdio('/bin/sh', ['-c', command])
}

/** The commands running for open transports, killed with this process: none outlives the client that started it. */
const running = new Set<() => void>()
let reaping = false

function openStdio(program: string, args: string[], verbatim = false): Promise<Transport> {
  const name = program === 'ssh' ? 'ssh' : 'via'
  return new Promise((resolve, reject) => {
    // A process group of its own, so closing kills all of it: a via command's own children too (`sh -c` runs them), which
    // would otherwise keep the pipes open, and this process with them. With no terminal of its own, ssh can't prompt.
    // Windows has no process groups (`detached` there is a console window of its own): its tree is killed by pid instead.
    const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: !windows, windowsHide: true, windowsVerbatimArguments: verbatim })
    let stderr = ''
    let authUrl: string | undefined
    const authListeners = new Set<(url: string) => void>()
    const onAuthUrl = (listener: (url: string) => void) => {
      if (authUrl) listener(authUrl)
      authListeners.add(listener)
      return () => { authListeners.delete(listener) }
    }
    const peer = new RpcPeer((line) => !child.stdin.writable || child.stdin.write(line))
    child.stdin.on('drain', () => peer.drain())
    child.stdout.setEncoding('utf8')
    // Login banners and other noise are not JSON-RPC; the peer skips lines it can't parse.
    child.stdout.on('data', lineSplitter((line) => peer.receive(line)))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-2000)
      if (name === 'ssh' && !authUrl) {
        const found = tailscaleAuthUrl(stderr)
        if (found) {
          authUrl = found
          for (const listener of authListeners) listener(found)
        }
      }
    })
    // Writes after it ended (EPIPE) are expected: the close below says why it ended.
    child.stdin.on('error', () => {})
    let ended = false
    let killing: ReturnType<typeof setTimeout> | undefined
    // Until its pipes close, not only until it exits: what it left running holds them.
    const kill = () => {
      if (ended || !child.pid) return
      if (windows) {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        return
      }
      try {
        const group = -child.pid
        process.kill(group, 'SIGTERM')
        // One that won't end when asked would hold the connection open, and whoever waits for it to close.
        killing ??= setTimeout(() => { try { if (!ended) process.kill(group, 'SIGKILL') } catch { /* Gone meanwhile (ESRCH). */ } }, KILL_AFTER)
        killing.unref?.()
      } catch {
        // No such group (ESRCH): all of it has exited already, and only the pipes' close is still to come.
      }
    }
    const closed = new Promise<void>((done) => child.once('close', (code) => {
      ended = true
      clearTimeout(killing)
      running.delete(kill)
      const why = stderr.trim().split('\n').filter(Boolean).at(-1)
      // ssh's own words for a failed login or host key become kinds a link can act on.
      const known = name === 'ssh' ? classifySsh(stderr, code) : undefined
      if (known) peer.close(new RpcError(known.kind, known.message))
      else peer.close(new RpcError(name, why ? (why.startsWith(`${name}:`) ? why : `${name}: ${why}`) : `${name} exited with ${code}`))
      done()
    }))
    child.once('error', (error) => reject(new RpcError(name, `Could not run ${program}: ${error.message}`)))
    child.once('spawn', () => {
      running.add(kill)
      if (!reaping) {
        reaping = true
        process.once('exit', () => { for (const each of running) each() })
      }
      resolve({ peer, closed, close: kill, ...(name === 'ssh' ? { onAuthUrl } : {}) })
    })
  })
}
