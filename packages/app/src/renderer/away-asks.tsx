// What's asked over the window about threads that aren't at hand: a job's question said to be a dialog (uncommitted files
// before archiving), whichever thread is shown; giving a start up, as its archive or its Cancel asks; and the name a
// thread's own machine is kept under. And the thread menu's items for them. The core's.
import { useEffect, useRef, useState } from 'react'
import { isStart, type Job, type JobChoice } from '@superegotools/protocol'
import { ConfirmDialog, HardDrivesIcon, PromptDialog, XIcon } from '@superegotools/ui'
import { forgetAsked, useAskedHere } from './asked-here.ts'
import { useJob, useJobs } from './away.tsx'
import type { SlotProps, UiApi } from './extension-api.ts'
import { dialogOf, JobAbout, useJobAnswer } from './job-row.tsx'
import { createStore } from './local-state.ts'
import { useRegistry } from './registry.tsx'
import { sayFailure } from './sidebar/state.ts'
import { ThreadMenuItem } from './thread-menu.tsx'
import { useAllThreads } from './state.tsx'

export function registerAway(core: UiApi) {
  core.slot('overlay', AwayAsks)
  core.slot('thread.menu', AwayMenu)
}

/** The questions, said to be asked over the window, of what this window asked for; and what this window asks itself. */
function AwayAsks() {
  const jobs = useJobs()
  const here = useAskedHere()
  // Over, it's no longer this window's: the next time may be another's.
  const seen = useRef(new Set<string>())
  useEffect(() => {
    for (const key of here) if (jobs[key]) seen.current.add(key)
    else if (seen.current.delete(key)) forgetAsked(key)
  }, [jobs, here])
  return (
    <>
      {Object.entries(jobs).filter(([key, job]) => here.includes(key) && dialogOf(job)).map(([key, job]) => <JobDialog key={`${job.id}/${job.token}`} at={key} job={job} />)}
      <GiveUp />
      <Keep />
    </>
  )
}

function JobDialog({ at, job }: { at: string; job: Job }) {
  const { answer } = useJobAnswer(job)
  const { confirm, alternative, cancel } = dialogOf(job)!
  // Answered (or closed with nothing to say so to), it goes; a failure keeps it, saying why.
  const [closed, setClosed] = useState(false)
  const answered = useRef(false)
  if (closed) return null
  const pick = async (choice: JobChoice) => { await answer(choice); answered.current = true }
  return (
    <ConfirmDialog className="job-dialog" title={job.title} description={job.detail} confirmLabel={confirm.label} cancelLabel={cancel?.label ?? 'Not now'}
      {...(alternative ? { alternative: { label: alternative.label, onSelect: () => pick(alternative) } } : {})}
      onConfirm={() => pick(confirm)}
      onClose={() => { setClosed(true); if (answered.current) return; if (cancel) void answer(cancel).catch(() => setClosed(false)); else forgetAsked(at) }}>
      <JobAbout job={job} detail={false} />
    </ConfirmDialog>
  )
}

// ── Giving a start up ─────────────────────────────────────────────────────────────────────────────────────────────
type Asked = { thread: string; answered(yes: boolean): void }
const givingUp = createStore<Asked | null>('start.givingUp', null)

/** Ask whether to give a start up while it runs; whether they said so. */
export const askGiveUp = (thread: string) => new Promise<boolean>((resolve) => {
  givingUp.get()?.answered(false)
  givingUp.set({ thread, answered: resolve })
})

function GiveUp() {
  const asked = givingUp.use()
  const job = useJob('local', asked?.thread ?? '')
  const start = useAllThreads().local?.find((t) => t.id === asked?.thread)
  const title = start?.title
  // It has started meanwhile, or is about to for sure: there's nothing to give up.
  const over = asked !== null && (!start || start.movedTo !== undefined || (job?.what === 'start' && !job.choices?.some((choice) => choice.cancel)))
  useEffect(() => {
    if (!over || !asked) return
    asked.answered(false)
    if (givingUp.get() === asked) givingUp.set(null)
  }, [over, asked])
  if (!asked || over) return null
  const done = (yes: boolean) => { asked.answered(yes); if (givingUp.get() === asked) givingUp.set(null) }
  return (
    <ConfirmDialog title={`Stop starting ${title ?? 'it'}?`} description="Your message goes back to the composer." confirmLabel="Stop" cancelLabel={`Keep ${job?.what === 'start' ? 'starting' : 'it'}`} tone="danger"
      onConfirm={() => done(true)} onClose={() => { if (givingUp.get() === asked) done(false) }} />
  )
}

// ── Keeping a machine ─────────────────────────────────────────────────────────────────────────────────────────────
const keeping = createStore<{ machine: string; noun: string; name: string } | null>('machine.keeping', null)

function Keep() {
  const asked = keeping.use()
  const dispatch = useRegistry().router.dispatch
  if (!asked) return null
  return (
    <PromptDialog title={`Keep this ${asked.noun}`} description="It stays when this thread is archived." label="Name" defaultValue={asked.name} confirmLabel="Keep"
      onSubmit={async (name) => { await dispatch('machine.keep', { id: asked.machine, name }, { machine: 'local', source: 'keep' }) }} onClose={() => keeping.set(null)} />
  )
}

/** In a thread's menu: what may be done about its start meanwhile (Cancel), and keeping the machine that's its own. */
function AwayMenu({ machine, thread }: SlotProps['thread.menu']) {
  const job = useJob(machine.id, thread.id)
  return (
    <>
      {job && meanwhile(job).map((choice) => <JobItem key={choice.id} job={job} choice={choice} thread={thread.id} />)}
      {machine.owner && machine.thread === thread.id && !job && !thread.archived && (
        <ThreadMenuItem icon={HardDrivesIcon} onClick={() => keeping.set({ machine: machine.id, noun: machine.kind?.noun ?? 'machine', name: thread.title })}>Keep this {machine.kind?.noun ?? 'machine'}…</ThreadMenuItem>
      )}
    </>
  )
}

/** What may be done about a job besides what it shows: all there is while it runs; asking, a start's Cancel. */
const meanwhile = (job: Job) => job.state === 'running' ? job.choices ?? [] : job.state === 'asking' && job.what === 'start' ? (job.choices ?? []).filter((c) => c.cancel) : []

function JobItem({ job, choice, thread }: { job: Job; choice: JobChoice; thread: string }) {
  const { answer } = useJobAnswer(job)
  const run = async () => {
    if (choice.cancel && isStart(thread) && !await askGiveUp(thread)) return
    await answer(choice)
  }
  return <ThreadMenuItem icon={XIcon} onClick={() => void run().catch((error: unknown) => sayFailure('Threads', `Couldn’t ${choice.label.toLowerCase()}`, error))}>{choice.label}</ThreadMenuItem>
}
