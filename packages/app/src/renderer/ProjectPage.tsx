// A project's page: what its row in the sidebar opens, in the main area (a place of its own, back and forward reach it:
// `useSelection().select({ project })`). Its header: the project's icon, name and folder, what extensions say of it
// (`project.facts`: its branch, worktrees left uncommitted), the machines it's on, and New thread. Then its
// conversation, a line per machine it runs on saying where it stands, which opens it (or, not started, its empty
// conversation). Then its pinned panes (`ProjectRecord.pins`, the same on every machine), each opening beside the
// conversation, and Pin a pane. Then the sections extensions draw (`project.section`), the core's Threads among them
// (order 50, room above it for others): every machine's threads of it, newest first. Its conversations' profiles draw
// in its slots too, each given its conversation (a lead's board, between On deck and Threads).
import { useMemo, useState, type ComponentType, type ReactNode } from 'react'
import { statusLabel, statusShape, unread, type Project, type ProjectPin, type ThreadInfo } from '@superegotools/protocol'
import {
  Button, ChatCircleIcon, ContextMenu, machineStyle, Menu, PlusIcon, SquareSplitHorizontalIcon, StatusGlyph, Tooltip,
} from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import type { ProjectSlotProps, UiApi } from './extension-api.ts'
import { Slot, paneMenu, useLayout } from './placement.tsx'
import { ProjectIcon } from './project-icon.tsx'
import { OnDeck, ON_DECK_ORDER } from './OnDeck.tsx'
import { newestRecord, openPin, pinIcon, pinTarget, pinTitle } from './project-pins.ts'
import { profileScope, useRegistry } from './registry.tsx'
import { shortPath } from './short-path.ts'
import { useAllProjects, useMachines, useSelection, useShell } from './state.tsx'
import { Chip, useOpenConversation, useSidebarModel } from './sidebar/Sidebar.tsx'
import { ago, isLane, keyOf, type At, type ProjectRow, type Seat } from './sidebar/model.ts'
import { sayFailure } from './sidebar/state.ts'
import './project-page.css'

/** The core's parts of the page: On deck, and the Threads section. */
export function registerProjectPage(core: UiApi) {
  core.slot('project.section', OnDeck, { order: ON_DECK_ORDER })
  core.slot('project.section', ProjectThreads, { order: THREADS_ORDER })
}

/** Where the core's Threads goes among the page's sections: those under it go above. */
export const THREADS_ORDER = 50

/** How many threads the Threads section lists before Show all. */
const SHOWN = 12

/** The page of the project `id`, as the sidebar's model has it (`row`); not listed (yet, or gone), a word saying so. */
export function ProjectPage({ id, row }: { id: string; row: ProjectRow | undefined }) {
  const machines = useMachines()
  const records = useAllProjects({ offline: true })
  if (!row) return <div className="sheet sheet--page"><div className="app__empty">No machine here has this project.</div></div>
  // The project as the first machine the window reaches has it (else as last heard), its pins the newest any machine has.
  const home = row.machines.find((m) => m.online) ?? row.machines[0]
  const base = home && records[home.id]?.find((p) => p.id === id)
  const newest = newestRecord(row.machines.map((m) => records[m.id]?.find((p) => p.id === id)))
  const project: Project | undefined = base && withPins(base, newest?.pins)
  const entries = row.machines.flatMap((seat) => machines.filter((m) => m.id === seat.id))
  const talks = conversationsOf(row, machines)
  return (
    <div className="sheet sheet--page project-page__sheet">
      <div className="project-page__scroll">
        <div className="project-page" data-project={id}>
          <Head row={row} home={home} project={project} machines={entries} />
          <Conversations row={row} />
          <Pinned row={row} pins={newest?.pins ?? []} />
          {project && <div className="project-page__sections"><Slot name="project.section" props={{ project, machines: entries }} profiles={drawnBy(talks, { project, machines: entries })} /></div>}
        </div>
      </div>
    </div>
  )
}

/** The project's conversations, a machine's each, whose profiles draw on its page: each with its profile's scope. */
function conversationsOf(row: ProjectRow, machines: readonly MachineEntry[]) {
  return row.leads.flatMap(({ machine: id, thread }) => {
    const machine = machines.find((m) => m.id === id)
    return machine && thread.profile ? [{ scope: profileScope(id, thread.profile), conversation: { machine, thread } }] : []
  })
}

/** What a slot's profiles' components are drawn with: the page's props, and each its conversation. */
const drawnBy = (talks: ReturnType<typeof conversationsOf>, props: ProjectSlotProps) =>
  talks.map(({ scope, conversation }) => ({ scope, props: { ...props, conversation } }))

