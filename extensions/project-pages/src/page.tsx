// A project's page: what its row in the sidebar opens while Project pages is on, in the main area (the core's place
// `{ project }`, which back and forward reach; claimed by `superego.projectPage`). Its header: the project's icon, name
// and folder, what extensions say of it (`project.facts`: its branch, worktrees left uncommitted), and New thread.
// Then a prompt for its conversation on a machine, and a line per conversation saying where it stands, which opens it.
// Then its pinned panes (`ProjectRecord.pins`, the core's, the same on every machine),
// each opening beside the conversation, and Pin a pane. Then the sections extensions draw (`project.section`), its own
// On deck (order 10) and Threads (order 50, room above it for others) among them: every machine's threads of it, newest
// first. Its conversations' profiles draw in its slots too, each given its conversation (a lead's board, between On
// deck and Threads).
import { useMemo, useRef, useState, type ComponentType } from 'react'
import { statusLabel, statusShape, unread, type Attachment, type Project, type ProjectPin, type ThreadInfo } from '@superegotools/protocol'
import {
  ComposerBox, useAttachmentReads, usePromptState, conversationOn, leadDraft, MachineMenu, SendButton, startParams, useAllThreads,
  newestRecord, openPin, paneKind, paneMenu, pinIcon, pinTarget, pinTitle, ProjectIcon, ProjectSection, ProjectSectionRow, profileScope, sayFailure, SeatChip as Chip,
  shortPath, Slot, ago, isLane, keyOf, useAllProjects, useLayout, useMachines, useOpenConversation, useRegistry, useSelection, useShell, useSidebarModel,
  type MachineEntry, type ProjectPageProps, type ProjectRow, type ProjectSlotProps, type SidebarAt as At, type SidebarSeat as Seat,
} from '@superegotools/app/ui'
import { Button, CaretDownIcon, machineStyle, ContextMenu, MachineName, Menu, PlusIcon, SquareSplitHorizontalIcon, StatusGlyph } from '@superegotools/ui'
import './page.css'

/** Where Threads goes among the page's sections: those under it go above. */
export const THREADS_ORDER = 50

/** How many threads the Threads section lists before Show all. */
const SHOWN = 12

