// Daemon-side remote lane coordination for Lead: mirroring this machine's main into a project's checkout there,
// choosing and offering the machine a project's lanes run on, preparing remote starts, live-watching remote threads,
// reading remote lanes for the board, and running the remote watchdog/report tick (`tickRemote`).
import { realpath } from 'node:fs/promises'
import { isAbsolute, posix, relative } from 'node:path'
import {
  describeReport, type DaemonApi, type MachineEntry, type ThreadActivity, type ThreadInfo, type WorktreeStatus,
} from 'superego'
import {
  about, hasWork, LANES_MACHINE, SETTINGS, type Board, type HeldNote, type Lane, type LaneReview, type LeadPaused, type Proof, type Report, type RemoteLane,
} from './shared.ts'
import { reviewName, waitsOnReview } from './review.ts'
import type { EntryLike } from './proof.ts'
import type { Mirrored } from './land.ts'
import {
  decidedWords,
  git, landingFooter, laneMachine, machineError, mayRunOn, named, onMain, Resting, resting, type Remote,
} from './remote.ts'
import { externalAgent, running } from './slots.ts'
import { keyedLock } from './lock.ts'
import type { DeliveryResult, Start } from './delivery.ts'
import type { SeenLane } from './reviewing.ts'
import { endedOf, lastStep, onBoard, outcomeOf, quieted, REPORT_ANSWER, STEP_ENTRIES, stalledWords, type Quiet } from './tick.ts'

/** What lane_start's `machine` may say for this one. */
const HERE = new Set(['here', 'local', 'this'])

const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const clock = (at: number) => new Date(at).toTimeString().slice(0, 5)
const withoutKey = <T>(record: Record<string, T> | undefined, key: string) => {
  const { [key]: _, ...rest } = record ?? {}
  return rest
}

export type RemoteState = {
  held?: Record<string, HeldNote>
  sending?: Record<string, HeldNote>
  reports?: Report[]
  quiet?: Record<string, Quiet>
  remote?: Record<string, Remote>
  unreachable?: Record<string, number>
  awayTold?: string[]
  paused?: LeadPaused
  reviews?: Record<string, LaneReview>
}

type PostOptions<S> = { wake?: boolean; quiet?: boolean; failed?: boolean; mark?: (s: S) => S }

export type RemoteLanesDeps<S extends RemoteState> = {
  superego: DaemonApi
  awayMs: number
  state: {
    get(leadId: string): Promise<S | undefined>
    update(leadId: string, edit: (s: S | undefined) => S | undefined): Promise<unknown>
  }
  keep(leadId: string, edit?: (s: S) => S): Promise<S | undefined>
  post(leadId: string, words: string, options?: PostOptions<S>): Promise<void>
  poke(): unknown
  remoteCall<T>(link: string, method: string, params: unknown): Promise<T>
  linkOf(machine: string): MachineEntry | undefined
  laneProfileOf(leadThread: ThreadInfo): string | undefined
  stallOf(leadThread: ThreadInfo): number
  claimLanes(link: MachineEntry | undefined, threads: string[]): Promise<{ taken: Set<string>; owned?: Set<string> } | null>
  proofFor(lane: string, answer: string | undefined, link?: MachineEntry): Promise<Proof | undefined>
  delivery: {
    continues(lead: ThreadInfo, owner: string): Promise<boolean>
    deliver(lead: ThreadInfo, key: string, note: HeldNote): Promise<DeliveryResult>
  }
  withRemote(s: S, key: string, change: (r: Remote) => Remote): S
  withoutRemote(s: S, key: string): S
}

export const noWorktree = (label: string) =>
  new Error(`A lane on ${label} always works in a worktree there, from this machine's main mirrored there, so lane_land can land its branch here: leave out \`worktree\`, or start it here (machine: "here")`)

