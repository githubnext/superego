// Lead in a real daemon (superego/testing's), on short timers, with the bundled worktrees, agent-ui and thread-tools,
// and its board in a window: what the lead's test files share. Nothing here waits in real time: a lane holds its bash
// call until the test lets it go (`hold`), and a picked answer goes when the test says the undo's time is up (`undo`).
// The bundled extensions come from this repository's workspace (profiles/package.json): a copy of this folder elsewhere
// runs the profile, but not these tests.
import { execFileSync } from 'node:child_process'
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect } from 'vitest'
import type { DaemonApi, DaemonExtension, MachineEntry, ThreadInfo } from 'superego'
import { daemonMachine, mountUi, testDaemon, type TestDaemon, type TestMachine, type TestWindow } from 'superego/testing'
// The bundled extensions Lead works with, as the app sets them up.
import worktrees from '@superegotools/worktrees/daemon'
import agentUi from '@superegotools/agent-ui/daemon'
import decisions from '@superegotools/decisions/daemon'
import agentUiWindow from '@superegotools/agent-ui/ui'
import threadTools from '@superegotools/thread-tools/daemon'
import threadReports, { threadReports as reporting } from '@superegotools/thread-reports/daemon'
import { leadBoard, type Later } from '../board.tsx'
import type { LeadOptions } from '../lead.ts'

const here = new URL('.', import.meta.url).pathname
const source = (file: string) => readFileSync(join(here, '..', file), 'utf8')
/** Lead's daemon half, for a test's own profile to import. */
export const LEAD_MODULE = join(here, '..', 'lead.ts')

/** `entry` and every local `./…` module it transitively imports, so temp profile dirs stay in sync with `board.tsx`. */
function uiSources(entry: string): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (file: string) => {
    if (file in files) return
    const text = source(file)
    files[file] = text
    for (const [, dep] of text.matchAll(/\bfrom\s+['"]\.\/([^'"]+)['"]/g)) walk(dep!)
  }
  walk(entry)
  return files
}

/** The profile as it ships, its daemon half on the test's timers. */
export const profile = (options: LeadOptions) => ({
  'profile.ts': source('profile.ts'),
  ...uiSources('board.tsx'),
  'lead.ts': `import { lead } from ${JSON.stringify(LEAD_MODULE)}\nexport default lead(${JSON.stringify(options)})\n`,
})
/** The profile as it ships, with its state to read (`lead.saved`) and patch (`lead.edit`: a null value removes its key). */
export const editable = (options: LeadOptions) => ({
  ...profile(options),
  'lead.ts': `import { lead } from ${JSON.stringify(LEAD_MODULE)}
const shipped = lead(${JSON.stringify(options)})
export default { ...shipped, setup(api) {
  const stored = api.state()
  api.method('lead.saved', ({ id }) => stored.get(id))
  api.method('lead.edit', ({ id, patch }) => stored.update(id, (s) => Object.fromEntries(Object.entries({ ...s, ...patch }).filter(([, v]) => v !== null))))
  return shipped.setup(api)
} }`,
})
/** Faults at dispatch, reply and registration, with real thread and profile stores. */
export const interrupted = (cut: 'before' | 'local' | 'remote' | 'registration' | 'refusal') => ({
  ...profile({}),
  'lead.ts': `import { lead } from ${JSON.stringify(LEAD_MODULE)}
import { RpcError } from 'superego'
const cut = '${cut}'
const shipped = lead({ tickMs: 100, cap: 1 })
export default { ...shipped, setup(api) {
  let offline = false
  const stored = api.state()
  api.method('lead.saved', ({ id }) => stored.get(id))
  return shipped.setup({ ...api,
    state: () => ({ ...stored, update(id, edit) {
      return stored.update(id, previous => {
        const next = edit(previous)
        if (cut === 'registration' && offline && next?.remote && !previous?.remote) throw new Error('Registration write failed')
        return next
      })
    } }),
    threads: { ...api.threads, async start(args) {
      if (cut === 'before' && args.title === 'B') throw new Error('Interrupted before dispatch')
      const lane = await api.threads.start(args)
      if (cut === 'local') throw new RpcError('no_model', 'Local reply lost')
      return lane
    } },
    machines: { ...api.machines, async call(link, method, params) {
      if (offline && method === 'thread.history') throw new Error('Offline until restart')
      if (cut === 'refusal' && method === 'thread.start' && params.title === 'Bad') {
        params.options.worktrees.base = 'refs/missing'
      }
      const result = await api.machines.call(link, method, params)
      if (method === 'thread.start') {
        offline = params.prompt.startsWith('First')
        if (cut === 'remote') throw new Error('Reply lost')
      }
      return result
    } },
  })
} }`,
})