const withPins = (project: Project, pins: ProjectPin[] | undefined): Project => {
  const { pins: _, ...rest } = project
  return pins?.length ? { ...rest, pins } : rest
}

/** Its icon, name and folder, what extensions say of it, the machines it's on; New thread in it. */
function Head({ row, home, project, machines }: { row: ProjectRow; home: Seat | undefined; project: Project | undefined; machines: MachineEntry[] }) {
  const { newThread } = useShell()
  const online = row.machines.find((m) => m.online)
  const paths = [...new Set(row.machines.map((m) => m.path))]
  return (
    <header className="project-page__head">
      <span className="project-page__icon"><ProjectIcon machine={home?.id ?? 'local'} project={row} size={28} /></span>
      <div className="project-page__about">
        <h1 className="project-page__name superego-selectable">{row.name}</h1>
        <div className="project-page__facts">
          {home && <span className="project-page__path superego-selectable" title={paths.join('\n')}>{shortPath(home.path)}</span>}
          {project && <Slot name="project.facts" props={{ project, machines }} profiles={drawnBy(conversationsOf(row, machines), { project, machines })} />}
          {row.machines.map((seat) => (
            <span key={seat.id} className={`project-fact project-page__machine ${seat.online ? '' : 'is-away'}`} data-machine={seat.id} title={seat.online ? seat.path : `${seat.label} is offline`}>
              <span className="project-page__dot" style={machineStyle(seat.colour)} aria-hidden />{seat.label}
            </span>
          ))}
        </div>
      </div>
      <Button variant="primary" className="project-page__new" disabled={!online} onClick={() => online && newThread({ machine: online.id, cwd: online.path })}>
        <PlusIcon size={13} weight="bold" aria-hidden />New thread
      </Button>
    </header>
  )
}

/**
 * Its conversation: a line for the one its row opens, or on several machines a line each, saying where it stands (its
 * title, and its status or when it was last active); none anywhere, a line that starts it.
 */
function Conversations({ row }: { row: ProjectRow }) {
  const openConversation = useOpenConversation()
  const several = row.leads.length > 1
  const open = (seat?: Seat) => void openConversation(row, seat).catch((error: unknown) => sayFailure('Projects', `Couldn’t open ${row.name}’s conversation`, error))
  const seats = several ? row.machines.filter((m) => m.lead) : []
  const lead = row.lead
  return (
    <div className="project-page__conversation">
      {several
        ? seats.map((seat) => <ConversationLine key={seat.id} at={seat.lead!} seat={seat} onOpen={() => open(seat)} />)
        : lead
          ? <ConversationLine at={lead} seat={row.machines.find((m) => m.id === lead.machine)} onOpen={() => open(row.machines.find((m) => m.id === lead.machine))} />
          : (
            <button type="button" className="project-convo" disabled={!row.machines.some((m) => m.online)} onClick={() => open()}>
              <ChatCircleIcon className="project-convo__icon" size={15} aria-hidden />
              <span className="project-convo__label">Conversation</span>
              <span className="project-convo__said">Not started</span>
              <span className="project-convo__go">Start</span>
            </button>
          )}
    </div>
  )
}

/** A machine's conversation: its title and where it stands, its machine's chip where that isn't this computer. */
function ConversationLine({ at, seat, onOpen }: { at: At; seat: Seat | undefined; onOpen(): void }) {
  const { thread } = at
  const said = where(thread)
  return (
    <button type="button" className={`project-convo ${seat?.online === false ? 'is-away' : ''}`} data-thread={keyOf(at)} onClick={onOpen}>
      <ChatCircleIcon className="project-convo__icon" size={15} aria-hidden />
      <span className="project-convo__label">Conversation</span>
      <span className="project-convo__said">
        <span className={`project-convo__title ${unread(thread) ? 'is-unread' : ''}`}>{thread.title}</span>
        {said && <span className="project-convo__status"> · {said}</span>}
      </span>
      <Chip seat={seat} />
      {statusShape(thread.status, thread.quiet) !== 'idle' && <StatusGlyph status={thread.status} quiet={thread.quiet} />}
      <span className="project-convo__go">Open</span>
    </button>
  )
}

/** Where a thread stands, in a few words: what it's doing or did ("Done: …"), else when it was last active. */
const where = (thread: ThreadInfo) => statusShape(thread.status, thread.quiet) === 'idle' ? ago(thread.activeAt) : statusLabel(thread.status, thread.quiet)

