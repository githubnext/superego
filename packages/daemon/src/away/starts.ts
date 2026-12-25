// Threads being started at a place (`thread.start`'s `place`): each a thread of this daemon's (`start.<uuid>`) from the
// moment it's asked for, until it's the real one, on the machine an extension made for it.
//
// A start is `making` until its thread is asked for: it can be given up, or run here instead, and what was made for it is
// then discarded. From `issued`, written before the ask is sent, it can't: the thread may be there, so the same ask
// (`requestId`, the start's id) is made again for as long as it takes. What it became is written in one transaction with
// whose the machine is and where its messages go.
import { randomUUID } from 'node:crypto'
import { isStart, RpcError, START_ID, type Attachment, type HeldMessage, type JobChoice, type MachineKind, type ModelCatalog, type NewThread, type ReturnedMessage, type StartRefused, type ThreadId, type ThreadInfo, type ThreadPlace } from '@superegotools/protocol'
import { checkoutOf, git } from '../git.ts'
import { slugOf, titleOf } from '../names.ts'
import { oneAtATime, requestOf } from '../thread-requests.ts'
import type { Went } from './ended.ts'
import type { JobHandle, PlaceStart } from './extension.ts'
import { LEFT, whileOn, type Failure, type JobRun, type Jobs } from './jobs.ts'
import type { AtMachine, Machines, Owned, Store, Synthetic } from './parts.ts'
import type { Places } from './places.ts'

/** How long a start waits for the extension that offers its place, before it says it isn't on. */
const ABSENT = 60_000
/** Between asks for a thread whose answer never came, the last repeated. */
export const ASK_AGAIN = [5_000, 30_000, 120_000]
/** How long a machine is given to answer each thing it's asked: past it, nobody knows what came of it. */
export const ANSWERING = 3 * 60_000
/** How long nobody may know whether a thread started before that's the user's to say what to do about. */
const UNKNOWN = 10 * 60_000
/** How long one that became a thread is remembered by what it was asked for under, and for windows that weren't there. */
const REMEMBERED = 30 * 24 * 60 * 60_000
/** How often what couldn't be discarded is tried again. */
const DISCARD_AGAIN = 60 * 60_000
/** How long a start that became a thread is still listed, for windows to go over to it. */
const HANDOVER = 10 * 60_000
/** How long what makes a machine is waited for once it's not wanted: then its start goes on without it, and what it makes is deleted once it has stopped. */
const SETTLING = 30_000

/**
 * `place`: a place's id, or (`owned` 0) a kept machine's that sleeps. `params`: as it was asked for, its attachments inline.
 * `commit_id`, `branch`, `own_branch`: what its folder was at, and the branch it's to work on. `machine`, `there`: made,
 * and the folder in it. `sent`: what the thread was asked for with, the same each time. `went`: when it became the thread.
 * `absent`: it failed for its extension not being on, and goes on by itself once it is. A row stays once it's the thread,
 * without its message: asked for again under the same `request`, it's the answer. `forgotten`: its messages are gone with
 * the user, and it stays for what was made for it alone, until that's deleted.
 */
const STARTS = `CREATE TABLE IF NOT EXISTS starts (
  id TEXT PRIMARY KEY, request TEXT, asked TEXT, at INTEGER NOT NULL, title TEXT NOT NULL, cwd TEXT NOT NULL, project TEXT, params TEXT NOT NULL,
  place TEXT NOT NULL, owned INTEGER NOT NULL, words TEXT NOT NULL, repo TEXT, commit_id TEXT, branch TEXT, own_branch TEXT,
  phase TEXT NOT NULL, here INTEGER NOT NULL DEFAULT 0, machine TEXT, there TEXT, sent TEXT, absent INTEGER NOT NULL DEFAULT 0, went INTEGER
) STRICT`
/** What was made for a start that's given up, or run here: on record until there's nothing left of it. */
const DISCARDS = 'CREATE TABLE IF NOT EXISTS discards (start TEXT PRIMARY KEY, place TEXT NOT NULL, extension TEXT NOT NULL, machine TEXT, problem TEXT) STRICT'

type Words = { extension: string; kind: MachineKind; starting: string; failed: string }
type Row = {
  id: string; request: string | null; asked: string | null; at: number; title: string; cwd: string; project: string | null; params: string
  place: string; owned: number; words: string; repo: string | null; commit_id: string | null; branch: string | null; own_branch: string | null
  phase: 'making' | 'issued' | 'moved' | 'cancelled' | 'forgotten'; here: number; machine: string | null; there: string | null; sent: string | null; absent: number; went: number | null
}
type Discard = { start: string; place: string; extension: string; machine: string | null; problem: string | null }
/** `thread.start`'s params once its uploads are inline. */
export type StartParams = Omit<NewThread, 'attachments'> & { attachments?: Attachment[] }

/** The queue of messages held for a start, as the machines' half keeps it: each inside a `Store.transaction`. */
export type StartQueue = {
  /**
   * What's held for the start is held for `to` from now, and sent there in order (this daemon's own thread too:
   * `local`). `refused`: its first message was, `why`: it goes before them all as `failed`, to be taken back.
   */
  move(start: ThreadId, to: ThreadPlace, refused?: { id: string; text: string; attachments: Attachment[]; at: number; why: string }): void
  /** What's held for the start is gone with it. */
  drop(start: ThreadId): void
}