// For tests that send to a local lane: establish ownership with a real parent's message, without
// a report consuming a scripted answer intended for the lane.
function parentSender() {
  let threads!: DaemonApi['threads']
  const parent: DaemonExtension = { name: 'test-parent', version: '1.0.0', setup(api) { threads = api.threads } }
  return {
    extensions: [reporting({ quietMs: 60_000, maxMs: 60_000 }), parent],
    get threads() { return threads },
  }
}

/** The bundled daemon extensions Lead works with. */
export const bundled = [worktrees, agentUi, decisions, threadTools]

type DaemonOptions = NonNullable<Parameters<typeof testDaemon>[0]>
type UiExtensions = NonNullable<NonNullable<Parameters<typeof mountUi>[0]>['extensions']>

/** A bash command that runs until the test lets it go: `release()`. A lane in it is working, for as long as the test says. */
export type Hold = { command: string; release(): void }

/** The board's undo as the test runs it: each picked answer waits until `due()`, which sends what's waiting. */
export type Undo = { later: Later; waiting(): number; due(): void }

function undoClock(): Undo {
  const waiting = new Set<{ send: () => void; ms: number }>()
  return {
    later(send, ms) {
      const entry = { send, ms }
      waiting.add(entry)
      return () => waiting.delete(entry)
    },
    waiting: () => waiting.size,
    due() {
      const now = [...waiting]
      expect(now.length, 'an answer waiting on its undo').toBeGreaterThan(0)
      // The undo's time: the board's 3s, less the moment it took to get here.
      for (const { ms } of now) expect(ms).toBeGreaterThan(2_000)
      waiting.clear()
      for (const { send } of now) send()
    },
  }
}

/** When a finished plan folds on the board, as the test runs it: `due()` folds every one waiting. */
export type Fold = { later: Later; waiting(): number; due(): void }

function foldClock(): Fold {
  const waiting = new Set<() => void>()
  return {
    later(send) {
      waiting.add(send)
      return () => waiting.delete(send)
    },
    waiting: () => waiting.size,
    due() {
      const now = [...waiting]
      waiting.clear()
      for (const send of now) send()
    },
  }
}

/**
 * A test file's Lead: the daemon and window of its running test (closed after each), and how to start them. `daemon`
 * and `window` are the running test's.
 */
