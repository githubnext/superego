// thread-reports: report-back. When a thread started by another (a child) ends a run (answered, failed or
// stopped) or comes to wait on a question, its parent gets a message saying so, from it, with the first lines of its
// answer, sent from it (signed "From [child](thread:<id>):", like thread_send's): "Finished.", or "Replied." when the
// run answered a thread_send of the parent's, or "Stopped" when a stop withdrew messages others had queued for it,
// saying how many were the parent's. Reports close together go as one message, naming each child. While the parent is in a run, they wait here (not in its
// queue) until that run ends, and what goes is decided then: one about a child the parent has read since (thread_read,
// waiting on it, say), or one that has been archived, isn't sent at all.
//
// Only while the child works for its parent: from its first message (thread_start's prompt), and from each the parent
// sends it (thread_send), until the user writes to it themselves (from a window or the command line), which hands it to
// them: their own conversation with it isn't reported. Runs in between (the child's own children reporting, say) are
// reported, so a grandchild's result makes its way up. Kept with the child (this extension's state: true, its
// parent's; false, the user's), so it holds across restarts. It's quiet (`ThreadInfo.quiet`), so a child working for
// its parent is unread and notifies only when it needs the user; but only while its parent hears (it's there, not
// archived, and not without thread-reports), and the user follows that one: a child whose report would reach no one is
// unread and notifies for itself. So does a hidden thread's (the Superego agent's): its parent hears it, but is in no list and speaks
// when asked, so its report doesn't reach the user, and the child's own notice is how they learn it's done.
//
// Reports are best-effort, a convenience, not delivery to rely on: which children their parents have read
// (`threads.noteRead`), the reports waiting to go (however long the parent's run) and which runs answered the parent
// are in memory, so after a restart a report that was waiting is lost, a run resumed then may report what the parent
// had read already, and a reply reads as "finished".
//
// A parent that can't take messages (stuck: its request too large for its provider, or failing the same way again)
// gets none: they'd only fail with it. Its reports wait, as for a run, until it runs again (retried), or go to the
// thread that continues it (`thread.handoff`), which its children report to from then on.
// A workflow that must know a child finished asks it (thread_read), not its report.
//
// A thread started from another machine (`parentAt`: a lead's lane there) has no parent here to report to: the
// machine that started it pulls (it reaches this one; this one may not reach it), in these same words
// (`describeReport`, which 'superego' exports: packages/daemon/src/reports.ts). Here it only works for that parent, from
// its start until the user writes to it themselves (an extension's message, the lead's relayed one, doesn't hand it to
// them), quiet meanwhile, and its agent is told its answer is relayed. The parent says it still hears its threads here
// as it reads them (`thread-reports.claim`, which answers those the user has taken over, so it stops relaying them). One
// whose parent hasn't for a long while (`LetGo`: its machine gone for good, or its lead archived there) is let go: an
// ordinary thread here, unread once it finishes, until its parent claims it again.
import { defineExtension, section } from '@earendil-works/pi-durable'
import { arr, obj, opt, str } from '@earendil-works/pi-schema'
import { defineAction, defineDaemonExtension, describeReport, reportAdmission, type ReportHow } from '@superegotools/daemon'
import { linkTo, RpcError, stuck, waitingForSignIn, type ThreadInfo } from '@superegotools/protocol'
import { about as reportsAbout } from './shared.ts'

/** How a report came (`ReportHow`): it replied to the parent, or was stopped. */
export type How = ReportHow