/**
 * The panes pinned to it, each opening beside its conversation (`pinTarget`), its right-click moving it along or
 * unpinning it; and Pin a pane, from the panes that thread's pane menu offers. Nothing pinned and nowhere to open one:
 * no Pinned at all.
 */
function Pinned({ row, pins }: { row: ProjectRow; pins: readonly ProjectPin[] }) {
  const target = pinTarget(row)
  if (!pins.length && !target) return null
  return (
    <section className="project-page__pinned" aria-label="Pinned">
      <h2 className="project-section__title">Pinned</h2>
      <div className="project-pins">
        {pins.map((pin, index) => <PinButton key={pin.id} row={row} pin={pin} index={index} count={pins.length} target={target} />)}
        {target && <AddPin row={row} target={target} pins={pins} />}
      </div>
    </section>
  )
}

/** Run a project action on the first machine it's on that the window reaches; the others take it from there. */
function useProjectAction(row: ProjectRow) {
  const dispatch = useRegistry().router.dispatch
  const home = row.machines.find((m) => m.online)
  return (id: string, params: Record<string, unknown>, doing: string) => {
    if (!home) return sayFailure('Projects', doing, new Error(`No machine with ${row.name} is reachable`))
    void dispatch(id, { id: row.id, ...params }, { machine: home.id, source: 'project page' }).catch((error: unknown) => sayFailure('Projects', doing, error))
  }
}

function PinButton({ row, pin, index, count, target }: { row: ProjectRow; pin: ProjectPin; index: number; count: number; target: At | undefined }) {
  const registry = useRegistry()
  const { select } = useSelection()
  const run = useProjectAction(row)
  const where = target && { machine: target.machine, thread: target.thread }
  const title = pinTitle(registry, pin, where)
  const Icon: ComponentType<{ size?: number; 'aria-hidden'?: boolean }> = pinIcon(registry, pin.kind, where) ?? SquareSplitHorizontalIcon
  const open = () => {
    if (!target) return
    void openPin(registry.router.dispatch, select, target, pin).catch((error: unknown) => sayFailure('Projects', `Couldn’t open ${title}`, error))
  }
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger>
        <button type="button" className="project-pin" data-pin={pin.id} data-kind={pin.kind} disabled={!target} title={target ? undefined : 'No machine with this project is reachable'} onClick={open}>
          <Icon size={14} aria-hidden /><span className="project-pin__title">{title}</span>
        </button>
      </ContextMenu.Trigger>
      <ContextMenu.Popup className="project-pin-menu">
        <Menu.Item disabled={!target} onClick={open}>Open</Menu.Item>
        <Menu.Separator />
        <Menu.Item disabled={index === 0} onClick={() => run('project.movePin', { pin: pin.id, to: index - 1 }, `Moving ${title}`)}>Move left</Menu.Item>
        <Menu.Item disabled={index === count - 1} onClick={() => run('project.movePin', { pin: pin.id, to: index + 1 }, `Moving ${title}`)}>Move right</Menu.Item>
        <Menu.Separator />
        <Menu.Item onClick={() => run('project.unpin', { pin: pin.id }, `Unpinning ${title}`)}>Unpin</Menu.Item>
      </ContextMenu.Popup>
    </ContextMenu.Root>
  )
}

/**
 * Pin a pane: the panes the thread pins open beside offers in its pane menu (those that show something by themselves),
 * but those pinned already.
 */
function AddPin({ row, target, pins }: { row: ProjectRow; target: At; pins: readonly ProjectPin[] }) {
  const registry = useRegistry()
  const where = { machine: target.machine, thread: target.thread }
  const kinds = paneMenu(registry, useLayout(where).placed, where).filter(({ kind }) => !pins.some((pin) => pin.kind === kind && pin.params === undefined))
  const run = useProjectAction(row)
  if (!kinds.length) return null
  return (
    <Menu.Root>
      <Menu.Trigger render={<button type="button" className="project-pin project-pin--add" />}>
        <PlusIcon size={13} aria-hidden /><span>Pin a pane</span>
      </Menu.Trigger>
      <Menu.Popup align="start" className="project-pin-menu">
        {kinds.map(({ kind, title, icon: Icon }) => (
          <Menu.Item key={kind} data-kind={kind} onClick={() => run('project.pin', { kind }, `Pinning ${title}`)}>
            <span className="project-pin-menu__row">{Icon ? <Icon size={14} aria-hidden /> : <SquareSplitHorizontalIcon size={14} aria-hidden />}{title}</span>
          </Menu.Item>
        ))}
      </Menu.Popup>
    </Menu.Root>
  )
}

