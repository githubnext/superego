// Home: what's worth a look now, wherever the window has no particular thread in mind. Superego's page draws it (its
// `thread.lead`): the whole briefing while its conversation is empty, a strip of chips once you're talking. Under a
// greeting, what extensions say is worth a look (`home.section`: threads that need you, pull requests to merge, what
// runs next), each a section of rows that go to their thread; a row's button may ask whoever drew Home (the Superego agent) to see to
// it. It paints at once from what the window watches already (machines, threads and their facts): no call before it
// draws, and nothing spinning while something loads. Starting a thread from there (`useStartThread`) goes where the
// last one did.
import { createContext, useContext, type ReactNode } from 'react'
import type { Attachment, ThreadInfo } from '@superegotools/protocol'
import { Popover } from '@superegotools/ui'
import { isLive, sharedOf } from './machine-state.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { useLocalState } from './local-state.ts'
import { startFrom, startParams } from './NewThread.tsx'
import { Slot } from './placement.tsx'
import { useRegistry, type Registry } from './registry.tsx'
import { useAllThreads, useSelection, type NewThreadStart } from './state.tsx'

/** The machine the last thread started from here was on: the New thread dialog's, every window's. */
type Last = { machine?: string }

/**
 * Where a thread started from Home goes: the machine the last one was started on (connected), else this computer, else
 * the first connected; there, beside its most recently active thread (its project, profile, model and fields), as ⌘N
 * would start with that thread shown. None connected: nowhere yet.
 */
export function homeStart(machines: readonly MachineEntry[], threads: Record<string, ThreadInfo[] | undefined>, last: Last, like: (machine: string, thread: ThreadInfo) => NewThreadStart):
  { machine: MachineEntry; thread?: ThreadInfo; start: NewThreadStart } | undefined {
  const connected = sharedOf(machines).filter((m) => isLive(m))
  const machine = connected.find((m) => m.id === last.machine) ?? connected.find((m) => m.id === 'local') ?? connected[0]
  if (!machine) return undefined
  const thread = (threads[machine.id] ?? []).slice().sort((a, b) => b.activeAt - a.activeAt)[0]
  return { machine, ...(thread ? { thread } : {}), start: thread ? like(machine.id, thread) : { machine: machine.id } }
}

/**
 * Start a thread on `machine` as `start` says (its folder, profile, model, thinking, title, extensions' fields), with
 * its first message: Home's way, and a draft's (thread-draft.tsx). Answers the thread; the caller shows it.
 */
export async function startThread(dispatch: Registry['router']['dispatch'], machine: string, start: NewThreadStart, first: { prompt: string; attachments?: Attachment[] }, source: string): Promise<ThreadInfo> {
  return await dispatch('thread.start', startParams(start, first), { machine, source }) as ThreadInfo
}

/**
 * Starting a thread with a prompt, where Home starts them (`homeStart`): `where` says where in a few words ("superego",
 * "ledger · box"); `start(text)` starts it, shows it and answers it, or throws what went wrong; `ready`, whether
 * there's a machine to start it on.
 */
export function useStartThread(machines: readonly MachineEntry[]) {
  const registry = useRegistry()
  const threads = useAllThreads()
  const { select } = useSelection()
  const [last, setLast] = useLocalState<Last>('newThread', {}, { shared: true })
  const target = homeStart(machines, threads, last, (machine, thread) => startFrom(registry, machine, thread))
  const where = target ? [target.thread?.project.name, sharedOf(machines).filter((m) => m.state !== 'disabled').length > 1 || target.machine.id !== 'local' ? target.machine.label : undefined].filter(Boolean).join(' · ') : ''
  return {
    ready: Boolean(target), where, at: target?.start,
    async start(text: string): Promise<ThreadInfo> {
      if (!target) throw new Error('No machine is connected to start it on')
      const { machine, start: like } = target
      const created = await startThread(registry.router.dispatch, machine.id, like, { prompt: text }, 'home')
      setLast({ machine: machine.id })
      select({ machine: machine.id, thread: created.id })
      return created
    },
  }
}

/**
 * Who drew Home, to be asked to see to something from a row (the Superego agent, whose composer it fills): `ask(text)` puts `text` in
 * its composer to send; `ref(machine, thread)` is how a thread is named there (a mention). None: rows have no such
 * button.
 */
export type HomeAsk = { ask(text: string): void; ref(machine: string, thread: string): string }
const AskContext = createContext<HomeAsk | undefined>(undefined)
/** Whether Home is drawn as a strip of chips (each section's rows opening from its chip). */
const Compact = createContext(false)