/** What reporting needs of the daemon. */
export type ReportsHost = {
  info(id: string): Promise<ThreadInfo | undefined>
  answer(id: string): Promise<string | undefined>
  /**
   * Send it a message (after its run, should one have started since `busy` said it hadn't): `from`, the child it's
   * about, when it's about one; `failed`, a child it's about errored (`MessageData.failed`: never folded away as routine).
   */
  send(id: string, text: string, from?: string, failed?: boolean): Promise<void>
  /** Whether it's in a run, or can't take messages (`stuck`): its reports wait for `idle`. */
  busy(thread: ThreadInfo): boolean
  /**
   * Optional shared admission gate (e.g. an external-agent Lead's single execution slot): checked right before
   * sending when there is at least one report to deliver. Returning `{ admitted: false }` keeps the batch `due`.
   */
  admit?(thread: ThreadInfo): Promise<{ admitted: boolean; release?: () => Promise<void> }>
  /** Whether its parent read it as it stands (or later): `threads.parentRead`. */
  read(thread: ThreadInfo): boolean
  /** Still eligible when a batch flushes, after reading the answer. */
  owned(thread: ThreadInfo): Promise<boolean>
}

/** How long a report waits for others to go with it: until none came for `quietMs`, and `maxMs` at most. */
export type Batching = { quietMs: number; maxMs: number }
export const BATCHING: Batching = { quietMs: 5_000, maxMs: 30_000 }

type Report = { thread: ThreadInfo; text: { alone: string; named: string }; how: How }

/**
 * Whether a child works for its parent, kept with it: `true`, its parent's here; `{ heard }`, its parent's on another
 * machine (`parentAt`), which last claimed it then; false, the user's.
 */
type Working = boolean | { heard: number }
const forParent = (working: Working | undefined) => working === true || (typeof working === 'object' && working !== null)

/**
 * When a thread started from another machine is let go (see the top): not claimed by its parent for `afterMs`; looked
 * at every `everyMs`.
 */
export type LetGo = { afterMs: number; everyMs: number }
export const LET_GO: LetGo = { afterMs: 3 * 24 * 60 * 60_000, everyMs: 10 * 60_000 }
/** How a parent checks its lanes here: `{ threads }` → `{ taken, owned }`. An omitted id is unknown, never permission. */
export const CLAIM = 'thread-reports.claim'
/** Tell thread-reports a parent is free again (e.g. after `lead.resume`), returning child ids currently queued for it. */
export const IDLE = 'thread-reports.idle'
/** Hand a child thread taken over by the user back to its parent: `{ thread, parent, machine? }` → `{ given, owned }`. */
export const GIVE_BACK = 'thread-reports.giveBack'

/** Timestamp of a structured vendor quota/rate-limit rejection on `thread.facts[kind].quota`, if any. */
function quotaAt(thread: ThreadInfo): number | undefined {
  const kind = thread.agent?.kind
  if (!kind) return undefined
  const fact = thread.facts?.[kind]
  if (!fact || typeof fact !== 'object' || Array.isArray(fact)) return undefined
  const quota = (fact as { quota?: unknown }).quota
  if (!quota || typeof quota !== 'object' || Array.isArray(quota)) return undefined
  const { reason, at } = quota as { reason?: unknown; at?: unknown }
  return typeof reason === 'string' && typeof at === 'number' ? at : undefined
}

/** Whether a thread's external agent recorded a structured vendor quota/rate-limit rejection. */
const quotaRejected = (thread: ThreadInfo) => quotaAt(thread) !== undefined

/** Newest vendor quota rejection timestamp already resumed past by Lead (`thread.facts.lead.quotaSeen`). */
function leadQuotaSeen(thread: ThreadInfo): number {
  const fact = thread.facts?.lead
  if (!fact || typeof fact !== 'object' || Array.isArray(fact)) return 0
  const seen = (fact as { quotaSeen?: unknown }).quotaSeen
  return typeof seen === 'number' ? seen : 0
}

/** Whether a parent thread has an external vendor quota rejection that has not been resumed past by Lead. */
function unresolvedQuota(thread: ThreadInfo): boolean {
  const at = quotaAt(thread)
  return at !== undefined && at > leadQuotaSeen(thread)
}

/** Whether a Lead thread is currently paused on a vendor quota/rate limit. */
function leadPausedOnQuota(thread: ThreadInfo): boolean {
  const fact = thread.facts?.lead
  if (!fact || typeof fact !== 'object' || Array.isArray(fact)) return false
  const paused = (fact as { paused?: unknown }).paused
  return Boolean(paused && typeof paused === 'object' && !Array.isArray(paused) && (paused as { kind?: unknown }).kind === 'quota')
}