/** The page of the project `id`, as the sidebar's model has it; not listed (yet, or gone), a word saying so. */
export function ProjectPage({ id }: ProjectPageProps) {
  const machines = useMachines()
  const records = useAllProjects({ offline: true })
  const model = useSidebarModel()
  const row = model.ready ? model.all.find((r) => r.id === id) : undefined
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
          <ProjectPrompt key={id} row={row} machines={entries} />
          {row.leads.length > 0 && <Conversations row={row} />}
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

/** Remove only a transparent frame common to all four edges of a square app icon. */
function fitHeaderImage({ target }: React.SyntheticEvent) {
  if (!(target instanceof HTMLImageElement)) return
  target.style.scale = ''
  if (target.naturalWidth !== target.naturalHeight) return
  const size = 256
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.drawImage(target, 0, 0, size, size)
  const { data } = ctx.getImageData(0, 0, size, size)
  let inset = size / 2
  for (let i = 0; i < size * size && inset; i++) {
    if (!data[i * 4 + 3]) continue
    const x = i % size, y = Math.floor(i / size)
    inset = Math.min(inset, x, y, size - 1 - x, size - 1 - y)
  }
  if (inset && inset < size / 2) target.style.scale = String(size / (size - 2 * inset))
}

/** Its icon, name and folder, what extensions say of it; New thread in it. */
function Head({ row, home, project, machines }: { row: ProjectRow; home: Seat | undefined; project: Project | undefined; machines: MachineEntry[] }) {
  const { newThread } = useShell()
  const online = row.machines.find((m) => m.online)
  const paths = [...new Set(row.machines.map((m) => m.path))]
  return (
    <header className="project-page__head">
      <span className="project-page__icon" onLoadCapture={fitHeaderImage}><ProjectIcon machine={home?.id ?? 'local'} project={row} size={28} /></span>
      <div className="project-page__about">
        <h1 className="project-page__name superego-selectable">{row.name}</h1>
        <div className="project-page__facts">
          {home && <span className="project-page__path superego-selectable" title={paths.join('\n')}>{shortPath(home.path)}</span>}
          {project && <Slot name="project.facts" props={{ project, machines }} profiles={drawnBy(conversationsOf(row, machines), { project, machines })} />}
        </div>
      </div>
      <Button variant="primary" className="project-page__new" disabled={!online} onClick={() => online && newThread({ machine: online.id, cwd: online.path })}>
        <PlusIcon size={13} weight="bold" aria-hidden />New thread
      </Button>
    </header>
  )
}

/** Keep the target even if it goes away. Never send a draft to a different machine on reconnect. */
function ProjectPrompt({ row, machines }: { row: ProjectRow; machines: MachineEntry[] }) {
  const projects = useAllProjects()
  const threads = useAllThreads()
  const { dispatch } = useRegistry().router
  const open = useOpenConversation()
  const choices = machines.map((machine) => ({ machine, online: machine.state === 'connected' }))
  const targetKey = `project:${row.id}`
  const [picked, pick] = usePromptState(`${targetKey}:machine`, choices.find((c) => c.online && c.machine.id === row.lead?.machine)?.machine
    ?? choices.find((c) => c.online)?.machine ?? machines[0]!)
  const choice = choices.find((c) => c.machine.id === picked.id)
  const machine = choice?.machine ?? picked
  const project = projects[machine.id]?.find((p) => p.id === row.id)
  const seat = row.machines.find((m) => m.id === machine.id)
  const listed = threads[machine.id]
  const [text, setText] = usePromptState(`${targetKey}:text`, '')
  const reads = useAttachmentReads(targetKey)
  const [files, setFiles] = usePromptState<Attachment[]>(`${targetKey}:files`, [])
  const input = useRef<HTMLTextAreaElement>(null)
  const [error, setError] = usePromptState(`${targetKey}:error`, '')
  const [pending, setPending] = usePromptState(`${targetKey}:pending`, false)
  const sending = useRef(false)
  const daemon = machine.machine?.id
  const replaced = picked.machine && daemon && picked.machine.id !== daemon
  const ready = choice?.online && !replaced && daemon && project && seat && listed !== undefined
  const send = async () => {
    const prompt = (input.current?.value ?? text).trim()
    if (reads.blocked() || !ready || (!prompt && !files.length) || pending || sending.current) return
    sending.current = true
    setPending(true)
    setError('')
    const options = { machine: machine.id, source: 'project page' }
    // Read the full list: a sidebar filter may hide the conversation, not make it a new one.
    const named = conversationOn(project, daemon)
    let thread = listed.find((t) => t.id === named && !t.archived)
    try {
      if (thread) {
        if (thread.project.id !== row.id) throw new Error(`The conversation on ${machine.label} doesn’t belong to ${row.name}`)
        await dispatch('thread.send', { thread: thread.id, text: prompt, ...(files.length ? { attachments: files } : {}), requestId: crypto.randomUUID() }, options)
      } else {
        const draft = leadDraft(machine.id, project)
        if (!draft) throw new Error(`${row.name} has no folder on ${machine.label}`)
        thread = await dispatch('thread.start', { ...startParams(draft, { prompt, attachments: files }), conversation: true }, options) as ThreadInfo
      }
    } catch (failure) {
      console.error(`Messaging ${row.name} on ${machine.label} failed`, failure)
      setError(failure instanceof Error ? failure.message : String(failure))
      sending.current = false
      setPending(false)
      return
    }
    // A pane failing to open after delivery isn't a failed send.
    // Don't pull the user back if they've moved on while it was sending.
    setText('')
    setFiles([])
    sending.current = false
    setPending(false)
    if (!input.current) return
    await open(row, { ...seat, lead: { machine: machine.id, thread } }).catch((cause: unknown) => sayFailure('Projects', `Couldn’t open ${row.name}’s conversation`, cause))
  }
  const target = choices.length === 1 && choice ? <MachineName machine={machine} /> : (
    <MachineMenu conversation choices={choices} value={machine} disabled={pending} onChange={(next) => { pick(next.machine); setError('') }} />
  )
  return (
    <ComposerBox reads={reads} className="project-prompt new-thread__composer" where={{ machine, cwd: seat?.path ?? '' }}
      text={text} setText={setText} inputRef={input} disabled={pending} aria-label="Message" placeholder={`Message ${row.name}…`}
      files={files} setFiles={setFiles} onError={setError} error={replaced ? <span role="alert">{machine.label}’s identity changed</span> : error && <span role="alert">{error}</span>}
      footer={false} action={<>
        {target}{!choice?.online && <span role="status">Offline</span>}
        <SendButton disabled={!ready || pending || reads.pending || (!text.trim() && !files.length)} onClick={() => void send()} />
      </>}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.nativeEvent.isComposing || event.keyCode === 229) return
        event.preventDefault()
        if (!event.repeat) void send()
      }} />
  )
}

/** Keep each existing conversation and its status one click away. */
function Conversations({ row }: { row: ProjectRow }) {
  const open = useOpenConversation()
  return (
    <div className="project-page__conversation">
      {row.machines.map((seat) => seat.lead && <ConversationLine key={seat.id} at={seat.lead} seat={seat}
        onOpen={() => void open(row, seat).catch((error: unknown) => sayFailure('Projects', `Couldn’t open ${row.name}’s conversation`, error))} />)}
    </div>
  )
}