/** Who to ask from a row's button, if anyone: see `HomeAsk`. */
export const useHomeAsk = () => useContext(AskContext)

/** A greeting for the time of day, quietly. */
const greeting = (hour: number) => hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'

/**
 * Home's briefing for `machines`: a greeting and how many threads are working, then the sections; with none, a word
 * that all's calm. `compact`: one line of chips, each section's opening to its rows. `ask`: who rows' buttons ask.
 */
export function HomeBriefing({ machines, compact = false, ask }: { machines: MachineEntry[]; compact?: boolean; ask?: HomeAsk }) {
  const threads = useAllThreads()
  const shown = machines.filter((m) => m.state !== 'disabled')
  const working = shown.reduce((n, m) => n + (threads[m.id] ?? []).filter((t) => t.status.state === 'working').length, 0)
  const sections = <Slot name="home.section" props={{ machines: shown }} />
  return (
    <AskContext.Provider value={ask}>
      <Compact.Provider value={compact}>
        {compact
          ? <div className="home-strip" aria-label="Home">{sections}</div>
          : (
            <div className="home">
              <header className="home__head">
                <h1 className="home__title">{greeting(new Date().getHours())}</h1>
                {working > 0 && <p className="home__sub">{working === 1 ? '1 thread working' : `${working} threads working`}</p>}
              </header>
              <div className="home__sections">{sections}</div>
              <p className="home__calm">Nothing waiting on you.</p>
            </div>
          )}
      </Compact.Provider>
    </AskContext.Provider>
  )
}

/**
 * In `home.section`: a card of rows under a heading (`title`, an `icon` before it, a `count` after); in Home's strip, a
 * chip saying as much (`chip`, else the title), its rows opening from it. Draw one only when there's something in it:
 * an empty section is no section. `open` (API ^5.75): the heading is a button to the whole of what it shows a part of
 * (All schedules), its `label` its tooltip.
 */
export function HomeSection({ title, icon, count, chip, open, children }: {
  title: string; icon?: ReactNode; count?: number; chip?: string; open?: { label: string; onClick(): void }; children: ReactNode
}) {
  const heading = (inner: ReactNode) => open
    ? <button type="button" className="home-section__open" title={open.label} aria-label={`${title}: ${open.label}`} onClick={open.onClick}>{inner}</button>
    : inner
  if (useContext(Compact)) {
    return (
      <Popover align="start" className="home-section__popover" trigger={
        <button type="button" className="home-chip" aria-label={count !== undefined ? `${title}: ${count}` : title}>
          {icon && <span className="home-section__icon" aria-hidden>{icon}</span>}
          {count !== undefined && <b className="home-chip__count">{count}</b>}
          <span>{chip ?? title}</span>
        </button>
      }>
        <section className="home-section" aria-label={title}>
          <h2 className="home-section__title">{heading(<span>{title}</span>)}</h2>
          <ul className="home-section__rows">{children}</ul>
        </section>
      </Popover>
    )
  }
  return (
    <section className="home-section" aria-label={title}>
      <h2 className="home-section__title">
        {heading(<>
          {icon && <span className="home-section__icon" aria-hidden>{icon}</span>}
          <span>{title}</span>
          {count !== undefined && <span className="home-section__count">{count}</span>}
        </>)}
      </h2>
      <ul className="home-section__rows">{children}</ul>
    </section>
  )
}

/**
 * A row of a `HomeSection`: a `glyph`, what it is (`title`) and a line about it (`detail`), and `meta` at the end (when,
 * how many). Pressed, `onClick`: go to the thread it's about, say. `action`: a button of its own at the end (Merge).
 */
export function HomeRow({ glyph, title, detail, meta, tooltip, onClick, action }: {
  glyph?: ReactNode; title: ReactNode; detail?: ReactNode; meta?: ReactNode; tooltip?: string; onClick(): void; action?: { label: string; onClick(): void; title?: string }
}) {
  return (
    <li className="home-row">
      <button type="button" className="home-row__button" title={tooltip} onClick={onClick}>
        {glyph && <span className="home-row__glyph">{glyph}</span>}
        <span className="home-row__text">
          <span className="home-row__title">{title}</span>
          {detail && <span className="home-row__detail">{detail}</span>}
        </span>
        {meta && <span className="home-row__meta">{meta}</span>}
      </button>
      {action && <button type="button" className="home-row__action" title={action.title} onClick={action.onClick}>{action.label}</button>}
    </li>
  )
}