/** Whether a thread hears its children's reports: it's there, in use, and not without them. */
const hears = (parent: ThreadInfo | undefined): parent is ThreadInfo => Boolean(parent && !parent.archived && !parent.without?.includes(reportsAbout.name))
/** Whether its children are quiet: it hears them, and the user follows it (it's listed, not hidden like the Superego agent's). */
const speaksFor = (parent: ThreadInfo | undefined) => hears(parent) && !parent.hidden

/**
 * Reports, batched by parent. `report` a child's run ending, its stop or its question (`How`); `idle` says a parent's
 * run ended, sending what waited for it; `stop` drops what's waiting.
 */
export function reporter(host: ReportsHost, { quietMs, maxMs }: Batching = BATCHING) {
  /**
   * `due`: its time came while the parent was in a run, so it goes when that run ends. `flushing`: it's being looked
   * at, so it goes once; `ended`: the parent's run ended meanwhile, so it's looked at again.
   */
  type Batch = { reports: Map<string, Report>; first: number; due?: boolean; flushing?: boolean; ended?: boolean; timer?: ReturnType<typeof setTimeout> }
  const batches = new Map<string, Batch>()

  async function flush(parent: string) {
    const batch = batches.get(parent)
    if (!batch || batch.flushing) return
    batch.flushing = true
    let retry = false
    let gate: { admitted: boolean; release?: () => Promise<void> } | undefined
    let going: Report[] = []
    try {
      const to = await host.info(parent)
      // Continued in another: they go to that one.
      if (to?.continuedIn) { moved(parent, to.continuedIn); flushing(to.continuedIn); return }
      if (!hears(to)) { batches.delete(parent); return }
      // In a run: it's decided what goes when the run ends, not now.
      if (host.busy(to)) {
        batch.due = true
        if (batch.ended) { batch.ended = false; retry = true }
        return
      }
      const snapshot = [...batch.reports.entries()]
      going = (await Promise.all(snapshot.map(async ([, r]) => {
        const now = await host.info(r.thread.id)
        // Archived since, or read since (by waiting on it, say): the parent has no use for it.
        return now && !now.archived && !host.read(r.thread) && await host.owned(now) ? r : undefined
      }))).filter((r) => r !== undefined)
      if (going.length && host.admit) {
        gate = await host.admit(to)
        if (!gate.admitted) {
          batch.due = true
          if (batch.ended) { batch.ended = false; retry = true }
          return
        }
      }
      for (const [id, r] of snapshot) {
        if (batch.reports.get(id) === r) batch.reports.delete(id)
      }
      if (batch.reports.size === 0) batches.delete(parent)
      else batch.due = true
    } finally {
      batch.flushing = false
      if (retry) flushing(parent)
    }
    if (!going.length) return
    // One child's: from it, as its own thread_send would be (a window says so); several's, from none of them.
    const failed = going.some((r) => r.thread.status.state === 'error')
    try {
      if (going.length === 1) await host.send(parent, going[0]!.text.alone, going[0]!.thread.id, failed)
      else await host.send(parent, going.map((r) => r.text.named).join('\n\n---\n\n'), undefined, failed)
    } catch (error) {
      await gate?.release?.()
      throw error
    }
  }
  const flushing = (parent: string) => { flush(parent).catch((error) => console.error(`thread-reports: to ${parent}:`, error)) }
  /** What waits for `from` waits for `to` instead, with what waits for it already. */
  function moved(from: string, to: string) {
    const batch = batches.get(from)
    if (!batch || from === to) return
    batches.delete(from)
    clearTimeout(batch.timer)
    const into = batches.get(to)
    if (!into) { batches.set(to, { reports: batch.reports, first: batch.first, due: true }); return }
    for (const [id, report] of batch.reports) into.reports.set(id, report)
    into.due = true
  }

  return {
    async report(thread: ThreadInfo, how: How = {}) {
      const parent = thread.parent
      // Waiting for sign-in, it hasn't finished: it reports when it goes on and does.
      if (!parent || thread.status.state === 'working' || waitingForSignIn(thread.status)) return
      // A child rejected by its external vendor's quota/rate limit shouldn't wake a parent on the same exhausted plan;
      // Lead records the report on its board and holds coordination until the user resumes.
      if (quotaRejected(thread)) {
        const to = await host.info(parent)
        if (to?.agent?.kind && to.agent.kind === thread.agent?.kind) return
      }
      let batch = batches.get(parent)
      if (!batch) batches.set(parent, batch = { reports: new Map(), first: Date.now() })
      // A later report of the same thread says where it stands now, keeping how the run it reports ended: a stop is
      // told after the run's end (or before, while the run's end is still being told).
      const was = batch.reports.get(thread.id)?.how
      const now: How = { ...(how.replied || was?.replied ? { replied: true } : {}), ...(how.stopped ?? was?.stopped ? { stopped: how.stopped ?? was!.stopped } : {}) }
      // Its answer as it is now, before it moves on.
      const text = await describeReport(thread, () => host.answer(thread.id), now)
      batch.reports.delete(thread.id)
      batch.reports.set(thread.id, { thread, text, how: now })
      // Due already: it goes with the rest when the parent's run ends.
      if (batch.due) return
      clearTimeout(batch.timer)
      batch.timer = setTimeout(() => flushing(parent), Math.max(0, Math.min(quietMs, batch.first + maxMs - Date.now())))
    },
    idle(parent: string) {
      const batch = batches.get(parent)
      if (batch?.flushing) batch.ended = true
      else if (batch?.due) flushing(parent)
    },
    pending(parent: string) {
      const batch = batches.get(parent)
      return batch ? [...batch.reports.keys()] : []
    },
    /** `from` is continued in `to`: what waited for it goes to `to` once its run ends. */
    moved,
    stop() {
      for (const batch of batches.values()) clearTimeout(batch.timer)
      batches.clear()
    },
  }
}

