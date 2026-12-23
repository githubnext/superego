// Thread commands: start/new, open, threads/ls, snooze, unsnooze, unread, send, read.
import { resolve } from 'node:path'
import { isListening } from '@superegotools/daemon/client'
import {
  RpcError, statusShape, STATUS_WORDS, unreadThreads,
  type AppConfig, type Hello, type MethodName, type ThreadInfo,
} from '@superegotools/protocol'
import { readThread } from '../read.ts'
import { rejectedOn, stateOf, table, type CliRuntime, type Machine } from '../runtime.ts'
import { parseWhen } from '../when.ts'

export async function startThread(
  rt: CliRuntime,
  args: { dir?: string; machine?: string; prompt?: string; profile?: string; worktree?: boolean; open: boolean },
) {
  const machine = await rt.resolveMachine(args.machine)
  // A local directory is resolved here; on another machine it is passed as given, or left to that daemon's default.
  const cwd = machine.remote ? args.dir : resolve(args.dir ?? '.')
  // Actions take their parameters by name; thread.start picks the folder's profile unless one is named.
  const thread = await rt.runAction<ThreadInfo>(machine, 'thread.start', {
    ...(cwd ? { cwd } : {}),
    ...(args.profile ? { profile: args.profile } : {}),
    ...(args.prompt ? { prompt: args.prompt } : {}),
    ...(args.worktree ? { options: { worktrees: true } } : {}),
  })
  if (args.open) rt.openInApp(machine.id, thread.id)
  rt.print({ machine: machine.id, ...thread }, () => {
    // Its worktree, as the worktrees extension says.
    const tree = thread.facts?.worktrees as { branch: string } | undefined
    const where = tree ? `its worktree ${thread.cwd} (branch ${tree.branch})` : thread.cwd
    if (args.open) console.log(`Opened thread ${thread.id} in ${where}${machine.remote ? ` on ${machine.label}` : ''}`)
    else console.log(thread.id)
  })
}

export async function openCommand(rt: CliRuntime, id: string | undefined, machineName?: string) {
  if (!id) throw new RpcError('usage', `${rt.app.id} open <thread>`)
  const machine = await rt.resolveMachine(machineName)
  await rt.on(machine, async (call, hello) => {
    // A snoozed one too: opening it brings it back (the window marks it seen).
    const lists = [await call('thread.list', {}), ...hello.features?.includes('thread-snooze') ? [await call('thread.list', { snoozed: true })] : []]
    if (!lists.flat().some((s) => s.id === id)) throw new RpcError('not_found', `No thread ${id} on ${machine.label}`)
  })
  return rt.openInApp(machine.id, id)
}

/** Refused where the machine's daemon can't snooze threads (`thread-snooze`): older than this command line. */
function assertSnoozes(hello: Hello, machine: Machine, app: AppConfig) {
  if (!hello.features?.includes('thread-snooze')) {
    throw new RpcError('unsupported', `${machine.label}'s ${app.name} can't snooze threads`, { hint: 'Update it first.' })
  }
}

/** How long a thread is snoozed for, as the threads list says it: until when, or until it's needed. */
const snoozedFor = (thread: ThreadInfo) =>
  thread.snoozed?.until === undefined ? 'Until needed' : `Until ${new Date(thread.snoozed.until).toLocaleString()}`

export async function threadsCommand(rt: CliRuntime, machineName?: string, { archived = false, snoozed = false } = {}) {
  if (archived && snoozed) throw new RpcError('usage', `${rt.app.id} threads [--archived|--snoozed]: an archived thread isn't snoozed`)
  const machine = await rt.resolveMachine(machineName)
  const { list, rejected } = await rt.on(machine, async (call, hello) => {
    if (snoozed) assertSnoozes(hello, machine, rt.app)
    return {
      list: await call('thread.list', archived ? { archived: true } : snoozed ? { snoozed: true } : {}),
      rejected: archived || snoozed ? [] : await rejectedOn(call),
    }
  })
  rt.print(list, () => {
    if (!list.length) console.log(snoozed ? `No snoozed threads on ${machine.label}` : `No threads on ${machine.label}. Start one with: ${rt.app.id}`)
    else table(list.map((s: ThreadInfo) => [s.id, snoozed ? snoozedFor(s) : stateOf(s), s.title, s.cwd]))
    rt.sayRejected(rejected, machine)
  })
}