/**
 * In `project.section`: a part of a project's page under a heading (`title`, a `count` after it), an `action` at its
 * end (Show all). Draw one only when there's something in it.
 */
export function ProjectSection({ title, count, action, children }: {
  title: string; count?: number; action?: { label: string; onClick(): void }; children: ReactNode
}) {
  return (
    <section className="project-section" aria-label={title}>
      <h2 className="project-section__title">
        <span>{title}</span>
        {count !== undefined && <span className="project-section__count">{count}</span>}
        {action && <button type="button" className="project-section__action" onClick={action.onClick}>{action.label}</button>}
      </h2>
      <ul className="project-section__rows">{children}</ul>
    </section>
  )
}

/**
 * A row of a `ProjectSection`: a `glyph`, what it is (`title`), small marks after it (`badges`), and at its end what
 * it says (`detail`) and when (`when`). Pressed, `onClick`.
 */
export function ProjectSectionRow({ glyph, title, badges, detail, when, onClick, ...data }: {
  glyph?: ReactNode; title: ReactNode; badges?: ReactNode; detail?: ReactNode; when?: ReactNode; onClick(): void
} & { [data: `data-${string}`]: string | undefined }) {
  return (
    <li className="project-row">
      <button type="button" className="project-row__button" onClick={onClick} {...data}>
        {glyph !== undefined && <span className="project-row__glyph">{glyph}</span>}
        <span className="project-row__title">{title}</span>
        {badges && <span className="project-row__badges">{badges}</span>}
        <span className="project-row__end">
          {detail && <span className="project-row__detail">{detail}</span>}
          {when && <span className="project-row__when">{when}</span>}
        </span>
      </button>
    </li>
  )
}

/**
 * In `project.facts`: a few words of what's true of the project, after its folder in its header (`main ↑3`, `2
 * uncommitted`); `title`, more on hover; `tone`: `warn` for something to see to.
 */
export function ProjectFact({ icon, title, tone, children }: { icon?: ReactNode; title?: string; tone?: 'warn'; children: ReactNode }) {
  const fact = <span className={`project-fact ${tone ? `project-fact--${tone}` : ''}`}>{icon}{children}</span>
  return title ? <Tooltip kind="detail" side="bottom" content={title}>{fact}</Tooltip> : fact
}

/**
 * The core's Threads: the project's threads on every machine (but its conversations, the page's first line), newest
 * first, each with its status, a lane's mark, its machine's chip; the first dozen, then Show all.
 */
function ProjectThreads({ project }: ProjectSlotProps) {
  const row = useSidebarModel().all.find((r) => r.id === project.id)
  const { select } = useSelection()
  const [all, setAll] = useState(false)
  const threads = useMemo(() => {
    if (!row) return []
    const leads = new Set(row.leads.map(keyOf))
    return row.threads.filter((at) => !leads.has(keyOf(at))).sort((a, b) => b.thread.activeAt - a.thread.activeAt)
  }, [row])
  if (!row || !threads.length) return null
  const shown = all ? threads : threads.slice(0, SHOWN)
  return (
    <ProjectSection title="Threads" count={threads.length} {...(threads.length > SHOWN ? { action: { label: all ? 'Show fewer' : 'Show all', onClick: () => setAll(!all) } } : {})}>
      {shown.map((at) => {
        const seat = row.machines.find((m) => m.id === at.machine)
        const shape = statusShape(at.thread.status, at.thread.quiet)
        return (
          <ProjectSectionRow key={keyOf(at)} data-thread={keyOf(at)} glyph={<StatusGlyph status={at.thread.status} quiet={at.thread.quiet} />}
            title={<span className={unread(at.thread) ? 'is-unread' : undefined}>{at.thread.title}</span>}
            badges={<>{isLane(at, row.leads) && <span className="project-badge">lane</span>}<MachineChip at={at} seat={seat} /></>}
            detail={shape === 'idle' ? undefined : statusLabel(at.thread.status, at.thread.quiet)} when={ago(at.thread.activeAt)}
            onClick={() => select({ machine: at.machine, thread: at.thread.id })} />
        )
      })}
    </ProjectSection>
  )
}

/** A thread's machine, where it isn't this computer: its chip, as the sidebar has it. */
function MachineChip({ at, seat }: { at: At; seat: Seat | undefined }) {
  const machine = useMachines().find((m) => m.id === at.machine)
  const named = seat ?? (machine && { id: machine.id, label: machine.label, ...(machine.colour !== undefined ? { colour: machine.colour } : {}) })
  return <Chip seat={named} />
}