export function leadTest() {
  const cleanups: (() => unknown)[] = []
  /** Each hold's pipe, closed before the daemon is: a command still holding reads its end and finishes. */
  const holds: (() => void)[] = []
  const parent = parentSender()
  const extensions = (more: NonNullable<DaemonOptions['extensions']>) => [
    ...bundled, ...parent.extensions.filter(e => !more.some(m => m.name === e.name)), ...more,
  ]
  const t = {
    get parent() { return parent.threads },
    daemon: undefined as TestDaemon | undefined,
    /** The other machine the lead's daemon reaches (`upWithBox`), named "box". */
    box: undefined as TestDaemon | undefined,
    window: undefined as TestWindow | undefined,
    undo: undoClock(),
    fold: foldClock(),
    cleanups,
    /** Lead's daemon, its profile on `options`' timers, with the model's script and more extensions. */
    up: async (options: LeadOptions, model: DaemonOptions['model'], more: DaemonOptions['extensions'] = [], source = profile(options)) =>
      t.daemon = await testDaemon({ profileName: 'lead', profile: source, model, extensions: extensions(more) }),
    /**
     * Lead's daemon reaching another, "box", whose lanes answer from `boxModel` (with the bundled extensions there too,
     * and Thread reports, which keeps its lanes the lead's): as the Mac's reaches workbox.
     */
    upWithBox: async (options: LeadOptions, model: DaemonOptions['model'], boxModel: DaemonOptions['model'], more: DaemonOptions['extensions'] = [], source = profile(options), boxExtensions: DaemonOptions['extensions'] = []) => {
      t.box = await testDaemon({ model: boxModel, extensions: [worktrees, agentUi, decisions, threadTools, threadReports, ...boxExtensions] })
      t.daemon = await testDaemon({ profileName: 'lead', profile: source, model, extensions: extensions(more), reaches: [{ label: 'box', daemon: t.box }] })
      return { mac: t.daemon, box: t.box }
    },
    /** How many times `text` is in a thread's transcript. */
    said: async (thread: string, text: string) => (await t.daemon!.transcript(thread)).split(text).length - 1,
    lanesOf: async (lead: string) => (await t.daemon!.call<ThreadInfo[]>('thread.list', {})).filter((c) => c.parent === lead),
    /**
     * A window on the lead, its board's undo the test's; reaching box too, where there's one (in colour 4). `extensions`:
     * the window's besides Agent UI's.
     */
    showBoard: async (lead: ThreadInfo, { extensions = [], ...options }: { window?: boolean; extensions?: UiExtensions } = {}) => {
      // Each named by its own daemon id, as the app's are (a project names its conversation on a machine by it).
      const machines = [await asItself(t.daemon!, 'local'), ...t.box ? [await asItself(t.box, 'box', { colour: 4 })] : []]
      t.window = await mountUi({
        machines, extensions: [agentUiWindow, ...extensions], profile: { ref: lead.profile!, extensions: [leadBoard({ later: t.undo.later, fold: t.fold.later })] },
        select: { thread: lead.id }, ...options,
      })
      await t.window.waitForThread(lead.id)
      return t.window
    },
    /**
     * A folder of the test's own, removed after it: tried again a few times, as a git a closed daemon started there (a
     * mirror's push, and the `gc --auto` it sets off) may still be writing in it.
     */
    dir: (prefix: string) => {
      const dir = mkdtempSync(join(tmpdir(), prefix))
      cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
      return dir
    },
    /** A git repository with a commit on main, removed after the test. */
    repo: () => {
      const root = join(t.dir('lead-repo-'), 'main')
      execFileSync('git', ['init', '-q', '-b', 'main', root])
      writeFileSync(join(root, 'a.txt'), 'one\ntwo\n')
      git(root, 'add', '.')
      git(root, 'commit', '-qm', 'a')
      return root
    },
    /**
     * A command that reads a line from a pipe of the test's: it runs until `release()` writes one. The test keeps the
     * pipe open both ways from the start, so neither end waits on the other, and a line written before the command
     * reads it waits in the pipe. Closed after the test, which lets a command still holding go.
     */
    hold: (name: string): Hold => {
      const fifo = join(t.dir('lead-hold-'), name)
      execFileSync('mkfifo', [fifo])
      // Opened to read first, without waiting for a writer, so opening it to write doesn't wait for a reader either.
      const read = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK)
      const write = openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK)
      holds.push(() => { closeSync(write); closeSync(read) })
      return { command: `head -n 1 ${fifo}`, release: () => { writeSync(write, '\n') } }
    },
  }
  afterEach(async () => {
    await t.window?.unmount()
    for (const close of holds.splice(0)) close()
    await t.daemon?.close()
    await t.box?.close()
    for (const cleanup of cleanups.splice(0)) await cleanup()
    t.window = t.daemon = t.box = undefined
    t.undo = undoClock()
    t.fold = foldClock()
  })
  return t
}

/**
 * A test daemon as a window's machine `id`, named by its own daemon id (as the app's are: a lane there names its lead's
 * machine by it), not the made-up one `daemonMachine` gives.
 */
async function asItself(daemon: TestDaemon, id: string, more: Partial<MachineEntry> = {}): Promise<TestMachine> {
  const { sub, value } = await daemon.call<{ sub: string; value: MachineEntry[] }>('machines.watch', {})
  await daemon.call('unwatch', { sub })
  const machine = daemonMachine(daemon, id)
  Object.assign(machine.entry, { machine: value.find((m) => m.id === 'local')!.machine, ...more })
  return machine
}

/** A test daemon's own id (`superego.machine.id`): how a lead keys its lanes there (`remoteKey`). */
export async function daemonId(daemon: TestDaemon) {
  const { sub, value } = await daemon.call<{ sub: string; value: MachineEntry[] }>('machines.watch', {})
  await daemon.call('unwatch', { sub })
  return value.find((m) => m.id === 'local')!.machine!.id
}

/** As long as `n` of the tests' ticks (`tickMs: 100`), for what mustn't happen on them. */
export const ticks = (n: number) => new Promise((r) => setTimeout(r, n * 100))

export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })

/** The project, on mac (its main checkout, where the lead works) and cloned on box; each daemon told it's the project. */
export async function linkedProject(t: ReturnType<typeof leadTest>) {
  const here = t.repo()
  mkdirSync(join(here, '.superego'), { recursive: true })
  writeFileSync(join(here, '.superego', 'project.json'), JSON.stringify({ id: 'remote-lanes' }))
  git(here, 'add', '.')
  git(here, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'project')
  const there = join(t.dir('lead-box-'), 'checkout')
  execFileSync('git', ['clone', '-q', here, there])
  await t.daemon!.dispatch('project.create', { path: here })
  await t.box!.dispatch('project.create', { path: there })
  return { here, there }
}