function ConversationLine({ at, seat, onOpen }: { at: At; seat: Seat; onOpen(): void }) {
  const { thread } = at
  const lead = thread.profile?.name === 'lead'
  const said = where(thread)
  return (
    <button type="button" className={`project-convo ${seat.online ? '' : 'is-away'}`} data-thread={keyOf(at)} onClick={onOpen}
      aria-label={`Open ${lead ? 'lead' : 'conversation'} on ${seat.label}: ${thread.title} · ${said}`}>
      <span className="project-convo__dot" style={machineStyle(seat.colour)} aria-hidden />
      <span className="project-convo__machine">{seat.label}</span>
      <span className="project-convo__role">{lead && 'Lead'}</span>
      <span className={`project-convo__title ${unread(thread) ? 'is-unread' : ''}`}>{thread.title}</span>
      <span className="project-convo__status">
        {statusShape(thread.status, thread.quiet) !== 'idle' && <StatusGlyph status={thread.status} quiet={thread.quiet} />}
        <span>{said}</span>
      </span>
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
  const destinations = row.machines.map((seat) => ({ seat, at: seat.id === target?.machine ? target : pinTarget(row, seat.id) }))
  return (
    <section className="project-page__pinned" aria-label="Pinned">
      <h2 className="project-section__title">Pinned</h2>
      <div className="project-pins">
        {pins.map((pin, index) => <PinButton key={pin.id} row={row} pin={pin} index={index} count={pins.length} target={target} destinations={destinations} />)}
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

type PinDestination = { seat: Seat; at: At | undefined }

function PinButton({ row, pin, index, count, target, destinations }: {
  row: ProjectRow; pin: ProjectPin; index: number; count: number; target: At | undefined; destinations: PinDestination[]
}) {
  const registry = useRegistry()
  const { select } = useSelection()
  const run = useProjectAction(row)
  const title = pinTitle(registry, pin, target)
  const Icon: ComponentType<{ size?: number; 'aria-hidden'?: boolean }> = pinIcon(registry, pin.kind, target) ?? SquareSplitHorizontalIcon
  const split = destinations.length > 1
  const choices = destinations.map(({ seat, at }) => {
    const reason = !seat.online ? 'Offline' : !at ? 'No thread' : !paneKind(registry, pin.kind, at) ? 'Pane unavailable' : undefined
    const open = !at || reason ? undefined : () => {
      void openPin(registry.router.dispatch, select, at, pin).catch((error: unknown) => sayFailure('Projects', `Couldn’t open ${title} on ${seat.label}`, error))
    }
    const hint = target?.machine === seat.id ? (reason ? `Default · ${reason}` : 'Default') : reason
    return { seat, reason, hint, open }
  })
  const primary = choices.find(({ seat }) => seat.id === target?.machine)
  const label = split && primary ? `Open ${title} on ${primary.seat.label}` : title
  const tooltip = !primary ? 'No thread on a reachable machine' : primary.reason ? `${label}: ${primary.reason}` : label
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger>
        <span className={split ? 'project-pin-split' : undefined}>
          <button type="button" className="project-pin" data-pin={pin.id} data-kind={pin.kind} disabled={!primary?.open}
            aria-label={label} title={tooltip} onClick={primary?.open}>
            <Icon size={14} aria-hidden /><span className="project-pin__title">{title}</span>
            {split && primary && <span className="project-pin__dot" style={machineStyle(primary.seat.colour)} aria-hidden />}
          </button>
          {split && <Menu.Root>
            <Menu.Trigger className="project-pin project-pin--picker" aria-label={`Choose machine for ${title}`}>
              <CaretDownIcon size={11} aria-hidden />
            </Menu.Trigger>
            <Menu.Popup className="project-pin-machines">
              {choices.map(({ seat, open, hint }) => (
                <Menu.Item key={seat.id} disabled={!open} hint={hint} onClick={open}>
                  <span className="project-pin-menu__row"><span className="project-pin__dot" style={machineStyle(seat.colour)} aria-hidden />{seat.label}</span>
                </Menu.Item>
              ))}
            </Menu.Popup>
          </Menu.Root>}
        </span>
      </ContextMenu.Trigger>
      <ContextMenu.Popup className="project-pin-menu">
        <Menu.Item disabled={!primary?.open} onClick={primary?.open}>Open</Menu.Item>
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
 * Threads: the project's threads on every machine (but its conversations, the page's first line), newest
 * first, each with its status, a lane's mark, its machine's chip; the first dozen, then Show all.
 */
export function ProjectThreads({ project }: ProjectSlotProps) {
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