/** Snooze a thread (`thread.snooze`), until `until` (parseWhen's) or until it's needed. */
export async function snoozeCommand(rt: CliRuntime, id: string | undefined, until: string | undefined, machineName?: string) {
  if (!id) throw new RpcError('usage', `${rt.app.id} snooze <thread> [--until <when>]`)
  const at = until === undefined ? undefined : parseWhen(until)
  if (until !== undefined && at === undefined) throw new RpcError('usage', `--until ${until}: a while (30m, 2h, 3d), a time (9:00, 2pm), tomorrow [9:00], or a date to come`)
  const machine = await rt.resolveMachine(machineName)
  const snoozed = await rt.on(machine, async (call, hello) => {
    assertSnoozes(hello, machine, rt.app)
    return await call('action.run', { id: 'thread.snooze', params: { thread: id, ...(at !== undefined ? { until: at } : {}) }, exposure: 'cli' }) as NonNullable<ThreadInfo['snoozed']>
  })
  rt.print({ thread: id, ...snoozed }, () => console.log(`Snoozed thread ${id} ${snoozed.until === undefined ? 'until it needs you' : `until ${new Date(snoozed.until).toLocaleString()}`}`))
}

/** Bring a snoozed thread back (`thread.unsnooze`). */
export async function unsnoozeCommand(rt: CliRuntime, id: string | undefined, machineName?: string) {
  if (!id) throw new RpcError('usage', `${rt.app.id} unsnooze <thread>`)
  const machine = await rt.resolveMachine(machineName)
  const { unsnoozed } = await rt.on(machine, async (call, hello) => {
    assertSnoozes(hello, machine, rt.app)
    return await call('action.run', { id: 'thread.unsnooze', params: { thread: id }, exposure: 'cli' }) as { unsnoozed: boolean }
  })
  rt.print({ thread: id, unsnoozed }, () => console.log(unsnoozed ? `Thread ${id} is back` : `Thread ${id} wasn't snoozed`))
}

/**
 * The unread threads, the most pressing first (protocol's `unreadThreads`, the app icon's count): this computer's,
 * and those of every machine its daemon reaches and is connected to. Only a running daemon is asked: none is started,
 * so a status bar polling this gets nothing (0) while there's none. `-m`, one machine's only.
 */
export async function unreadCommand(rt: CliRuntime, machineName: string | undefined, countOnly: boolean) {
  const heard: { machine: string; label: string; thread: ThreadInfo }[] = []
  const machine = await rt.resolveMachine(machineName)
  if (machine.remote || await isListening(rt.socket)) {
    await rt.on(machine, async (call) => {
      const add = (id: string, label: string, list: ThreadInfo[]) => { for (const thread of list) heard.push({ machine: id, label, thread }) }
      add(machine.id, machine.label, await call('thread.list', {}))
      if (machine.remote) return
      const { value } = await call('machines.watch', {})
      await Promise.all(value.filter((m) => m.id !== 'local' && m.state === 'connected').map(async (m) => {
        // One that went away since it was listed counts as nothing, and says so: the rest still count.
        const list = await call('relay.call', { machine: m.id, method: 'thread.list', params: {} }).then((list) => list as ThreadInfo[], (error: Error) => {
          console.error(`${rt.app.id}: ${m.label}: ${error.message}`)
          return []
        })
        add(m.id, m.label, list)
      }))
    }, { start: false })
  }
  const found = unreadThreads(heard)
  const threads = found.map(({ machine, thread }) => ({ machine, id: thread.id, title: thread.title, state: thread.status.state }))
  if (countOnly && !rt.json) return void console.log(String(threads.length))
  rt.print({ count: threads.length, threads }, () => {
    if (!found.length) return void console.log('Nothing unread')
    const several = new Set(found.map((f) => f.machine)).size > 1
    table(found.map(({ label, thread }) => [thread.id, stateOf(thread), thread.title, ...(several ? [label] : [])]))
  })
}

export async function sendCommand(rt: CliRuntime, rest: string[], machineName?: string) {
  const [id, ...text] = rest
  if (!id || !text.length) throw new RpcError('usage', `${rt.app.id} send <thread> <text...>`)
  await rt.on(await rt.resolveMachine(machineName), (call) => call('thread.send', { thread: id, text: text.join(' ') }))
  return rt.print({ ok: true }, () => {})
}

/** `read`: where a thread stands and its last answer (read.ts, as MCP's thread_read), with `--wait` once it's done working. */
export async function readCommand(rt: CliRuntime, id: string | undefined, values: { machine?: string; wait?: boolean }) {
  if (!id) throw new RpcError('usage', `${rt.app.id} read <thread> [--wait]`)
  const machine = await rt.resolveMachine(values.machine)
  const read = await rt.on(machine, (call, hello) => readThread((method, params) => call(method as MethodName, params as never) as never, hello, id, { wait: Boolean(values.wait), label: machine.label }))
  rt.print(read, () => {
    const { thread, answer } = read
    // Its status, but when it's done: that's the start of its answer.
    console.log(`${STATUS_WORDS[statusShape({ state: thread.state, ...(thread.kind ? { kind: thread.kind } : {}) })]}${thread.status && thread.state !== 'done' ? `: ${thread.status}` : ''} · ${thread.title || '(untitled)'}`)
    console.log(answer ? `\n${answer}` : '\n(No answer yet)')
  })
  // It stopped on an error: say so to a script.
  if (read.thread.state === 'error') process.exitCode = 1
}