/** Why a reporting thread waits on a job within its turn. */
const REPORTS_DONE = 'Ending your turn reports you done, so wait on a job within it (process_wait).'

/** The extension, with reports batched as `batching` says. */
export const threadReports = (batching: Batching = BATCHING, letGo: LetGo = LET_GO) => defineDaemonExtension({
  ...reportsAbout,
  setup(s) {
    const info = (id: string) => s.threads.get(id).catch(() => undefined)
    // The threads in a run, as the hooks tell it; one resumed after a restart (no turnStart) shows working.
    const running = new Set<string>()
    const reports = reporter({
      info, answer: (id) => s.threads.lastAnswer(id), read: (thread) => s.threads.parentRead(thread),
      owned: async thread => !thread.without?.includes(reportsAbout.name) && await working.get(thread.id) === true,
      busy: (thread) => running.has(thread.id) || thread.status.state === 'working' || stuck(thread) || leadPausedOnQuota(thread) || unresolvedQuota(thread),
      admit: async (parent) => {
        if (!parent.agent?.kind) return { admitted: true }
        try {
          const res = await s.call('lead.claimSlot', { id: parent.id }) as { admitted?: boolean; external?: boolean }
          if (res?.admitted === false) return { admitted: false }
          if (res?.external) {
            return {
              admitted: true,
              release: () => s.call('lead.releaseClaim', { id: parent.id }).then(() => {}, () => {}),
            }
          }
          return { admitted: true }
        } catch (error) {
          if ((error as { kind?: unknown } | null)?.kind === 'not_found' || (error instanceof Error && error.message.startsWith('No method lead.claimSlot'))) return { admitted: true }
          throw error
        }
      },
      send: async (id, text, from, failed) => { await s.threads.send(id, text, { whenBusy: 'followUp', ...(from ? { from } : {}), ...(failed ? { failed } : {}) }) },
    }, batching)
    // The children whose run answers their parent's thread_send, so their report says "replied".
    const asked = new Set<string>()
    // Whether a child works for its parent (see the top): set by the messages it's sent, false once the user writes.
    const working = s.state<Working>()
    // The children whose parent doesn't speak for them (archived, or hidden: see the top), as last looked: checked for
    // each in use from the start, as a run starts (its parent's profile may have changed), and for a parent's children
    // as it's archived or brought back.
    const loud = new Set<string>()
    const settle = (id: string, quiet: boolean) => {
      if (quiet !== loud.has(id)) return
      if (quiet) loud.delete(id)
      else loud.add(id)
      s.invalidate()
    }
    const check = async (thread: ThreadInfo) => { if (thread.parent) settle(thread.id, speaksFor(await info(thread.parent))) }
    const childrenOf = async (id: string) => (await s.threads.list()).filter((t) => t.parent === id)
    s.threads.list().then((all) => Promise.all(all.map(check))).catch((error) => console.error('thread-reports: checking parents failed:', error))
    // Quiet, so a child's own finishing or failing isn't unread too: its parent hears it.
    s.quiet<Working>(({ id, state }) => forParent(state) && !loud.has(id))
    const report = async (thread: ThreadInfo, how: Parameters<typeof reports.report>[1] = {}) => {
      if (thread.parent && await working.get(thread.id) === true) await reports.report(thread, how)
    }
    s.thread<Working>({
      [reportAdmission]({ id, parent, parentAt, continues, prompt, state, by, from }) {
        // A local Lead follow-up names its sender. Handoff can change the parent during transforms;
        // a mismatch must refuse the send, not turn it into unrelated extension traffic.
        if (by === 'lead' && !prompt && from && (from !== parent || state !== true)) throw new Error('Local lane ownership not confirmed')
        if (continues && from === continues) return
        if (parentAt) {
          if (by === 'lead' && !prompt && !forParent(state)) throw new Error('Remote lane ownership not confirmed')
          if (!by && !prompt) return { state: false }
          return
        }
        if (!by) return { state: false }
        if (parent && from === parent) {
          return { state: true, accepted: prompt ? undefined : () => { asked.add(id) } }
        }
      },
      started: async (thread) => {
        if (thread.parentAt) await working.set(thread.id, { heard: Date.now() })
      },
      turnStart: async (thread) => {
        running.add(thread.id)
        // What waited for the thread it continues is its now.
        if (thread.continues) reports.moved(thread.continues, thread.id)
        await check(thread)
      },
      turnEnd: async (thread) => {
        running.delete(thread.id)
        // Its own children's reports waited for this.
        reports.idle(thread.id)
        const replied = asked.delete(thread.id)
        await report(thread, { replied })
        // For an external-agent Lead, a sibling child's report may have waited for this child's slot.
        if (thread.parent && thread.agent?.kind) reports.idle(thread.parent)
      },
      // What of the parent's it withdrew goes with the report of the run it stopped, told before this or after.
      stopped: (thread, { withdrawn }) => report(thread, { stopped: { withdrawn: withdrawn.filter((origin) => origin.from === thread.parent).length } }),
      blocked: (thread) => report(thread),
      // Told before it shows archived: its children are settled, not checked (they'd find it in use still).
      archived: async (thread) => {
        for (const child of await childrenOf(thread.id)) settle(child.id, false)
        if (thread.parent && thread.agent?.kind) reports.idle(thread.parent)
      },
      unarchived: async (thread) => { await Promise.all([thread, ...await childrenOf(thread.id)].map(check)) },
    })
    // Threads started from another machine: claimed by their parent there as it reads them, let go when it hasn't for
    // long (see the top). When it last did is kept with each, written at most every so often: it reads them often.
    const remember = Math.min(60 * 60_000, letGo.afterMs / 4)
    const heardOf = async (thread: ThreadInfo) => {
      const now = await working.get(thread.id)
      // Working for it since before claims were kept: as if claimed as this started.
      if (now === true) {
        const heard = Date.now()
        await working.update(thread.id, state => state === true ? { heard } : state)
        return heard
      }
      return typeof now === 'object' && now !== null ? now.heard : undefined
    }
    async function lookAway() {
      for (const thread of await s.threads.list()) {
        if (thread.parent || !thread.parentAt) continue
        const heard = await heardOf(thread)
        if (heard !== undefined) settle(thread.id, Date.now() - heard < letGo.afterMs)
      }
    }
    const looking = setInterval(() => { lookAway().catch((error) => console.error('thread-reports: letting go of threads unclaimed from another machine failed:', error)) }, letGo.everyMs)
    looking.unref?.()
    lookAway().catch((error) => console.error('thread-reports: letting go of threads unclaimed from another machine failed:', error))
    s.method(IDLE, ({ thread }) => {
      const pending = reports.pending(thread)
      reports.idle(thread)
      return { pending }
    }, { params: obj({ thread: str() }) })
    s.action(defineAction({
      id: GIVE_BACK, title: 'Give a lane back to its parent', expose: [], quiet: true,
      params: obj({ thread: str(), parent: str(), machine: opt(str()) }),
      async run({ thread: id, parent, machine }, context) {
        if (context.from || context.by !== 'lead') throw new RpcError('forbidden', 'Only the lead extension can give a lane back to its parent')
        const thread = await s.threads.get(id).catch((error: unknown) => {
          if ((error as { kind?: unknown } | null)?.kind === 'not_found') return undefined
          throw error
        })
        if (!thread || thread.archived || thread.without?.includes(reportsAbout.name) ||
            (machine === undefined ? thread.parent !== parent : thread.parentAt?.machine !== machine || thread.parentAt.thread !== parent)) {
          return { given: false, owned: false }
        }
        let given = false, owned = false
        await working.update(id, (state) => {
          given = false; owned = false
          if (forParent(state)) { owned = true; return state }
          if (state !== false) return state
          given = owned = true
          return thread.parent ? true : { heard: Date.now() }
        })
        if (given) {
          if (thread.parent) await check(thread)
          else settle(id, true)
          s.invalidate()
        }
        return { given, owned }
      },
    }))
    s.method(CLAIM, async ({ threads }) => {
      const taken: string[] = []
      const owned: string[] = []
      for (const id of threads) {
        const thread = await s.threads.get(id).catch(error => {
          console.error(`thread-reports: checking ownership of ${id} failed:`, error)
          return undefined
        })
        if (!thread || thread.archived || thread.without?.includes(reportsAbout.name) || (!thread.parent && !thread.parentAt)) continue
        const now = await working.get(id)
        if (now === false) { taken.push(id); continue }
        if (!forParent(now)) continue
        if (thread.parentAt) {
          if (typeof now !== 'object' || Date.now() - now.heard >= remember) {
            let renewed = false
            await working.update(id, state => {
              if (!forParent(state)) return state
              renewed = true
              return { heard: Date.now() }
            })
            if (!renewed) continue
          }
          settle(id, true)
        }
        owned.push(id)
      }
      return { taken, owned }
    }, { params: obj({ threads: arr(str()) }) })
    s.agent(defineExtension({
      name: 'thread-reports',
      sections: [section('thread_reports', async ({ conversationId }) => {
        const self = await info(String(conversationId))
        if (!self) return undefined
        const parent = self.parent ? await info(self.parent) : undefined
        const away = !self.parent && self.parentAt && typeof await working.get(self.id) === 'object' && !loud.has(self.id)
        return [
          !self.without?.includes('thread-tools') && 'Threads you start usually message you when they finish, fail or wait on a ' +
            'question: don\'t wait on them with thread_read or `sleep`; carry on, or end your turn.',
          hears(parent) && await working.get(self.id) === true && `Your turn's answer (its first lines) is ` +
            `relayed to ${linkTo(parent)} when it ends: no need to thread_send it. Put the outcome first. ${REPORTS_DONE}`,
          away && 'You were started by a thread on another machine, which reads you: your turn\'s answer (its first lines) is ' +
            `relayed to it when it ends. Put the outcome first. ${REPORTS_DONE}`,
        ].filter(Boolean).join('\n') || undefined
      })],
    }))
    return () => { clearInterval(looking); reports.stop() }
  },
})

export default threadReports()