const AGAIN: JobChoice = { id: 'again', label: 'Try again', style: 'primary' }
const DELETE = (noun: string): JobChoice => ({ id: 'delete', label: `Delete the ${noun}`, style: 'danger' })
/** On a kept machine, which isn't its own to delete. */
const LEAVE: JobChoice = { id: 'leave', label: 'Stop waiting' }
const HERE: JobChoice = { id: 'here', label: 'Run on this computer' }
const CANCEL: JobChoice = { id: 'cancel', label: 'Cancel', cancel: true }
/** How many models are offered in place of one that isn't there, before Another model…. */
const OFFERED = 8

/** A start's failure as it's told: `detail` for the user, and which ways on there are. */
class NotStarted extends Error {
  readonly choices: JobChoice[] | undefined
  readonly absent: boolean
  constructor(detail: string, { choices, absent = false, cause }: { choices?: JobChoice[]; absent?: boolean; cause?: unknown } = {}) {
    super(detail, cause === undefined ? undefined : { cause })
    this.choices = choices
    this.absent = absent
  }
}
const NOT_STOPPED = "What was making it hasn't stopped yet"
const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
const LOCAL = 'local'
/** How often, and how far apart, an extension that's there again is asked before it's taken for not being. */
const OWNER_TRIES = 20
const OWNER_WAIT = 250
const UNTITLED = 'New thread'
/** Refused before anything looked at it: no thread was made. */
const REFUSED = new Set(['invalid_params', 'unknown_method', 'unknown_action', 'consent', 'not_exposed', 'not_allowed'])

/** Whether a folder has something to start from: not a repository with no commit yet. */
export async function canStart(cwd: string): Promise<boolean> {
  return !await checkoutOf(cwd) || git(cwd, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']).then(() => true, () => false)
}

/** What a machine answers, in its time: past `ms` nobody knows what came of it, and one that hangs doesn't hold its machine for ever. */
export async function answered<T>(work: Promise<T>, what: string, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_done, fail) => { timer = setTimeout(() => fail(new RpcError('undecided', `It didn't answer ${what} in ${Math.round(ms / 1000)}s`)), ms) })
  try { return await Promise.race([work, late]) } finally { clearTimeout(timer) }
}

export type Starts = ReturnType<typeof createStarts>

