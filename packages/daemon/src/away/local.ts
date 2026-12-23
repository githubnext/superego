// The threads' half, put together over the machines' (parts.ts): places, jobs and starts, where a thread went, and the
// actions on them. What's asked of each is judged by the router: what spends or deletes, and what a project's scripts
// said, is the user's alone.
import { join } from 'node:path'
import { defineAction, int, isKept, isStart, obj, opt, RpcError, str, type Job, type Router, type StartRefused, type ThreadId, type ThreadInfo, type ThreadPlace } from '@superegotools/protocol'
import type { CopyStore } from './copies.ts'
import { createArchives } from './archive.ts'
import { createWent, draftOfKept } from './ended.ts'
import { createJobs } from './jobs.ts'
import type { MachineUse, OwnedMachines, Owners } from './machines.ts'
import type { Store } from './parts.ts'
import { createPlaces } from './places.ts'
import { canStart, createStarts, type StartParams, type StartQueue } from './starts.ts'
import { createSuccessors } from './successors.ts'

const LOCAL = 'local'
/** How long an extension is given to stop what it made for a start, before it's asked to delete it all the same. */
const STOPPING = 5 * 60_000

/** What the threads' half needs of the daemon it's in. */
export type Here = {
  /** Its own id, as `thread.where` may name it. */
  id: string
  /** Start a thread here, as `thread.start` with a `requestId` answers. */
  start(params: StartParams): Promise<ThreadInfo | StartRefused>
  projectOf(cwd: string): Promise<ThreadInfo['project']>
  modelLabel(model: string): string | undefined
  extensionTitle(name: string): string
  /** The JOBS value. */
  publish(jobs: Record<string, Job>): void
}

export type LocalHalf = ReturnType<typeof createLocal>