export function createRemoteLanes<S extends RemoteState>({
  superego, awayMs, state, keep, post, poke, remoteCall, linkOf, laneProfileOf, stallOf,
  claimLanes, proofFor, delivery,
  withRemote, withoutRemote,
}: RemoteLanesDeps<S>) {
  let giveBackSeq = 0
  const givenBack = new Map<string, number>()
  const markGivenBack = (leadId: string, key: string) => { givenBack.set(`${leadId}:${key}`, ++giveBackSeq) }
  const givenBackAfter = (leadId: string, key: string, since: number) => (givenBack.get(`${leadId}:${key}`) ?? 0) > since
  /** The "Lanes may run on" setting. */
  const allowedOn = () => superego.settings.get<string | null>(SETTINGS.machines)

  /** A message to a lane there from its lead, signed in words (a link would name a thread of that machine): at work, it steers. */
  async function sendToRemote(leadThread: ThreadInfo, link: string, thread: string, body: string) {
    const text = `From the thread that started you, "${leadThread.title}" (thread ${leadThread.id} on ${superego.machine.name}):\n\n${body.trim()}`
    await remoteCall(link, 'thread.send', { thread, text, whenBusy: 'steer' })
  }

  /** The commit of this machine's main each project was last mirrored at on each machine, by `machine:project`. */
  const mirrored = new Map<string, string>()
  const mirrorKey = (machine: string, project: string) => `${machine}:${project}`
  const lockMirror = keyedLock()
  /** Mirrors that failed, by `machine:project`, each said to its lead once until one works. */
  const mirrorFailed = new Set<string>()

  /**
   * Where main is, for a project's lanes on other machines: the main checkout of `from`'s repository (the lead's
   * folder), as the project's folder it is (`here`), on its main branch, else refused: a checkout on another branch
   * would mirror that branch as main.
   */
  async function mainHere(project: string, from: string) {
    const main = await onMain(from)
    const real = (path: string) => realpath(path).catch(() => path)
    const at = await real(main.path)
    const { paths, name } = superego.projects.get(project)
    for (const path of paths) if (await real(path) === at) return { ...main, here: path }
    throw new Error(`The main checkout ${main.path} isn't a folder of project ${name} here: add it (superego project path add ${main.path})`)
  }

  /**
   * This machine's main mirrored into a project's checkout there (`refs/superego/mirrors/<this machine's id>/main`),
   * which lanes there start from and rebase onto.
   */
  async function mirror(link: MachineEntry & { machine: { id: string } }, project: string, from: string): Promise<Mirrored> {
    // One at a time into each checkout there: two pushes of the ref at once would refuse each other.
    const key = mirrorKey(link.machine.id, project)
    return lockMirror(key, async () => {
      const { here } = await mainHere(project, from)
      const done = await superego.machines.git.mirror(link.id, { project, here }).catch((error: unknown) => { throw machineError(error, link.label) })
      mirrored.set(key, done.commit)
      return { ...done, here }
    })
  }

  /** Mirror again where this machine's main moved since: lanes there rebase onto it. */
  async function remirror(leadThread: ThreadInfo, link: MachineEntry & { machine: { id: string } }, projects: string[]) {
    for (const project of new Set(projects)) {
      const key = mirrorKey(link.machine.id, project)
      try {
        const main = await mainHere(project, leadThread.project.root)
        if (mirrored.get(key) === await git(main.path, 'rev-parse', `refs/heads/${main.branch}`)) continue
        await mirror(link, project, leadThread.project.root)
        mirrorFailed.delete(key)
      } catch (error) {
        // A tick the daemon stopped under failed for that alone: nothing to say.
        if (superego.signal.aborted) return
        // Logged and told once, until a mirror goes through: it's tried on every tick meanwhile.
        if (!mirrorFailed.has(key)) {
          console.error(`lead: mirroring ${project}'s main on ${link.label} failed:`, error)
          await post(leadThread.id, `Mirroring main into ${link.label} failed, so lanes there can't rebase onto it: ${message(error)}`)
        }
        mirrorFailed.add(key)
      }
    }
  }

  /**
   * The profile a lane there runs as, as `prepareLane` picks it here: the one given, else its project's setting's, else that
   * folder's default there unless that's a Lead (then none). A Lead is refused.
   */
  async function remoteProfile(leadThread: ThreadInfo, link: MachineEntry, cwd: string, profile: string | undefined) {
    type Listed = { name: string; extensions?: string[] }
    const isLead = (p: Listed) => p.name === about.name || Boolean(p.extensions?.includes(about.name))
    const listed = () => remoteCall<Listed[]>(link.id, 'profile.list', { cwd })
    const given = profile?.trim()
    const name = given || laneProfileOf(leadThread)
    if (name) {
      const where = given ? '' : ' (Project settings → Lanes run as)'
      const found = (await listed()).find((p) => p.name === name)
      if (!found) throw new Error(`No profile ${name}${where} on ${link.label} for ${cwd}`)
      if (isLead(found)) throw new Error(`Lanes can't run as a Lead, and ${name}${where} is one`)
      return { profile: name }
    }
    const fallback = await remoteCall<{ profile?: string }>(link.id, 'profile.default', { cwd })
    if (!fallback.profile) return {}
    const found = (await listed()).find((p) => p.name === fallback.profile)
    return !found || isLead(found) ? { noProfile: true } : {}
  }

  /**
   * Start a lane on another machine: in the project's checkout there (a subfolder `cwd` as the same subfolder), for
   * this lead (`parentAt`), always in a worktree from this machine's main mirrored there, its brief saying what's
   * decided in the project here and how its work lands. Never without a worktree: it lands by lane_land, from its branch, and without one it would start from
   * that machine's own main and work in its main checkout, with nothing here to land. Kept in the lead's state, so
   * it's known while the machine is away.
   */
  async function prepareRemote(leadThread: ThreadInfo, { worktree, profile, machine: _, ...args }: Start, link: ReturnType<typeof laneMachine>, markerFn: (id: string) => string) {
    if (worktree === false) throw noWorktree(link.label)
    const project = leadThread.project.id
    if (!project) throw new Error(`A lane on another machine works in its project's checkout there, and ${leadThread.cwd} is in no project`)
    const cwd = args.cwd ?? leadThread.cwd
    // As each really is: a folder may be named through a link (macOS's /var is /private/var).
    const real = (path: string) => realpath(path).catch(() => path)
    const inside = relative(await real(leadThread.project.root), await real(cwd))
    if (inside.startsWith('..') || isAbsolute(inside)) throw new Error(`${cwd} isn't in project ${leadThread.project.name}: a lane on ${link.label} works in its checkout there`)
    const main = await mirror(link, project, leadThread.project.root)
    const there = inside ? posix.join(main.path, ...inside.split(/[\\/]/)) : main.path
    const as = await remoteProfile(leadThread, link, there, profile)
    // Its machine has none of this one's decisions: what stands goes with its brief, as it stands now.
    const stands = await (superego.call('decisions.standing', { thread: leadThread.id }) as Promise<string>).catch((error: unknown) => {
      superego.problem(`A lane on ${link.label} starts without what's decided in ${leadThread.project.name}: ${message(error)}`)
      return ''
    })
    const decided = stands && `What's decided in this project. Follow these; don't reopen them. One that's wrong for your work: say so in your report.\n${stands}\n\n`
    const prompt = `${args.prompt.trim()}\n\n${decided}${landingFooter(main.ref, superego.machine.name)}`
    const start = (id: string) => remoteCall<ThreadInfo>(link.id, 'thread.start', {
      prompt: `${prompt}\n\n${markerFn(id)}`, cwd: there, ...(args.title ? { title: args.title } : {}), ...as,
      parentAt: { machine: superego.machine.id, thread: leadThread.id },
      // The full ref: a branch there of the same short name would win over it.
      options: { worktrees: { base: main.ref } },
    })
    return { start, project, base: main.ref }
  }

  /** The machines a project's lanes may be set to run on (Project settings → Lanes run on). */
  // Only machines git reaches: over ssh, or an extension's own, which this daemon does it for; not one reached through a
  // command (`via`).
  const lanesMachineChoices = () => superego.machines.list().filter((m) => m.machine && m.thread === undefined && (m.remote?.ssh || m.owner) && mayRunOn(allowedOn(), m))
  /** Project settings naming a machine that's no longer a choice, by `project:machine`: said once each. */
  const staleChoice = new Set<string>()

  /**
   * The machine a lane starts on: the one named (`here`: this one), else the one its project names for lanes on this
   * machine (Project settings → Lanes run on), else this one. Another machine is checked now (reached,
   * allowed, connected): one the project names is refused saying so, and how to start it here instead. One the
   * project names that's no longer among the choices (lanes may no longer run there, or it's no longer reached), whose
   * setting is then no longer offered to change, isn't used: this machine is, said once (`said`).
   */
  function laneMachineFor(leadThread: ThreadInfo, machine: string | undefined): { link?: ReturnType<typeof laneMachine>; said?: string } {
    const namedMachine = machine?.trim()
    if (externalAgent(leadThread)) {
      if (namedMachine && !HERE.has(namedMachine.toLowerCase())) {
        throw new Error(`Lanes started by a ${leadThread.agent!.title} Lead run locally on this machine; remote lanes (${namedMachine}) aren't supported here yet`)
      }
      return {}
    }
    if (namedMachine && HERE.has(namedMachine.toLowerCase())) return {}
    if (namedMachine) return { link: laneMachine(superego.machines.list(), namedMachine, allowedOn()) }
    const project = leadThread.project.id
    const fallback = project ? superego.projects.get(project).machineSettings?.[superego.machine.id]?.[LANES_MACHINE] : undefined
    if (typeof fallback !== 'string' || !fallback) return {}
    if (!lanesMachineChoices().some((m) => m.machine!.id === fallback)) {
      const key = `${project}:${fallback}`
      if (staleChoice.has(key)) return {}
      staleChoice.add(key)
      return { said: ` ${leadThread.project.name}'s lanes were set to run on a machine they may no longer run on (Project settings → Lanes run on), so it started here.` }
    }
    try {
      return { link: laneMachine(superego.machines.list(), fallback, allowedOn()) }
    } catch (error) {
      if (error instanceof Resting) throw new Resting(error.machine, `${error.message}. It's where ${leadThread.project.name}'s lanes run (Project settings → Lanes run on), so the board offers them to; or name another with \`machine\`, or "here" for this one`)
      throw new Error(`${message(error)}. It's where ${leadThread.project.name}'s lanes run (Project settings → Lanes run on): name another with \`machine\`, or "here" for this one`)
    }
  }

  // The machine a project's lanes start on when lane_start names none, each machine's own: picked (Project settings)
  // from those this one reaches over ssh and lanes may run on, declared again as they change (on the tick, the first
  // as the daemon half starts). None to pick: not offered at all.
  let lanesMachines = ''
  let withdrawLanesMachine: (() => void) | undefined
  function offerLanesMachine() {
    const choices = lanesMachineChoices().map((m) => ({ const: m.machine!.id, title: m.label }))
    const now = JSON.stringify(choices)
    if (now === lanesMachines) return
    lanesMachines = now
    if (!choices.length) { withdrawLanesMachine?.(); withdrawLanesMachine = undefined; return }
    withdrawLanesMachine = superego.projectSetting({
      key: LANES_MACHINE, title: 'Lanes run on', machine: true, schema: { anyOf: choices },
      description: "The machine this project's conversation here starts its lanes on, unless it names another. Not set: this machine.",
    })
  }

  /** A lead's lanes there that take a slot now (ones it can't read count as taking one each). */
  async function remoteBusy(leadId: string, link: MachineEntry, at = Date.now()) {
    const mine = Object.values((await state.get(leadId))?.remote ?? {}).filter((r) => r.machine === link.machine?.id).map((r) => r.thread)
    if (!mine.length) return 0
    const there = await remoteCall<ThreadInfo[]>(link.id, 'thread.list', {})
    return there.filter((t) => mine.includes(t.id) && running(t, at)).length
  }

  /**
   * A lead's lanes on other machines, each machine read once (`thread.list` there): by machine, its label and whether
   * it could be read (`there`), and each lane's thread there (none: archived or gone, or its machine unreadable).
   */
  async function remoteThreads(leadId: string) {
    const remote = Object.entries((await state.get(leadId))?.remote ?? {})
    return Promise.all([...new Set(remote.map(([, r]) => r.machine))].map(async (machine) => {
      const link = linkOf(machine)
      const label = link?.label ?? machine
      const there = link?.state === 'connected'
        ? await remoteCall<ThreadInfo[]>(link.id, 'thread.list', {}).catch((error: unknown) => {
          console.error(`lead: reading ${leadId}'s lanes on ${label} failed:`, error)
          return undefined
        })
        : undefined
      const lanes = remote.filter(([, r]) => r.machine === machine)
        .map(([key, r]) => ({ key, r, lane: there?.find((t) => t.id === r.thread && !t.archived) }))
      return { machine, link, label, there: there !== undefined, lanes }
    }))
  }

  /**
   * Its lanes on other machines, as the board draws them: each lane's last answer in a line, its worktree (whether
   * it has work and that's merged: in the mirror of this machine's main there, which lane_land moves), and the tool
   * call it's in; a machine that can't be read, its lanes as last kept (`unread`).
   */
  async function remoteLanes(leadId: string): Promise<Lane[]> {
    const machines = await remoteThreads(leadId)
    return (await Promise.all(machines.map(({ machine, link, label, there, lanes }) => Promise.all(lanes.map(async ({ key, r, lane }): Promise<Lane | undefined> => {
      const known: RemoteLane = { machine, label, thread: r.thread, title: r.title }
      if (!there || !link) return { id: key, answer: null, work: null, merged: null, remote: { ...known, unread: true, ...(resting(link) ? { asleep: true as const } : {}) } }
      // Archived there with work not landed: its kept report draws it. Else gone there: the tick lets it go.
      if (!lane) return r.archived ? { id: key, answer: null, work: true, merged: false, remote: { ...known, archived: true } } : undefined
      const problems: string[] = []
      const read = <T,>(what: string, method: string): Promise<T | undefined> => remoteCall<T>(link.id, method, { thread: lane.id }).catch((error: unknown) => {
        console.error(`lead: reading ${what} of ${leadId}'s lane ${lane.id} on ${label} failed:`, error)
        problems.push(`Its ${what} can't be read: ${message(error)}`)
        return undefined
      })
      const working = lane.status.state === 'working'
      const [said, tree, call] = await Promise.all([
        working ? undefined : read<{ text: string | null }>('answer', 'thread.lastAnswer'),
        lane.facts?.worktrees ? read<WorktreeStatus | null>('worktree', 'worktrees.status') : undefined,
        working ? read<{ activity: ThreadActivity | null }>('tool call', 'thread.activity') : undefined,
      ])
      return {
        id: key, answer: said?.text?.split('\n').find((l) => l.trim())?.slice(0, 160) ?? null,
        work: tree ? hasWork(tree) : null, merged: tree ? tree.merged : null,
        ...(r.proof ? { proof: r.proof } : {}), ...(said?.text ? { said: said.text.trim().slice(0, REPORT_ANSWER) } : {}),
        remote: {
          ...known, title: lane.title,
          ...(call?.activity ? { activity: onBoard(call.activity) } : {}),
          ...(tree?.changes.files.length ? { changes: tree.changes } : {}),
          ...(problems.length ? { problem: problems.join('; ') } : {}),
        },
      }
    }))))).flat().filter((l) => l !== undefined)
  }

  /**
   * A lead's lane gone from its machine's lanes (`archived`: that machine's archived threads). Archived there (or from
   * the board) with work not landed here: kept, a report of it on the board ("archived, not merged"), and the lead
   * told once, naming its branch, so the work isn't lost from sight. Archived with nothing to land, or gone: let go,
   * the lead told without being woken.
   */
  async function gone(leadId: string, key: string, r: Remote, link: MachineEntry, label: string, archived: Promise<ThreadInfo[]>, seen: SeenLane[]) {
    const name = named(r, label)
    const thread = (await archived).find((t) => t.id === r.thread)
    if (!thread) {
      await post(leadId, `${name} is gone from ${label}: its thread isn't there any more, so it's no longer one of your lanes.`, { wake: false, quiet: true, mark: (s) => withoutRemote(s, key) })
      return
    }
    // Archived there: its review still read (from its forge, now and then), to land it as it merges.
    seen.push({ key, info: thread, link })
    const review = (await state.get(leadId))?.reviews?.[key]
    const tree = thread.facts?.worktrees ? await remoteCall<WorktreeStatus | null>(link.id, 'worktrees.status', { thread: r.thread }) : null
    const toLand = Boolean(tree && hasWork(tree) && !tree.merged)
    // Told already: kept for its work until it's landed (then let go, quietly), unarchived or let go.
    if (r.archived) {
      if (!toLand) await keep(leadId, (s) => withoutRemote(s, key))
      return
    }
    if (!tree || !toLand) {
      await post(leadId, `${name} was archived on ${label}${tree?.merged ? ', its work landed' : ''}: it's no longer one of your lanes.`, { wake: false, quiet: true, mark: (s) => withoutRemote(s, key) })
      return
    }
    // Bound to a review still to merge: that lands it, not lane_land here.
    const waiting = review && waitsOnReview(review)
    const report: Report = {
      id: key, title: thread.title, at: Date.now(), outcome: endedOf(thread) === 'error' ? 'error' : 'done',
      answer: waiting ? `Archived on ${label}: it lands when ${reviewName(review)} merges.` : `Archived on ${label}, its branch ${tree.branch} not landed here.`,
      branch: tree.branch, work: true, merged: false, ...(tree.changes.files.length ? { changes: tree.changes } : {}),
    }
    const words = waiting
      ? `${name} was archived on ${label} before ${reviewName(review)} merged: it's still followed, and lands when that merges.`
      : `${name} was archived on ${label}, but its branch ${tree.branch} isn't landed here (${plural(tree.ahead, 'commit')}). ` +
        `To land it, unarchive it there and lane_land it; to let its work go, lane_archive it.`
    await post(leadId, words, { ...(waiting ? { wake: false, quiet: true } : {}),
      mark: (s) => ({ ...withRemote(s, key, (x) => ({ ...x, archived: Date.now(), title: thread.title })), reports: [report, ...(s.reports ?? []).filter((x) => x.id !== key)] }),
    })
  }

  /**
   * A lead's lanes on other machines, each machine read once (`thread.list` there): this machine's main mirrored again
   * where it moved; held notes delivered to a lane that's free; the watchdog (a stall drawn, `stalled`, and told
   * once); a report (it finished, failed or asks) told once, waking the lead, as Thread reports does for a lane here.
   * What's told goes through the lead's outbox (`post`). A lane archived there is said: kept, with a report on the
   * board, while its work isn't landed here, else let go. A machine that can't be read is said unreachable once it
   * has been for `awayMs`, not for a blip: none of its lanes is judged meanwhile, so nothing stalls that was only out
   * of sight. Readable again after that, it's said back, without waking the lead for that alone. A lane that can't be
   * read is said on its row (`problems`).
   */
  async function tickRemote(
    leadThread: ThreadInfo, at: number, stalled: Board['stalled'], problems: Record<string, string>,
    failed: NonNullable<Board['failed']>, judged: Set<string>, seen: SeenLane[] = [],
  ) {
    const leadId = leadThread.id
    const before = await state.get(leadId)
    const remote = Object.entries(before?.remote ?? {})
    const stall = stallOf(leadThread)
    for (const machine of new Set(remote.map(([, r]) => r.machine))) {
      if (superego.signal.aborted) return
      const lanes = remote.filter(([, r]) => r.machine === machine)
      const link = linkOf(machine)
      const label = link?.label ?? machine
      const since = before?.unreachable?.[machine]
      const told = before?.awayTold?.includes(machine) ?? false
      const there = link?.state === 'connected'
        ? await remoteCall<ThreadInfo[]>(link.id, 'thread.list', {}).catch((error: unknown) => {
          // Logged as it goes away, not on every tick while it's away.
          if (since === undefined && !superego.signal.aborted) console.error(`lead: reading ${leadId}'s lanes on ${label} failed:`, error)
          return undefined
        })
        : undefined
      // An extension's own at rest: put there with nothing at work, so nothing's missed until the user wakes it. Not away.
      if (resting(link)) {
        if (since !== undefined) await state.update(leadId, (s) => ({ ...(s ?? {} as S), unreachable: withoutKey(s?.unreachable, machine), awayTold: (s?.awayTold ?? []).filter((m) => m !== machine) }))
        continue
      }
      const theirs = lanes.length === 1 ? 'its lane there' : `its ${lanes.length} lanes there`
      if (!link?.machine || !there) {
        if (since === undefined) await state.update(leadId, (s) => ({ ...(s ?? {} as S), unreachable: { ...s?.unreachable, [machine]: at } }))
        else if (!told && at - since >= awayMs) {
          // The board says so too: nothing for the lead to do but wait.
          await post(leadId, `${label} is unreachable (since ${clock(since)}): ${theirs} can't be read until it's back.`,
            { wake: false, quiet: true, mark: (s) => ({ ...s, awayTold: [...(s.awayTold ?? []), machine] }) })
        }
        continue
      }
      if (since !== undefined) {
        const back = (s: S): S => ({ ...s, unreachable: withoutKey(s.unreachable, machine), awayTold: (s.awayTold ?? []).filter((m) => m !== machine) })
        // Back from an outage it was told of: said once, with what its lanes did meanwhile (below), not waking it for
        // this alone. Back from a blip: nothing to say.
        if (told) await post(leadId, `${label} is back (unreachable since ${clock(since)}): ${theirs} ${lanes.length === 1 ? 'is' : 'are'} read again.`, { wake: false, quiet: true, mark: back })
        else await state.update(leadId, (s) => back(s ?? {} as S))
      }
      await remirror(leadThread, link as MachineEntry & { machine: { id: string } }, lanes.map(([, r]) => r.project))
      const claimEpoch = giveBackSeq
      const ownership = await claimLanes(link, lanes.map(([, r]) => r.thread))
      if (!ownership) {
        for (const [key] of lanes) problems[key] = 'Waiting to confirm lane ownership.'
        continue
      }
      for (const [key] of lanes) judged.add(key)
      let archived: Promise<ThreadInfo[]> | undefined
      for (const [key, r] of lanes) {
        // One lane's trouble doesn't keep the others from theirs: it's tried again on the next tick, and said on its row.
        try {
          const name = named(r, label)
          const lane = there.find((t) => t.id === r.thread)
          if (!lane) {
            await gone(leadId, key, r, link, label, archived ??= remoteCall<ThreadInfo[]>(link.id, 'thread.list', { archived: true }), seen)
            continue
          }
          // Unarchived there: one of its lanes again, its kept report of being archived gone.
          if (r.archived) {
            await keep(leadId, (s) => ({ ...withRemote(s, key, ({ archived: _, ...rest }) => rest), reports: (s.reports ?? []).filter((x) => x.id !== key) }))
          }
          // The user's now (they wrote to it there): not reported, said once.
          if (r.taken || ownership.taken.has(r.thread)) {
            if (!r.taken && !givenBackAfter(leadId, key, claimEpoch)) {
              await post(leadId, `${name} is the user's now (they wrote to it on ${label}): it isn't reported to you any more.`,
                { wake: false, quiet: true, mark: (s) => givenBackAfter(leadId, key, claimEpoch) ? s : withRemote(s, key, (x) => ({ ...x, taken: true })) })
            }
            continue
          }
          if (!ownership.owned?.has(r.thread) || lane.parentAt?.machine !== superego.machine.id || !await delivery.continues(leadThread, lane.parentAt.thread)) {
            problems[key] = ownership.owned ? 'Lane ownership unconfirmed.' : `Update Superego on ${label} to confirm lane ownership.`
            continue
          }
          seen.push({ key, info: lane, link })
          const { state: now } = lane.status
          if (now === 'error') failed[key] = { since: lane.activeAt, title: lane.title, ...(lane.status.msg ? { msg: lane.status.msg } : {}) }
          const current = await state.get(leadId)
          const note = current?.held?.[key]
          if (!current?.paused && note && !current.sending?.[key]) {
            if (await delivery.deliver(leadThread, key, note) === 'waiting') problems[key] = 'Waiting to confirm lane access before sending.'
          }
          if (now === 'working') {
            if (at - lane.activeAt < stall) continue
            const [call, history] = await Promise.all([
              remoteCall<{ activity: ThreadActivity | null }>(link.id, 'thread.activity', { thread: r.thread }).catch((error: unknown) => {
                console.error(`lead: reading what ${name} is doing failed:`, error)
                return { activity: null }
              }),
              remoteCall<{ entries: EntryLike[] }>(link.id, 'thread.history', { thread: r.thread, before: Number.MAX_SAFE_INTEGER, limit: STEP_ENTRIES }).catch((error: unknown) => {
                console.error(`lead: reading ${name}'s last step failed:`, error)
                return { entries: [] }
              }),
            ])
            const sinceStep = lastStep(lane.activeAt, history.entries, call.activity ?? undefined)
            if (at - sinceStep < stall) continue
            const activity = call.activity ? onBoard(call.activity) : undefined
            stalled[key] = { since: sinceStep, title: lane.title, ...(activity ? { activity } : {}) }
            if (r.warned === sinceStep) continue
            if (quieted(before?.quiet?.[key], sinceStep, at)) {
              await state.update(leadId, (s) => withRemote(s ?? {} as S, key, (x) => ({ ...x, warned: sinceStep })))
              continue
            }
            await post(leadId, stalledWords(name, at - sinceStep, activity), { mark: (s) => withRemote(s, key, (x) => ({ ...x, warned: sinceStep })) })
            continue
          }
          const outcome = outcomeOf(lane, at)
          if (!outcome || (r.reported ?? -1) >= lane.activeAt) continue
          const answer = outcome === 'done'
            ? (await remoteCall<{ text: string | null }>(link.id, 'thread.lastAnswer', { thread: r.thread })).text ?? undefined
            : undefined
          // Idle with nothing said: not started yet, more likely than finished.
          if (!answer && now === 'idle') continue
          // In Thread reports' words, as a lane here's report would be, naming it as a lane there.
          const report = (await describeReport(lane, async () => answer, {}, name, '(lane_read has the rest.)')).named + decidedWords(answer ?? '', r.thread)
          const proof = await proofFor(r.thread, answer, link)
          // An answer read after the first check can already be the user's. Confirm before publishing it.
          if (!(await claimLanes(link, [r.thread]))?.owned?.has(r.thread)) continue
          // Folded in the thread, as a lane's report here is: the lead's turn on it speaks if there's need. One that
          // errored is a failure, as Thread reports says a lane's here is: never folded away.
          // Kept for its Proof flag too (Board.remoteReports): what it said, how it ended; landed again from here once more.
          const said = answer?.trim().slice(0, REPORT_ANSWER)
          await post(leadId, report, {
            quiet: outcome !== 'error', failed: outcome === 'error',
            mark: (s) => withRemote(s, key, ({ landed: _, ...x }) => ({ ...x, reported: lane.activeAt, title: lane.title, outcome, ...(said ? { said } : {}), ...(proof ? { proof } : {}) })),
          })
        } catch (error) {
          if (superego.signal.aborted) return
          console.error(`lead: the tick failed for ${leadId}'s lane ${key}:`, error)
          problems[key] = `The lead can't follow it: ${message(error)}`
        }
      }
    }
  }

  /**
   * The machines leads here have lanes on, followed live (`machines.watchThreads`, by link id): a change of one of
   * this machine's leads' lanes there (its state, a question, archived or gone), or the machine coming back, pokes
   * the tick at once rather than on its interval. What it last saw of them (`seen`): `away` while it's unreachable.
   */
  const following = new Map<string, { stop: () => void; seen?: string }>()
  /** What of a machine's threads moves the tick: each of this machine's leads' lanes there, as it stands. */
  const lanesThere = (threads: ThreadInfo[]) => threads
    .filter((t) => t.parentAt?.machine === superego.machine.id)
    .map((t) => `${t.id}:${t.status.state}:${t.status.kind ?? ''}:${t.archived ? 'archived' : ''}`).sort().join(',')
  function follow(machines: Set<string>) {
    for (const [link, watch] of following) {
      if (machines.has(link)) continue
      watch.stop()
      following.delete(link)
    }
    for (const link of machines) {
      if (following.has(link)) continue
      const watch: { stop: () => void; seen?: string } = { stop: () => {} }
      following.set(link, watch)
      watch.stop = superego.machines.watchThreads(link, (threads) => {
        const seen = threads ? lanesThere(threads) : 'away'
        const was = watch.seen
        watch.seen = seen
        // Its first look (the tick that started it has read it), or gone away (the interval's tick says so, if it
        // stays away: a blip isn't told): nothing to do now.
        if (was === undefined || seen === was || seen === 'away') return
        void poke()
      })
    }
  }

  return {
    allowedOn, sendToRemote, mirror, prepareRemote, laneMachineFor, offerLanesMachine,
    remoteBusy, remoteThreads, remoteLanes, tickRemote, follow, markGivenBack,
  }
}