export function createStarts({ store, machines, queue, places, jobs, went, madeFor, stop, startHere, projectOf, modelLabel, extensionTitle, times = {} }: {
  store: Store
  machines: Pick<Machines, 'get' | 'entry' | 'exclusive' | 'change'>
  queue: StartQueue
  places: Places
  jobs: Jobs
  went: Went
  /** The machine added for a start, whether or not its extension got to say so. */
  madeFor(start: ThreadId): string | undefined
  /** Have an extension stop a machine of its own. */
  stop(extension: string, machine: string): Promise<unknown>
  /** Start a thread of this daemon's own, as `thread.start` with a `requestId` answers. */
  startHere(params: StartParams): Promise<ThreadInfo | StartRefused>
  /** The project a folder is in: here, or (`machine`) on that one, as it was last known. */
  projectOf(cwd: string, machine?: string): Promise<ThreadInfo['project']>
  /** A model's name here, for one that isn't there. */
  modelLabel(model: string): string | undefined
  extensionTitle(name: string): string
  times?: { absent?: number; askAgain?: number[]; discardAgain?: number; handover?: number; settling?: number; answering?: number; unknown?: number }
}) {
  store.run(STARTS)
  store.run(DISCARDS)
  const { absent = ABSENT, askAgain = ASK_AGAIN, discardAgain = DISCARD_AGAIN, handover = HANDOVER, settling = SETTLING, answering = ANSWERING, unknown = UNKNOWN } = times
  const once = oneAtATime()
  const listeners = new Set<() => void>()
  /** The list as last told, until something changes. */
  let list: ThreadInfo[] | undefined
  const changed = () => { list = undefined; for (const listener of listeners) listener() }
  jobs.onChange(changed)
  const closing = new AbortController()

  const rowOf = (id: string) => store.all<Row>('SELECT * FROM starts WHERE id = ?', id)[0]
  const there = (id: string) => { const row = rowOf(id); if (!row) throw new RpcError('not_found', `No thread ${id}`); return row }
  /** `taken`: its message was taken back, and isn't known to be safe with who took it yet. */
  const paramsOf = (row: Row) => JSON.parse(row.params) as StartParams & { taken?: true }
  const wordsOf = (row: Row) => JSON.parse(row.words) as Words
  const noun = (row: Row) => wordsOf(row).kind.noun

  // ── As a thread ─────────────────────────────────────────────────────────────────────────────────────────────────

  function statusOf(row: Pick<Row, 'id' | 'phase'>): ThreadInfo['status'] {
    if (row.phase === 'moved') return { state: 'idle' }
    const over = row.phase === 'cancelled' || row.phase === 'forgotten'
    const job = jobs.get(over ? leftOf(row.id) : row.id)
    if (!job) return over ? { state: 'idle', msg: 'Not started' } : { state: 'working' }
    if (job.state === 'asking') return { state: 'blocked', kind: 'question', msg: job.title }
    if (job.state === 'failed') return { state: 'error', msg: job.detail ? `${job.title}: ${job.detail}` : job.title }
    return { state: 'working', msg: job.title }
  }
  type Listed = Pick<Row, 'id' | 'at' | 'title' | 'cwd' | 'project' | 'phase'> & { model: string | null; thinking: string | null }
  const LISTED = "SELECT id, at, title, cwd, project, phase, params ->> '$.model' AS model, params ->> '$.thinking' AS thinking FROM starts"
  const infoOf = (row: Listed): ThreadInfo => {
    const { model, thinking } = row
    const now = row.phase === 'moved' ? went.where({ machine: LOCAL, thread: row.id }) : null
    return {
      id: row.id, title: row.title, cwd: row.cwd, createdAt: row.at, activeAt: row.at, status: statusOf(row),
      project: JSON.parse(row.project!) as ThreadInfo['project'],
      ...(model || thinking ? { chosen: { ...(model ? { model } : {}), ...(thinking ? { thinking } : {}) } } : {}),
      ...(now ? { movedTo: now } : {}),
    }
  }
  const infoFor = (id: string) => infoOf(store.all<Listed>(`${LISTED} WHERE id = ?`, id)[0]!)
  const listed = () => list ??= store.all<Listed>(`${LISTED} WHERE phase <> 'moved' OR went > ? ORDER BY at DESC`, Date.now() - handover)
    // One forgotten is there only for what's left of it to be seen.
    .filter((row) => row.phase !== 'forgotten' || jobs.get(leftOf(row.id))).map(infoOf)
  /** One gone over is listed no more once every window has had its time to follow. */
  function letGo(row: Row) {
    if (row.went! + handover < Date.now()) return
    const timer = setTimeout(() => {
      if (closing.signal.aborted) return
      changed()
    }, Math.max(0, row.went! + handover - Date.now()) + 1)
    timer.unref?.()
    closing.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  }

  // ── Asked for ───────────────────────────────────────────────────────────────────────────────────────────────────

  const refOf = (id: string) => `refs/superego/starts/${id}`

  /** What a folder is at: its commit, held for as long as the start needs it, and the branch it has out. */
  async function recordFrom(id: string, cwd: string) {
    const checkout = await checkoutOf(cwd)
    if (!checkout) return {}
    const commit = await git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']).catch((error: unknown) => {
      throw new RpcError('invalid', `${cwd} has no commit to start from`, { hint: `Commit something there first. (${reason(error)})` })
    })
    const branch = await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => undefined)
    await git(cwd, ['update-ref', refOf(id), commit])
    return { repo: checkout.root, commit, branch }
  }
  /** Its commit is on the machine, or not needed: no longer held here. */
  const letGoOf = (row: Row) => {
    if (row.repo) void git(row.repo, ['update-ref', '-d', refOf(row.id)]).catch((error: unknown) => console.error(`Start ${row.id}: letting go of its commit:`, error))
  }

  /** A branch of its own, named for what it's about: no branch here, local or a remote's, nor another start's. */
  async function ownBranch(repo: string, title: string) {
    const refs = (await git(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'])).split('\n').filter(Boolean)
    const taken = [
      ...refs.map((ref) => ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref.slice('refs/remotes/'.length).replace(/^[^/]+\//, '')),
      ...store.all<{ own_branch: string }>('SELECT own_branch FROM starts WHERE repo = ? AND own_branch IS NOT NULL', repo).map((row) => row.own_branch),
    ].map((name) => name.toLowerCase())
    const slug = slugOf(title)
    // One under it (`<name>/…`) takes it too: git keeps the two in the same place.
    for (let n = 1; ; n++) {
      const name = n === 1 ? slug : `${slug}-${n}`
      if (!taken.some((other) => other === name || other.startsWith(`${name}/`))) return name
    }
  }

  /** `thread.start` with a `place`: the start, there at once. */
  function start({ requestId, ...params }: StartParams & { place: string }): Promise<ThreadInfo> {
    const request = requestId ? requestOf(requestId, params) : undefined
    return once(request, async () => {
      const before = request && store.all<Row>('SELECT * FROM starts WHERE request = ?', request.id)[0]
      if (before) {
        if (before.asked !== request.asked) throw new RpcError('conflict', `Request ${request.id} was for something else already (${before.id})`)
        return infoFor(before.id)
      }
      const { place: placeId, cwd, prompt, attachments } = params
      if (params.conversation || params.parent || params.parentAt) throw new RpcError('invalid', "A thread started at a place is no project's conversation, nor another's child")
      if (!cwd) throw new RpcError('invalid', 'A thread at a place starts from a folder: say which (cwd)')
      const place = places.get(placeId)
      const kept = place ? undefined : machines.get(placeId)
      if (!place && !kept) throw new RpcError('not_found', `No place ${placeId} here`, { hint: 'The extension that offers it may be off.' })
      if (kept?.reserved) throw new RpcError('busy', putAway(kept))
      if (kept?.thread) throw new RpcError('invalid', `This ${kept.kind.noun} belongs to another thread`)
      const id = `${START_ID}${randomUUID()}`
      const title = params.title?.trim() || (prompt?.trim() ? titleOf(prompt) : attachments?.[0]?.name) || UNTITLED
      const words: Words = place
        ? { extension: place.extension, kind: place.spec.kind, starting: place.spec.starting, failed: place.spec.failed }
        : { extension: kept!.owner, kind: kept!.kind, starting: `Waking ${kept!.label}`, failed: `Couldn't start it on ${kept!.label}` }
      const from: { repo?: string; commit?: string; branch?: string | undefined } = place ? await recordFrom(id, cwd) : {}
      const project = await projectOf(cwd, kept?.id)
      const own = from.repo ? await ownBranch(from.repo, title) : null
      store.transaction(() => {
        store.run(`INSERT INTO starts (id, request, asked, at, title, cwd, project, params, place, owned, words, repo, commit_id, branch, own_branch, phase, machine, there)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'making', ?, ?)`,
        id, request?.id ?? null, request?.asked ?? null, Date.now(), title, cwd, JSON.stringify(project), JSON.stringify(params), placeId, place ? 1 : 0, JSON.stringify(words),
        from.repo ?? null, from.commit ?? null, from.branch ?? null, own, kept?.id ?? null, kept ? cwd : null)
        jobs.open({ id, at: { machine: LOCAL, thread: id }, what: 'start', kind: words.kind, title: words.starting, choices: meanwhile(place !== undefined) })
      })
      go(rowOf(id)!)
      changed()
      return infoFor(id)
    })
  }

  const putAway = (machine: Owned) => `${machine.label} is being deleted`

  /** What may be done while it's being made: a kept machine's folder is its own, so it can't be run here instead. */
  const meanwhile = (owned: boolean): JobChoice[] => owned ? [HERE, CANCEL] : [CANCEL]
  const waysOn = (row: Row): JobChoice[] => row.owned && !row.here ? [AGAIN, HERE, CANCEL] : [AGAIN, CANCEL]
  const go = (row: Row) => jobs.go(row.id, row.here ? 'Starting it on this computer' : wordsOf(row).starting, row.phase === 'issued' ? [] : row.here ? [CANCEL] : meanwhile(Boolean(row.owned)))

  // ── Made, and gone over to ──────────────────────────────────────────────────────────────────────────────────────

  /** What makes machines now, by start: until it has stopped, whether or not it's still wanted. */
  const preparing = new Map<string, Promise<unknown>>()

  /** A machine for it, as its extension makes one: again from the top if that's reloaded meanwhile. */
  async function prepare(row: Row, run: JobRun) {
    const { extension } = wordsOf(row)
    for (;;) {
      const place = await places.until(row.place, absent, run.signal)
      run.check()
      if (!place) throw new NotStarted(`${extensionTitle(extension)} isn't on`, { absent: true })
      const signal = AbortSignal.any([run.signal, place.signal])
      const told = <A extends unknown[]>(tell: (...args: A) => void) => (...args: A) => { if (!signal.aborted) tell(...args) }
      const handle: JobHandle = {
        id: row.id, signal, step: told(run.step), log: told(run.log),
        ask: (question) => signal.aborted ? Promise.reject(signal.reason as Error) : run.ask(question),
      }
      const start: PlaceStart = {
        id: row.id, title: row.title, cwd: row.cwd, ...(paramsProject(row)),
        ...(row.commit_id ? { from: { commit: row.commit_id, ...(row.branch ? { branch: row.branch } : {}) }, branch: row.own_branch! } : {}),
      }
      // One before it that won't stop: not begun again beside itself.
      const before = preparing.get(row.id)
      if (before) await waited(before)
      run.check()
      if (preparing.has(row.id)) throw new NotStarted(NOT_STOPPED)
      try {
        const making = (async () => place.spec.prepare(start, handle))()
        preparing.set(row.id, making)
        const ended = () => { if (preparing.get(row.id) === making) preparing.delete(row.id) }
        void making.then(ended, ended)
        const made = await whileOn(making, run, settling)
        run.check()
        const machine = machines.get(made.machine)
        // Made for it, it's its machine, though what made it was torn down as it answered.
        const its = machine && machine.owner === extension && machine.thread === row.id
        if (!its && place.signal.aborted) continue
        if (!its) throw new NotStarted(`${extensionTitle(extension)} made no ${noun(row)} for this thread`)
        store.run('UPDATE starts SET machine = ?, there = ? WHERE id = ?', made.machine, made.cwd, row.id)
        return
      } catch (error) {
        run.check()
        if (!place.signal.aborted) throw error
      }
    }
  }
  const waited = (work: Promise<unknown>) => Promise.race([work.then(() => {}, () => {}), new Promise<void>((resolve) => { setTimeout(resolve, settling).unref?.() })])
  const paramsProject = (row: Row) => { const { id } = JSON.parse(row.project!) as ThreadInfo['project']; return id ? { project: id } : {} }

  const every = (catalog: ModelCatalog) => [
    ...catalog.models.map(({ value, label, group, thinking }) => ({ value, label, group, thinking })),
    ...(catalog.agents ?? []).filter((agent) => !agent.unavailable).flatMap((agent) => agent.models.map(({ value, label, thinking }) => ({ value, label, group: agent.title, thinking }))),
  ]

  /** Its title, unless it has none yet: the thread takes one from its first message then. */
  const titled = (row: Row) => row.title === UNTITLED ? {} : { title: row.title }

  /** What the thread is asked for with on its machine: its model and profile there, or what the user picks instead. */
  async function askFor(row: Row, at: Pick<AtMachine, 'call' | 'models'>, run: JobRun): Promise<StartParams> {
    const { place: _place, cwd: _cwd, conversation: _conversation, options, ...params } = paramsOf(row)
    const others = row.owned ? [HERE, CANCEL] : [CANCEL]
    const catalog = await at.models()
    run.check()
    const models = every(catalog)
    if (!models.length) throw new NotStarted(`No model is signed in on this ${noun(row)}`)
    if (params.model && !models.some((m) => m.value === params.model)) {
      const question = `model:${params.model}`
      const favourites = (catalog.favourites ?? []).filter((m) => !m.unavailable).map((m) => m.value)
      const rank = (m: { value: string }) => { const n = favourites.indexOf(m.value); return n < 0 ? favourites.length : n }
      const offered = [...models].sort((a, b) => rank(a) - rank(b)).slice(0, OFFERED)
      let picked: (typeof models)[number] | undefined
      while (!picked) {
        const { choice, value } = await run.question({
          id: question, title: `${modelLabel(params.model) ?? params.model.slice(params.model.indexOf('/') + 1)} isn't on this ${noun(row)}. Which model instead?`, models: catalog,
          choices: [...offered.map((m): JobChoice => ({ id: `model:${m.value}`, label: m.label, detail: m.group })), { id: 'model', label: 'Another model…', pick: 'model' }, ...others],
        })
        if (choice === HERE.id) return toHere(row.id)
        picked = models.find((m) => m.value === (choice === 'model' ? value : choice.slice('model:'.length)))
        // One that isn't there either: asked again.
        if (!picked) run.forget(question)
      }
      params.model = picked.value
      if (params.thinking && params.thinking !== 'off' && !picked.thinking.includes(params.thinking)) delete params.thinking
    }
    if (params.profile) {
      const profiles = await at.call('profile.list', { cwd: row.there }) as { name: string }[]
      run.check()
      if (!profiles.some((profile) => profile.name === params.profile)) {
        const { choice } = await run.question({
          id: `profile:${params.profile}`, title: `The ${params.profile} profile isn't on this ${noun(row)}`,
          choices: [{ id: 'without', label: 'Start without it', style: 'primary' }, ...others],
        })
        if (choice === HERE.id) return toHere(row.id)
        delete params.profile
        params.noProfile = true
      }
    }
    // Its machine has its branch out already: no worktree beside it.
    return { ...params, ...titled(row), cwd: row.there!, requestId: row.id, conversation: false, ...(row.owned ? { options: { ...options, worktrees: false } } : options ? { options } : {}) }
  }

  /** Answered so, in a question asked on the way: it goes on in a run of its own, and this one is over. */
  function toHere(id: string): never { here(id); throw new Error('It runs on this computer instead') }

  /** The thread is asked for with this from now on, and can't be given up. */
  function issue(id: string, params: StartParams) {
    store.transaction(() => {
      store.run("UPDATE starts SET phase = 'issued', sent = ? WHERE id = ?", JSON.stringify(params), id)
      jobs.choices(id, [])
    })
  }

  /** What an ask for the thread came to: it's there (gone over to), it surely isn't (thrown), or nobody knows (false). */
  async function ask(id: string, machine: string, call: (params: StartParams) => Promise<ThreadInfo | StartRefused>): Promise<boolean> {
    let answer: ThreadInfo | StartRefused
    try {
      answer = await call(JSON.parse(rowOf(id)!.sent!) as StartParams)
    } catch (error) {
      if (closing.signal.aborted) throw error
      const { kind, data } = error instanceof RpcError ? error : { kind: undefined, data: undefined }
      if (kind === 'gone') throw error
      if (!(data as { threadNotCreated?: boolean } | undefined)?.threadNotCreated && kind !== 'conflict' && !REFUSED.has(kind ?? '')) {
        console.error(`Start ${id}: asking for its thread:`, error)
        return false
      }
      store.run("UPDATE starts SET phase = 'making', sent = NULL WHERE id = ?", id)
      throw error
    }
    settle(id, machine, answer)
    return true
  }

  function settle(id: string, machine: string, answer: ThreadInfo | StartRefused) {
    const row = rowOf(id)!
    const thread = 'refused' in answer ? answer.thread : answer
    const to = { machine, thread: thread.id }
    const { prompt = '', attachments = [], model, thinking } = paramsOf(row)
    store.transaction(() => {
      store.run("UPDATE starts SET phase = 'moved', went = ?, sent = NULL, params = ? WHERE id = ?", Date.now(), JSON.stringify({ model, thinking }), id)
      if (row.owned && machine !== LOCAL) machines.change(machine, { thread: thread.id })
      queue.move(id, to, 'refused' in answer ? { id, text: prompt, attachments, at: row.at, why: answer.refused } : undefined)
      went.to({ machine: LOCAL, thread: id }, to)
      jobs.close(id)
    })
    const moved = rowOf(id)!
    letGoOf(moved)
    letGo(moved)
    changed()
    // Run here, and what was made for it couldn't be deleted yet: said where it is now.
    showLeft(id)
  }

  /** The same machine, each thing it's asked given its time. */
  const limited = (at: AtMachine): Pick<AtMachine, 'up' | 'call' | 'models'> => ({
    up: () => at.up(), call: (method, params) => answered(at.call(method, params), method, answering), models: () => answered(at.models(), 'which models it has', answering),
  })

  /** One go at the last mile: on its machine, with it to itself. Whether the thread's there. */
  const lastMile = (id: string, run: JobRun) => {
    const { machine } = rowOf(id)!
    return machines.exclusive(machine!, async (whole) => {
      const at = limited(whole)
      run.check()
      if (rowOf(id)!.phase === 'making') {
        // Put away since, and that waiting on the user: nothing's begun there.
        const now = machines.get(machine!)
        if (now?.reserved) throw new NotStarted(putAway(now))
        run.step('Connecting')
      }
      await at.up()
      run.check()
      const row = rowOf(id)!
      if (row.phase === 'making') {
        if (!machines.entry(machine!)?.features?.includes('start-once')) throw new NotStarted(`Superego on the ${noun(row)} is too old`)
        const params = await askFor(row, at, run)
        run.check()
        issue(id, params)
      }
      return ask(id, machine!, (params) => at.call('thread.start', params) as Promise<ThreadInfo | StartRefused>)
    })
  }

  /** The same, on this computer: in the folder it was started from, as it was asked for. */
  async function lastMileHere(id: string) {
    const row = rowOf(id)!
    if (row.phase === 'making') {
      const { place: _, ...params } = paramsOf(row)
      issue(id, { ...params, ...titled(row), requestId: id })
    }
    return ask(id, LOCAL, startHere)
  }

  jobs.flow('start', {
    async run(id, run) {
      if (rowOf(id)!.absent) store.run('UPDATE starts SET absent = 0 WHERE id = ?', id)
      const since = Date.now()
      for (let tries = 0; ; tries++) {
        const row = rowOf(id)!
        // Its machine was to be deleted, as nobody knew what came of it there: all of it, before another's made.
        if (row.phase === 'making' && !row.here && recordOf(id)) {
          run.step(`Deleting the ${noun(row)}`)
          await clean(id).catch((error: unknown) => { run.check(); throw new NotStarted(`${leftFailure(id, error).title}: ${reason(error)}`, { cause: error, choices: [AGAIN, CANCEL] }) })
          run.check()
          throw new NotStarted(`The ${noun(row)} is deleted. The thread may have run on it for a while.`, { choices: [AGAIN, CANCEL] })
        }
        try {
          if (row.here) { if (await lastMileHere(id)) return }
          else {
            if (!row.machine) await prepare(row, run)
            if (await lastMile(id, run)) return
          }
        } catch (error) {
          run.check()
          const now = rowOf(id)!
          const kind = error instanceof RpcError ? error.kind : undefined
          // Nobody to run its machine now: it goes on once there is.
          if (kind === 'unowned' && now.phase === 'making' && places.get(now.place) && tries < OWNER_TRIES) {
            // Just back, its link asked before it was.
            await pause(OWNER_WAIT, run.signal)
            run.check()
            continue
          }
          if (kind === 'unowned' && now.phase === 'making') throw new NotStarted(reason(error), { absent: true, cause: error })
          if (!now.here && (kind === 'gone' || (now.machine && !machines.get(now.machine)))) {
            const asked = now.phase === 'issued'
            // Another is made, if it's tried again: a kept one can't be.
            store.run("UPDATE starts SET phase = 'making', sent = NULL, machine = CASE owned WHEN 1 THEN NULL ELSE machine END WHERE id = ?", id)
            throw new NotStarted(asked ? `The ${noun(now)} is gone. The thread may have run on it for a while.` : `The ${noun(now)} is gone`, { cause: error, ...(asked ? { choices: [AGAIN, CANCEL] } : {}) })
          }
          // Asked for already: whatever keeps it from being heard of, it's asked about again.
          if (now.phase !== 'issued') throw error
          console.error(`Start ${id}: finding out whether its thread started:`, error)
        }
        if (Date.now() - since > unknown) throw new NotStarted("Couldn't find out whether it started. It may have run.", { choices: row.here ? [AGAIN] : [AGAIN, row.owned ? DELETE(noun(row)) : LEAVE] })
        run.step('Finding out whether it started')
        await pause(askAgain[Math.min(tries, askAgain.length - 1)]!, run.signal)
        run.check()
      }
    },
    failed(id, error): Failure {
      const row = rowOf(id)!
      const absent = error instanceof NotStarted && error.absent
      if (absent) store.run('UPDATE starts SET absent = 1 WHERE id = ?', id)
      const choices = (error instanceof NotStarted ? error.choices : undefined) ?? waysOn(row)
      return { title: row.here ? "Couldn't start it on this computer" : wordsOf(row).failed, detail: reason(error), choices }
    },
    pick(id, choice) {
      const row = rowOf(id)!
      if (choice === AGAIN.id) return go(row)
      // Whether it started there isn't known, and won't be: what there is of it goes, or it's left be.
      if (choice === 'delete') {
        store.transaction(() => {
          toDiscard(row)
          store.run("UPDATE starts SET phase = 'making', sent = NULL, machine = NULL, there = NULL WHERE id = ?", id)
        })
        return go(rowOf(id)!)
      }
      if (choice === LEAVE.id) {
        store.run("UPDATE starts SET phase = 'making', sent = NULL WHERE id = ?", id)
        return cancel(id)
      }
      if (choice !== HERE.id) throw new RpcError('invalid', `${choice} isn't something to do with a start`)
      here(id)
    },
    cancel,
  })
  const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })

  /** Only before the thread was asked for: after, it may be there. */
  function making(id: string): Row {
    const row = there(id)
    if (row.phase !== 'making') throw new RpcError('too_late', row.phase === 'cancelled' || row.phase === 'forgotten' ? 'It was cancelled already' : 'It has started, or may have')
    return row
  }
  const toDiscard = (row: Row) => {
    // Whatever was made for it: maybe before its extension could say what. A kept machine isn't its own to delete.
    if (row.owned && !row.here) store.run('INSERT OR REPLACE INTO discards (start, place, extension, machine) VALUES (?, ?, ?, ?)', row.id, row.place, wordsOf(row).extension, row.machine)
  }
  /** It's to run on this computer: what was made for it goes. */
  function here(id: string) {
    const row = making(id)
    store.transaction(() => {
      toDiscard(row)
      store.run('UPDATE starts SET here = 1, machine = NULL, there = NULL WHERE id = ?', id)
    })
    void jobs.stop(id)
    void discard(id)
    go(rowOf(id)!)
  }
  /** Given up: it stays listed, Not started, with its messages, until it's forgotten. */
  function cancel(id: string) {
    const row = making(id)
    store.transaction(() => {
      toDiscard(row)
      store.run("UPDATE starts SET phase = 'cancelled' WHERE id = ?", id)
      jobs.close(id)
    })
    letGoOf(row)
    changed()
    void jobs.stop(id)
    void discard(id)
  }

  // ── Discarded ───────────────────────────────────────────────────────────────────────────────────────────────────

  /** The job that says what's left of a start, while something is. */
  const leftOf = (id: string) => `${LEFT}${id}`
  const recordOf = (id: string) => store.all<Discard>('SELECT * FROM discards WHERE start = ?', id)[0]
  /** The tries under way, by start; and those whose machine is known to have stopped: it's there, but costs nothing. */
  const discarding = new Map<string, Promise<void>>()
  const stoppedFor = new Set<string>()

  /** Delete whatever was made for a start, once what was making it is over: rejects with why there may be something left. */
  function clean(id: string): Promise<void> {
    const under = discarding.get(id)
    if (under) return under
    const work = (async () => {
      const row = recordOf(id)
      if (!row) return
      const making = preparing.get(id)
      if (making) {
        await waited(making)
        if (preparing.has(id)) {
          void making.then(() => discard(id), () => discard(id))
          throw new Error(NOT_STOPPED)
        }
      }
      const place = places.get(row.place)
      if (!place) throw new Error(`${extensionTitle(row.extension)} isn't on`)
      // One added, and what made it cut short or failed before it said so: that one.
      const machine = row.machine && machines.get(row.machine) ? row.machine : madeFor(id)
      if (machine) {
        await machines.exclusive(machine, async (at) => {
          await at.unlink()
          // Stopped first, so one that can't be deleted yet doesn't cost meanwhile.
          await stop(row.extension, machine).then(() => { stoppedFor.add(id) }, (error: unknown) => { stoppedFor.delete(id); console.error(`Start ${id}: stopping what was made for it:`, error) })
          await place.spec.discard(id)
          store.transaction(() => { machines.change(machine, 'removed'); cleaned(id) })
        })
      } else {
        await place.spec.discard(id)
        store.transaction(() => cleaned(id))
      }
      stoppedFor.delete(id)
      changed()
    })().finally(() => { discarding.delete(id) })
    discarding.set(id, work)
    return work
  }
  /** There's nothing left of it: inside a transaction, with what says so. */
  function cleaned(id: string) {
    store.run('DELETE FROM discards WHERE start = ?', id)
    store.run("DELETE FROM starts WHERE id = ? AND phase = 'forgotten'", id)
    if (jobs.get(leftOf(id))) jobs.close(leftOf(id))
  }

  const leftFailure = (id: string, error: unknown): Failure => {
    const { kind } = wordsOf(rowOf(id)!)
    return { title: `The ${kind.noun} isn't deleted yet${stoppedFor.has(id) ? '' : ', and may still cost'}`, detail: reason(error), choices: [AGAIN] }
  }
  const againLeft = (id: string) => jobs.go(leftOf(id), `Deleting the ${wordsOf(rowOf(id)!).kind.noun}`)
  /**
   * What couldn't be deleted is said where the start is now: on itself while it's Not started, forgotten or not, else on
   * the thread it became. While it's still being started, once it's over.
   */
  function showLeft(id: string) {
    const problem = recordOf(id)?.problem
    const row = rowOf(id)
    if (!problem || !row || row.phase === 'making' || row.phase === 'issued') return
    const at = (row.phase === 'moved' ? went.where({ machine: LOCAL, thread: id }) : undefined) ?? { machine: LOCAL, thread: id }
    store.transaction(() => {
      const failure = leftFailure(id, new Error(problem))
      if (!jobs.get(leftOf(id))) jobs.open({ id: leftOf(id), at, what: 'delete', kind: wordsOf(row).kind, title: failure.title, choices: [] })
      jobs.fail(leftOf(id), failure)
    })
    changed()
  }
  /** Tried without a word the first time, which is most often all it takes; from then on, where the user sees it. */
  async function discard(id: string) {
    if (closing.signal.aborted || !recordOf(id)) return
    if (jobs.get(leftOf(id))) return againLeft(id)
    try { await clean(id) } catch (error) {
      if (closing.signal.aborted || !recordOf(id)) return
      console.error(`Start ${id}: deleting what was made for it failed; it's tried again:`, error)
      store.run('UPDATE discards SET problem = ? WHERE start = ?', reason(error), id)
      showLeft(id)
    }
  }
  const startOf = (job: string) => job.slice(LEFT.length)
  jobs.flow(LEFT, {
    async run(job, run) { await clean(startOf(job)); run.check() },
    failed(job, error) {
      store.run('UPDATE discards SET problem = ? WHERE start = ?', reason(error), startOf(job))
      return leftFailure(startOf(job), error)
    },
    pick(job) { againLeft(startOf(job)) },
    cancel() { throw new RpcError('too_late', 'It is being deleted') },
  })
  const discardAll = () => { for (const { start: id } of store.all<Discard>('SELECT * FROM discards')) void discard(id) }

  places.onAdded((place) => {
    // Once its extension has said how its machines are run, too.
    setImmediate(() => {
      if (closing.signal.aborted || place.signal.aborted) return
      for (const row of store.all<Row>("SELECT * FROM starts WHERE absent = 1 AND phase = 'making' AND place = ?", place.spec.id)) go(row)
      discardAll()
    })
  })

  /** `thread.forget` of one that was cancelled: kept, without its messages, for as long as something of it is left. */
  function forget(id: string) {
    const row = there(id)
    if (row.phase === 'forgotten') return
    if (row.phase !== 'cancelled') throw new RpcError('invalid', 'Only a start that was cancelled can be forgotten')
    store.transaction(() => {
      queue.drop(id)
      if (recordOf(id)) store.run("UPDATE starts SET phase = 'forgotten', params = '{}' WHERE id = ?", id)
      else store.run('DELETE FROM starts WHERE id = ?', id)
    })
    changed()
  }

  const EMPTY = { conversation: null, docs: {}, entries: [] }
  const synthetic: Synthetic = {
    list: ({ archived }) => archived ? [] : listed(),
    onChange(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    answer(thread, method, params) {
      if (!isStart(thread)) return undefined
      const answers: Record<string, () => unknown> = {
        'thread.watch': () => ({ sub: randomUUID(), value: EMPTY }),
        'thread.history': () => ({ entries: [], more: false }),
        'thread.read': () => ({ thread: infoFor(there(thread).id), answer: null }),
        'thread.lastAnswer': () => ({ text: null }),
        'thread.activity': () => ({ activity: null }),
        'thread.seen': () => null,
        // Its thread's title too, unless that's asked for already.
        'thread.rename': () => { making(thread); store.run('UPDATE starts SET title = ? WHERE id = ?', String(params.title), thread); changed(); return null },
        // Given up already, it stays as it is, its messages with it: only `thread.forget` lets those go.
        'thread.archive': () => { if (!['cancelled', 'forgotten'].includes(there(thread).phase)) cancel(thread); return { notes: {} } },
        // Its first message, to be written again once it's cancelled: the same each time it's asked for, until who took it
        // has it safely (`done`), or the start's forgotten.
        ...(params.submission === thread ? { 'thread.withdraw': () => {
          const row = there(thread)
          if (row.phase === 'forgotten') return { status: 'settled' }
          if (row.phase !== 'cancelled') throw new RpcError('too_late', 'It goes with the start: cancel that to have it back')
          const asked = paramsOf(row)
          const { prompt = '', attachments = [], ...rest } = asked
          const keep = (next: object) => { store.run('UPDATE starts SET params = ? WHERE id = ?', JSON.stringify(next), thread); changed() }
          if (params.done === true) { if (asked.taken) keep(rest); return { status: 'settled' } }
          if (!prompt && !attachments.length) return { status: 'settled' }
          if (!asked.taken) keep({ ...asked, taken: true })
          return { status: 'withdrawn', returned: { content: prompt, attachments } satisfies ReturnedMessage }
        } } : {}),
        'thread.forget': () => { forget(thread); return null },
      }
      const answer = Object.hasOwn(answers, method) ? answers[method] : undefined
      return answer && (async () => { there(thread); return answer() })()
    },
  }

  return {
    start,
    synthetic,
    /** Its first message, shown before what else is held for it (HELD): it goes with the start itself. */
    prompt(id: ThreadId): HeldMessage | undefined {
      const row = rowOf(id)
      if (!row || row.phase === 'moved') return undefined
      const { prompt = '', attachments = [], taken } = paramsOf(row)
      if (taken || (!prompt.trim() && !attachments.length)) return undefined
      return {
        id, at: row.at, text: prompt, prompt: true, ...(row.phase === 'issued' ? { sending: true as const } : {}),
        ...(attachments.length ? { attachments: attachments.map(({ name, mimeType, data }) => ({ name, mimeType, bytes: Buffer.byteLength(data, 'base64') })) } : {}),
      }
    },
    /** Whether a machine is wanted up now: its thread's being started, and isn't waiting on the user. */
    using(machine: Owned) {
      const rows = store.all<Row>("SELECT * FROM starts WHERE (id = ? OR machine = ?) AND phase IN ('making', 'issued')", machine.thread ?? '', machine.id)
      return rows.some((row) => jobs.get(row.id)?.state === 'running')
    },
    /** Whether a thread is on its way to a machine, or was asked for there and nobody knows yet that it isn't starting. */
    asked: (machine: string) => store.all<Pick<Row, 'id' | 'phase'>>("SELECT id, phase FROM starts WHERE machine = ? AND phase IN ('making', 'issued')", machine)
      .some(({ id, phase }) => phase === 'issued' || jobs.get(id)?.state === 'running'),
    /** Taken up where it was as this daemon last stopped: before `jobs.resume`. */
    resume() {
      store.run("DELETE FROM starts WHERE phase = 'moved' AND went < ? AND id NOT IN (SELECT start FROM discards)", Date.now() - REMEMBERED)
      for (const row of store.all<Row>("SELECT * FROM starts WHERE phase = 'moved' AND went > ?", Date.now() - handover)) letGo(row)
      for (const row of store.all<Row>("SELECT * FROM starts WHERE absent = 1 AND phase = 'making'")) if (places.get(row.place)) go(row)
      discardAll()
      const timer = setInterval(discardAll, discardAgain)
      timer.unref?.()
      closing.signal.addEventListener('abort', () => clearInterval(timer), { once: true })
    },
    end() { closing.abort() },
  }
}