export function createLocal({ store, dataDir, machines, copies, owners, use, here, times }: {
  store: Store; dataDir: string; machines: OwnedMachines; copies: CopyStore; owners: Owners; use: MachineUse; here: Here
  times?: Parameters<typeof createStarts>[0]['times']
}) {
  const places = createPlaces()
  const jobs = createJobs({ store, dir: join(dataDir, 'away'), publish: here.publish })
  const went = createWent(store)
  // PROVISIONAL: the queue's own (queue.ts) once it takes a refused first message, and lets a start's go.
  const queue: StartQueue = {
    move(start, to, refused) {
      machines.moveQueue(start, to)
      if (!refused) return
      const first = store.all<{ seq: number | null }>('SELECT min(seq) AS seq FROM held')[0]?.seq ?? 1
      const { id, text, attachments, at, why } = refused
      store.run('INSERT INTO held (seq, machine, thread, id, at, params, failed) VALUES (?, ?, ?, ?, ?, ?, ?)', first - 1, to.machine, to.thread, id, at, JSON.stringify({ text, ...(attachments.length ? { attachments } : {}) }), why)
    },
    drop(start) { dropHeld({ machine: LOCAL, thread: start }) },
  }
  const dropHeld = ({ machine, thread }: ThreadPlace) => store.run('DELETE FROM held WHERE machine = ? AND thread = ?', machine, thread)
  const starts = createStarts({
    store, machines, queue, places, jobs, went, startHere: here.start, projectOf: here.projectOf, modelLabel: here.modelLabel, extensionTitle: here.extensionTitle,
    madeFor: (start) => store.all<{ id: string }>('SELECT id FROM machines WHERE thread = ?', start)[0]?.id,
    stop: (extension, machine) => owners.ask(extension, (owner, call) => owner.stop(machine, call), STOPPING), ...(times ? { times } : {}),
  })

  const archives = createArchives({ store, machines, copies, jobs, owners, extensionTitle: here.extensionTitle })
  const successors = createSuccessors({ store, machines, archive: archives.begin })

  use.stays = (machine) => starts.using(machine) ? 'Its thread is being started' : archives.using(machine) ? 'It is being put away' : undefined
  use.archive = archives.begin
  use.takes = successors.take
  let ended = false
  machines.onEvent((machine, method, params) => {
    if (ended) return
    if (method === '$machines') { archives.sweep(); successors.sweep() }
    if (method === '$connection' && (params as { state?: string }).state === 'connected') successors.linked(machine)
  })

  /** `thread.where`: a machine by its link's id, or its daemon's. */
  function where({ machine, thread }: ThreadPlace): ThreadPlace | null {
    const link = machine === here.id ? LOCAL : store.all<{ id: string }>('SELECT id FROM machines WHERE daemon = ?', machine)[0]?.id ?? machine
    const to = went.where({ machine: link, thread })
    const end = to ?? { machine: link, thread }
    const kept = end.machine === LOCAL ? undefined : copies.keptOf(end.machine, end.thread)
    return kept ? { machine: LOCAL, thread: kept } : to
  }

  async function forget(thread: ThreadId) {
    if (isStart(thread)) return starts.synthetic.answer(thread, 'thread.forget', {}, {})
    if (!isKept(thread)) throw new RpcError('invalid', `Thread ${thread} isn't one kept here alone`)
    store.transaction(() => {
      copies.forget(thread)
      dropHeld({ machine: LOCAL, thread })
      went.forget({ machine: LOCAL, thread })
    })
  }

  return {
    places, jobs, starts, archives, went, where, forget,
    /** `thread.handoffDraft` of a thread kept here for good. */
    draft: (thread: ThreadId, at?: number) => draftOfKept(copies, thread, at),
    register(router: Pick<Router<never>, 'register'>): () => void {
      const at = { cwd: str({ minLength: 1 }), project: opt(str()) }
      const both = ['ui', 'cli'] as const
      const offs = [
        defineAction({ id: 'place.list', runs: 'machine', title: 'Places to start a thread', expose: [...both], quiet: true, params: obj(at), description: 'The places extensions offer to start a thread from a folder of this machine, besides the machines there are (`thread.start`\'s `place`).', run: async (query) => await canStart(query.cwd) ? places.list(query) : [] }),
        defineAction({ id: 'place.describe', runs: 'machine', title: 'What a thread at a place starts from', expose: [...both], quiet: true, params: obj({ ...at, place: str() }), description: 'One of `place.list`\'s: what a thread there starts from, and the models there\'ll be, as far as that\'s known before there is one.', run: (query) => places.describe(query) }),
        defineAction({ id: 'job.answer', runs: 'machine', title: 'Answer what a thread\'s start or archive asks', expose: [...both], consent: true, params: obj({ job: str(), token: str(), choice: str(), value: opt(str()) }), async run(answer) { await jobs.answer(answer); return null } }),
        defineAction({ id: 'job.log', runs: 'machine', title: 'Read the output of a thread\'s start or archive', expose: [...both], consent: true, quiet: true, params: obj({ job: str(), from: opt(int({ minimum: 0 })) }), run: (from) => jobs.log(from) }),
        defineAction({ id: 'thread.where', runs: 'machine', title: 'Where a thread is now', expose: [...both], quiet: true, params: obj({ machine: str(), thread: str() }), description: 'Where a thread that isn\'t where it was is: the thread a start became, or the copy kept of one whose machine is gone. Null: nowhere else.', run: where }),
        defineAction({ id: 'thread.forget', runs: 'machine', title: 'Delete a thread kept only here', expose: [...both], consent: true, params: obj({ thread: str() }), async run({ thread }) { await forget(thread); return null } }),
      ].map((action) => router.register(action))
      return () => { for (const off of offs) off() }
    },
    /** What was under way as this daemon last stopped goes on: once its extensions are set up, and its own threads there. */
    resume() { starts.resume(); archives.resume(); jobs.resume() },
    async end() { ended = true; starts.end(); archives.end(); await jobs.end() },
  }
}
