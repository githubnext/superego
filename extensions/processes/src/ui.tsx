// processes, UI half: a thread's servers (its own and its folder's) as one quiet chip in its header ("● Failed · 3",
// a menu to show them or restart one), a mark on its row in the sidebar while one runs or failed unseen, and a pane
// shaped like Changes: the list on top, the selected one's output below (live, in colour, following the end until
// scrolled up). A report when one wakes the thread is a card with its last lines (a notice of kind `processes.report`,
// a server's Restart under it); `process:<id>` links open it in the pane; the process_* tools have rows.
//
// What each offers goes by its kind: a server (meant to stay up) its Stop and Restart while up, its Restart once it
// died; a task (runs to completion) its Stop while it runs, and once it's done, a quiet Run again in the pane. One
// that names its restart action (an extension's own: Run's ⌃R) shows that action's keys where it's offered, and runs it.
//
// The agent reads the pane (what it lists, the one selected, whether its output follows the end) and acts in it
// (`usePaneActs`): `select` shows a process, `follow` scrolls its output to the end and follows it; marked, with what
// the agent showed under the header (Back, ×) until the user's next click or key in the pane, the keyboard left where
// it was. Its output is process_logs', not the read's.
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import {
  call, defineUiExtension, factsOf, has, HeaderChip, PaneMessage, PaneMoved, refuse, ThreadBadge, ThreadMenuItem, urlKind, useDispatch, usePaneActs, usePaneMention, useRegistry, useShortcut, useValue,
  type EntryProps, type MachineEntry, type PaneActHow, type ToolRowCall, type PaneProps, type PaneSuggestion, type SlotProps, type ThreadInfo,
} from '@superegotools/app/ui'
import type { PaneActAnswer } from '@superegotools/protocol'
import {
  ArrowClockwiseIcon, ArrowDownIcon, Button, CaretRightIcon, CheckIcon, Glyph, GlobeIcon, IconButton, PlayIcon, PulseIcon, Select, StopIcon, TerminalIcon, Tooltip, XIcon,
} from '@superegotools/ui'
import './styles.css'
import { parseLine, type Run, type Style } from './ansi.ts'
import {
  about, ended, endedHow, lastLine, LIST, live, MENTION, OUTPUT, ownRestart, PANE, READ, REPORT, SCHEME, span, stateWords, titleOf, TROUBLE,
  type OutputMark, type OutputSlice, type ProcessFacts, type ProcessInfo, type ReportData, type ToolDetails,
} from './shared.ts'

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.slot('header.chips', ProcessesChip)
    superego.slot('thread.badge', ProcessesMark)
    superego.slot('details.section', ProcessesDetails)
    superego.pane(PANE, { title: 'Processes', icon: PulseIcon, component: ProcessesPane, menu: true })
    // On the mat beside a thread with no pane open, a dev server's page (after its pull request, before its changes).
    superego.paneSuggestion(useServerSuggestion, { order: 20 })
    superego.entry(REPORT, Report)
    // `@process:` offers the thread's processes (and its folder's), the live ones first.
    superego.composer.mention({
      kind: MENTION, title: 'Processes', icon: PulseIcon,
      async list({ machine, thread }) {
        if (!thread || !has(machine, `ext:${about.name}`)) return []
        const list = await call<ProcessInfo[]>(machine.id, 'processes.list', { thread: thread.id })
        return list.map((p) => ({ id: p.id, label: shownTitle(p), detail: p.state, keywords: p.command, order: (live(p.state) ? 1e15 : 0) + (p.startedAt ?? 0) }))
      },
    })
    superego.link({
      match: `${SCHEME}:`,
      open(href, { machine, thread }) {
        if (!machine || !thread) return 'Open it from its thread'
        return superego.dispatch('pane.open', { thread: thread.id, kind: PANE, params: { id: href.slice(SCHEME.length + 1) } }, { machine })
          .then(() => undefined, (error: Error) => error.message)
      },
      target: (href) => `Process ${href.slice(SCHEME.length + 1)}`,
    })
    // A call's row is one quiet line: the process, and how it stands (or how the call went), a failure's last line
    // after; what it answered is folded under it.
    const subject = (c: ToolRowCall) => {
      const said = toolDetails(c)
      if (said) return said.title
      const { name, command, id } = c.call.arguments as { name?: string; command?: string; id?: string }
      return name ?? (command ? titleOf({ command }) : id) ?? null
    }
    const meta = (c: ToolRowCall) => {
      const said = toolDetails(c)
      return said ? <span className="processes-said">{said.state}{said.last && <span className="processes-said__last"> · {said.last}</span>}</span> : undefined
    }
    superego.tool('process_start', { meta, icon: TerminalIcon, verbs: ['Started', 'Starting', 'Couldn’t start'], subject, phrase: (n) => n === 1 ? 'started a process' : `started ${n} processes` })
    superego.tool('process_restart', { meta, icon: ArrowClockwiseIcon, verbs: ['Restarted', 'Restarting', 'Couldn’t restart'], subject, phrase: (n) => n === 1 ? 'restarted a process' : `restarted ${n} processes` })
    superego.tool('process_stop', { meta, icon: StopIcon, verbs: ['Stopped', 'Stopping', 'Couldn’t stop'], subject, phrase: (n) => n === 1 ? 'stopped a process' : `stopped ${n} processes` })
    superego.tool('process_logs', { meta, icon: TerminalIcon, verbs: ['Read', 'Reading', 'Couldn’t read'], subject, phrase: (n) => n === 1 ? 'read a process’s output' : `read processes’ output ${n}×` })
    superego.tool('process_wait', { meta, icon: TerminalIcon, verbs: ['Waited on', 'Waiting on', 'Couldn’t wait on'], subject, phrase: (n) => n === 1 ? 'waited on a process' : `waited on processes ${n}×` })
    superego.tool('process_list', { icon: TerminalIcon, verbs: ['Listed processes', 'Listing processes', 'Couldn’t list processes'], subject: () => null, phrase: () => 'listed processes' })
  },
})

/** What a process_* call's result says of its process (none from before they said, or from one that failed). */
const toolDetails = (c: ToolRowCall) => {
  const d = c.state === 'error' ? undefined : c.result?.details as ToolDetails | undefined
  return d && typeof d.title === 'string' && typeof d.state === 'string' ? d : undefined
}

const useList = (machine: MachineEntry, thread: ThreadInfo) => useValue<ProcessInfo[]>(machine, LIST, { scope: thread.id }) ?? undefined

/** In thread details (⌘I): a compact jump row when this thread has processes. */
function ProcessesDetails({ machine, thread }: SlotProps['details.section']) {
  const dispatch = useDispatch()
  const list = useList(machine, thread)
  const facts = factsOf<ProcessFacts>(thread, 'processes')
  const count = list?.length ?? ((facts?.running ?? 0) + (facts?.failed ?? 0))
  if (!count) return null
  const failed = list ? list.filter((p) => p.state === 'failed' && !p.seen).length : (facts?.failed ?? 0)
  const running = list ? list.filter((p) => live(p.state)).length : (facts?.running ?? 0)
  const status = failed ? `${failed} failed` : running ? `${running} live` : `${count}`
  const tone = failed ? ' is-error' : ''
  const open = () => void dispatch('pane.open', { thread: thread.id, kind: PANE }, { machine: machine.id, source: 'details' })
    .catch((error) => console.error(error))
  return (
    <button type="button" className="threads-details__surface-row" onClick={open}>
      <PulseIcon size={14} className="threads-details__row-icon" aria-hidden />
      <span className="threads-details__row-label">Processes</span>
      <span className={`threads-details__row-meta${tone}`}>{status}</span>
    </button>
  )
}

/** The first of a thread's processes serving a page, its own before its folder's: none while none says where. */
const serving = (list: ProcessInfo[] | undefined) => list?.find((p) => p.url && (p.state === 'running' || p.state === 'starting'))
/** An address as it's shown: its host, and its path past `/`. */
const shortUrl = (url: string) => { const u = URL.parse(url); return u ? `${u.host}${u.pathname === '/' ? '' : u.pathname}` : url }

/** A thread's dev server on the mat: its page, in the pane kind web pages open in. */
function useServerSuggestion({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }): PaneSuggestion | undefined {
  const registry = useRegistry()
  const p = serving(useList(machine, thread))
  const kind = p && urlKind(registry, { machine: machine.id, thread })
  return p && kind ? { kind, params: { url: p.url! }, title: 'Browser', detail: shortUrl(p.url!), icon: GlobeIcon } : undefined
}

// What an action pressed in this window last failed with, by machine: shown in the pane until dismissed.
const failures = new Map<string, string>()
const failureListeners = new Set<() => void>()
function setFailure(machine: string, message: string | undefined) {
  if (message === undefined) failures.delete(machine)
  else failures.set(machine, message)
  for (const listener of failureListeners) listener()
}
const useFailure = (machine: string) => useSyncExternalStore((change) => {
  failureListeners.add(change)
  return () => { failureListeners.delete(change) }
}, () => failures.get(machine))

/** What starts it again, by its kind and state: Start (never run), Restart (a server), Run again (a task that ended); none for a running task. */
function againOf(p: Pick<ProcessInfo, 'kind' | 'state'>): 'Start' | 'Restart' | 'Run again' | undefined {
  if (p.state === 'idle') return 'Start'
  if (p.kind === 'server') return 'Restart'
  return live(p.state) ? undefined : 'Run again'
}

const DOING: Record<string, string> = {
  'processes.restart': 'start it', 'processes.stop': 'stop it', 'processes.remove': 'remove it', 'processes.seen': 'mark it seen', 'processes.pickUrl': 'pick that address', 'pane.open': 'show it',
}

/**
 * Dispatch an action of the pane's, the chip's or a report's: a failure is said in the pane, which `reveal` (a thread,
 * where the pane isn't open: the chip's menu) opens to say it. `doing`: what it does, for that, unless `DOING` says.
 */
function useAct(machine: MachineEntry, reveal?: string) {
  const dispatch = useDispatch()
  const act = (id: string, params: Record<string, unknown>, doing = DOING[id] ?? id): void => void dispatch(id, params, { machine: machine.id, source: about.name }).then(
    () => setFailure(machine.id, undefined),
    (error: Error) => {
      console.error(`processes: ${id}: ${error.message}`)
      setFailure(machine.id, `Couldn’t ${doing}: ${error.message}`)
      if (reveal && id !== 'pane.open') act('pane.open', { thread: reveal, kind: PANE })
    },
  )
  return act
}
type Act = ReturnType<typeof useAct>

/** A button with words, its keys (when it has some) as keycaps in a tooltip saying what it does. */
const withKeys = (label: string, keys: string | undefined, button: ReactElement) => keys ? <Tooltip content={label} keys={keys} side="bottom">{button}</Tooltip> : button

/**
 * Start or restart one, in `thread`: by its own restart action, as its keys would run it, else (none, or none on the
 * machine now: its extension gone) Processes'.
 */
function useRestart(machine: MachineEntry, thread: ThreadInfo, act: Act) {
  const { router } = useRegistry()
  return (p: Pick<ProcessInfo, 'id' | 'restartAction' | 'by'>) => {
    const own = ownRestart(p)
    if (own && router.all(machine.id).some((a) => a.id === own)) act(own, { thread: thread.id }, 'start it')
    else act('processes.restart', { id: p.id })
  }
}

/** What went wrong: Processes' own trouble on the machine, and what this window last asked that failed; each dismissable. */
function Problems({ machine, act }: { machine: MachineEntry; act: Act }) {
  const trouble = useValue<string | null>(machine, TROUBLE)
  const failure = useFailure(machine.id)
  if (!trouble && !failure) return null
  return (
    <div className="processes-problems">
      {[[trouble, () => act('processes.dismiss', {})] as const, [failure, () => setFailure(machine.id, undefined)] as const]
        .filter(([text]) => text)
        .map(([text, dismiss], i) => (
          <div key={i} className="processes-problem" role="alert">
            <span className="superego-selectable">{text}</span>
            <IconButton label="Dismiss" onClick={dismiss}><XIcon size={12} aria-hidden /></IconButton>
          </div>
        ))}
    </div>
  )
}

/** Seconds since, ticking while it's shown. */
function useNow(every = 1000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(timer)
  }, [every])
  return now
}

/**
 * What a row calls it: one an extension put by its command (its name is the extension's handle on it, and its tag says
 * whose it is), the rest by name or command.
 */
const shownTitle = (p: ProcessInfo) => p.by.extension ? titleOf({ command: p.command }) : titleOf(p)

/** A process's mark: what state it's in, as the list, the chip and the report draw it. */
function Mark({ p, size = 'row' }: { p: Pick<ProcessInfo, 'state' | 'ready' | 'exitCode' | 'stopped'>; size?: 'row' | 'chip' }) {
  const cls = `processes-mark processes-mark--${size}`
  if (p.state === 'starting' || p.state === 'stopping') return <Glyph shape="working" className={cls} />
  if (p.state === 'idle') return <PlayIcon className={`${cls} is-idle`} size={10} weight="fill" aria-hidden />
  if (p.state === 'exited' && !p.stopped && p.exitCode === 0) return <CheckIcon className={`${cls} is-done`} size={12} weight="bold" aria-hidden />
  const state = p.state === 'exited' ? 'stopped' : p.state
  return <span className={`${cls} processes-dot is-${state}${p.state === 'running' && p.ready ? ' is-ready' : ''}`} aria-hidden />
}

/** What a row says at its end: its uptime, how it ended. */
function stateText(p: ProcessInfo, now: number) {
  if (p.state === 'idle') return ''
  if (p.state === 'starting') return 'Starting'
  if (p.state === 'stopping') return 'Stopping'
  if (p.state === 'running') return p.startedAt ? span(now - p.startedAt) : 'Running'
  if (p.state === 'lost') return 'Gone with a restart'
  if (p.stopped) return 'Stopped'
  const how = endedHow(p)
  return how.charAt(0).toUpperCase() + how.slice(1)
}

// ── The chip, and its rows in the menu ───────────────────────────────────────────────────────────────────────────────

/** What the chip says: the most pressing first. */
function chipOf(list: ProcessInfo[]): { state: string; label: string } | undefined {
  const failed = list.filter((p) => p.state === 'failed' && !p.seen)
  const starting = list.filter((p) => p.state === 'starting')
  const running = list.filter((p) => p.state === 'running' || p.state === 'stopping')
  const idle = list.filter((p) => p.state === 'idle')
  const total = list.filter((p) => live(p.state) || (p.state === 'failed' && !p.seen)).length
  if (failed.length) return { state: 'failed', label: total > 1 ? `Failed · ${total}` : 'Failed' }
  if (starting.length) return { state: 'starting', label: total > 1 ? `Starting · ${total}` : 'Starting' }
  if (running.length) return { state: 'running', label: running.length > 1 ? `${running.length} running` : 'Running' }
  // Only a definition (an extension's, before it's started): what starts it.
  if (idle.length === 1) return { state: 'idle', label: shownTitle(idle[0]!) }
  return undefined
}

function ProcessesChip({ machine, thread }: SlotProps['header.chips']) {
  const list = useList(machine, thread)?.filter((p) => p.kind === 'server' && (!ended(p.state) || p.state === 'failed'))
  const act = useAct(machine, thread.id)
  const restart = useRestart(machine, thread, act)
  const chip = list && chipOf(list)
  if (!list || !chip) return null
  const show = (id?: string) => act('pane.open', { thread: thread.id, kind: PANE, ...(id ? { params: { id } } : {}) })
  const menu = (
    <>
      <ThreadMenuItem icon={TerminalIcon} keys="processes.show" onClick={() => show()}>Show processes</ThreadMenuItem>
      {list.slice(0, 6).map((p) => (
        <ThreadMenuItem key={p.id} icon={p.state === 'idle' ? PlayIcon : ArrowClockwiseIcon} keys={ownRestart(p)} onClick={() => restart(p)}>{againOf(p)} {shownTitle(p)}</ThreadMenuItem>
      ))}
    </>
  )
  const title = list.map((p) => `${shownTitle(p)}: ${stateText(p, Date.now())}`).join('\n')
  return (
    <HeaderChip title={title} label="Processes" icon={TerminalIcon} menu={menu}>
      <span className={`processes-chip is-${chip.state}`}>
        <Mark p={{ state: chip.state === 'failed' ? 'failed' : chip.state === 'idle' ? 'idle' : chip.state === 'starting' ? 'starting' : 'running' }} size="chip" />
        <span>{chip.label}</span>
      </span>
    </HeaderChip>
  )
}

// ── The sidebar mark ─────────────────────────────────────────────────────────────────────────────────────────────────

function ProcessesMark({ thread }: SlotProps['thread.badge']) {
  const facts = factsOf<ProcessFacts>(thread, about)
  if (!facts) return null
  const state = facts.failed ? 'failed' : facts.starting ? 'starting' : 'running'
  const label = facts.failed ? `${facts.failed} process${facts.failed > 1 ? 'es' : ''} failed` : facts.starting ? 'a process starting' : `${facts.running} process${facts.running > 1 ? 'es' : ''} running`
  return (
    <ThreadBadge label={label}>
      <TerminalIcon className={`processes-badge is-${state}`} size={12} weight="bold" aria-hidden />
    </ThreadBadge>
  )
}

// ── The pane ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function ProcessesPane({ machine, thread, pane }: PaneProps) {
  const list = useList(machine, thread)
  const act = useAct(machine)
  const now = useNow()
  const asked = (pane.params as { id?: string } | undefined)?.id
  const selected = list && (list.find((p) => p.id === asked) ?? list.find((p) => p.state === 'failed' && !p.seen) ?? list.find((p) => live(p.state)) ?? list[0])
  usePaneMention(selected ? { kind: MENTION, id: selected.id, title: shownTitle(selected) } : undefined)
  const output = useRef<OutputControl>(undefined)
  const acts = useProcessActs({ machine, thread, pane, list, selected, asked, output })
  if (machine.state !== 'connected') return <PaneMessage>{machine.label} is offline.</PaneMessage>
  if (!list) return <PaneMessage>Loading…</PaneMessage>
  if (!list.length || !selected) return <><Problems machine={machine} act={act} /><PaneMessage>No processes. An agent starts one with process_start.</PaneMessage></>
  const pick = (id: string) => act('pane.update', { thread: thread.id, pane: pane.id, params: { id } })
  // Scope headings only once a folder's process is among them.
  const folders = list.some((p) => 'folder' in p.owner)
  const groups: { title?: string; items: ProcessInfo[] }[] = folders
    ? [
        { title: 'This thread', items: list.filter((p) => !('folder' in p.owner)) },
        { title: thread.project?.name ?? thread.cwd.split('/').pop() ?? 'Folder', items: list.filter((p) => 'folder' in p.owner) },
      ].filter((g) => g.items.length)
    : [{ items: list }]
  return (
    <div className="processes-pane" onPointerDown={acts.take} onKeyDown={() => { if (!acts.moved?.error) acts.take() }}>
      {acts.moved && <PaneMoved onDone={acts.leave} {...(acts.moved.back && !acts.moved.error ? { onBack: acts.moved.back } : {})} {...(acts.moved.error ? { error: true } : {})}>{acts.moved.what}</PaneMoved>}
      <Problems machine={machine} act={act} />
      <div className="processes-list" role="listbox" aria-label="Processes">
        {groups.map((group, i) => (
          <div key={i} className="processes-group">
            {group.title && <div className="processes-group__title">{group.title}</div>}
            {group.items.map((p) => <Row key={p.id} machine={machine} thread={thread} p={p} now={now} selected={p.id === selected.id} marked={p.id === acts.marked} onPick={() => pick(p.id)} act={act} />)}
          </div>
        ))}
      </div>
      <Selected key={selected.id} machine={machine} thread={thread} p={selected} act={act} output={output} />
    </div>
  )
}

/** The selected process's output as the pane's acts reach it: whose, following its end or not, how much is shown. */
type OutputControl = { id: string; loaded(): boolean; follow(): void; following(): boolean; lines(): number; scroll(): number; scrollTo(top: number): void }

/** Whose a process is, as a read says it. */
const ownerWords = (owner: ProcessInfo['owner']) => 'thread' in owner ? "this thread's" : 'folder' in owner ? "the folder's" : "the machine's"

/**
 * The pane read and acted in (pane-acts: the agent's `pane_read`, `select` and `follow`; the command line's as the
 * user's). A read says what it lists and which is selected, not the output (process_logs reads that). `select` changes
 * the pane's `id` (by the agent's, `pane.update`), `follow` scrolls the output to its end and follows it; each marks the
 * row and says what the agent showed (Back, ×) until the user's next click or key in the pane. Acts name a process by
 * its id, not a place on screen: no rev.
 */
function useProcessActs({ machine, thread, pane, list, selected, asked, output }: {
  machine: MachineEntry; thread: ThreadInfo; pane: PaneProps['pane']; list: ProcessInfo[] | undefined; selected: ProcessInfo | undefined
  asked: string | undefined; output: { current: OutputControl | undefined }
}) {
  const dispatch = useDispatch()
  /** The row the agent showed, marked until the user takes the pane over. */
  const [marked, setMarked] = useState<string>()
  const [moved, setMoved] = useState<{ what: ReactNode; back?: () => void; error?: boolean }>()
  const leave = () => { setMarked(undefined); setMoved(undefined) }
  const take = () => { if (moved || marked) leave() }
  const failed = (answer: PaneActAnswer, by: PaneActHow['by'] = 'agent') => {
    if (!answer.ok && answer.refused !== 'busy') setMoved({ error: true, what: `${by === 'agent' ? "The agent couldn't" : "Couldn't"} show that here: ${answer.message}` })
    return answer
  }
  const show = (id: string, by?: 'agent') => dispatch('pane.update', { thread: thread.id, pane: pane.id, params: { id }, ...(by ? { by } : {}) }, { machine: machine.id, source: about.name })
  const named = (p: ProcessInfo) => `${p.id} (${shownTitle(p)})`
  /** The process asked for, or why there's none. */
  const find = (id: string, how: PaneActHow): ProcessInfo | PaneActAnswer => {
    if (!list) return refuse('failed', `Pane ${pane.id}'s processes haven't loaded yet.`)
    return list.find((p) => p.id === id) ?? failed(refuse('invalid', `Pane ${pane.id} lists no process ${id}: ${list.length ? `it lists ${list.map(named).join(', ')}` : 'it lists none'}.`), how.by)
  }
  /** Select `id` (the pane's params, unless it shows it by them already): the one it showed before, for Back. */
  const selectIt = async (p: ProcessInfo, how: PaneActHow) => {
    const was = selected?.id
    if (asked !== p.id) await show(p.id, how.by === 'agent' ? 'agent' : undefined)
    setMarked(p.id)
    return was !== p.id ? was : undefined
  }
  /** The output drawn for `id`, once it is and has what it's read so far (selected anew, it's drawn again). */
  const outputOf = async (id: string) => {
    for (let waited = 0; waited < 3_000; waited += 25) {
      if (output.current?.id === id && output.current.loaded()) return output.current
      await new Promise((done) => setTimeout(done, 25))
    }
    return output.current?.id === id ? output.current : undefined
  }
  usePaneActs({
    read: () => {
      if (!list) return refuse('failed', `Pane ${pane.id}'s processes haven't loaded yet.`)
      const out = selected && output.current?.id === selected.id ? output.current : undefined
      const lines = [
        `Pane ${pane.id} (processes): ${list.length} process${list.length === 1 ? '' : 'es'}, this thread's${list.some((p) => 'folder' in p.owner) ? " and its folder's" : ''}.`,
        ...list.map((p) => {
          const notes = [p.id === selected?.id && 'selected', p.id === marked && 'marked'].filter(Boolean)
          return `- ${named(p)}, a ${p.kind}, ${ownerWords(p.owner)}: ${stateWords(p)}${notes.length ? ` (${notes.join(', ')})` : ''}`
        }),
        selected
          ? `Selected: ${named(selected)}, its output below: ${out ? `${out.lines()} line${out.lines() === 1 ? '' : 's'} shown, ${out.following() ? 'following its end' : 'scrolled up from its end'}` : 'not drawn yet'}.`
          : 'Nothing selected.',
        'What they print isn\'t given here: process_logs { id } reads it.',
      ]
      return { ok: true, text: lines.join('\n') }
    },
    select: async (args, how: PaneActHow) => {
      const p = find(String(args.id), how)
      if (!('command' in p)) return p
      const was = await selectIt(p, how)
      if (how.by === 'agent') setMoved({ what: <>Shown by the agent: <code>{shownTitle(p)}</code></>, ...(was ? { back: () => void show(was) } : {}) })
      return { ok: true, text: `Showing process ${named(p)}: ${stateWords(p)}, in pane ${pane.id}, selected and marked, its output below; the keyboard stays where it was.` }
    },
    follow: async (args, how: PaneActHow) => {
      const id = typeof args.id === 'string' ? args.id : selected?.id
      if (!id) return failed(refuse('invalid', `Pane ${pane.id} lists no processes to follow.`), how.by)
      const p = find(id, how)
      if (!('command' in p)) return p
      const was = await selectIt(p, how)
      const out = await outputOf(p.id)
      if (!out) return failed(refuse('failed', `${shownTitle(p)}'s output isn't drawn in pane ${pane.id}.`), how.by)
      const before = out.scroll()
      out.follow()
      if (how.by === 'agent') {
        setMoved({ what: <>Shown by the agent: <code>{shownTitle(p)}</code>'s output, at its end</>, back: was ? () => void show(was) : () => out.scrollTo(before) })
      }
      return { ok: true, text: `Following process ${named(p)}'s output in pane ${pane.id}: at its end (${out.lines()} line${out.lines() === 1 ? '' : 's'} shown), following it as it grows; the keyboard stays where it was.` }
    },
  })
  return { marked, moved, leave, take }
}

function Row({ machine, thread, p, now, selected, marked, onPick, act }: {
  machine: MachineEntry; thread: ThreadInfo; p: ProcessInfo; now: number; selected: boolean; marked: boolean; onPick(): void; act: Act
}) {
  const again = againOf(p)
  const keys = useShortcut(ownRestart(p) ?? '', machine.id)
  const restart = useRestart(machine, thread, act)
  return (
    <div role="option" aria-selected={selected} tabIndex={0} className={`processes-row is-${p.state}${selected ? ' is-selected' : ''}${marked ? ' is-marked' : ''}`} data-process={p.id} onClick={onPick}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick() } }} title={p.command}>
      <Mark p={p} />
      <span className="processes-row__title">{shownTitle(p)}</span>
      {p.by.extension && <span className="processes-tag">{p.by.extension}</span>}
      <span className="processes-row__state">
        {p.state === 'idle'
          ? withKeys('Start', keys, <Button className="processes-row__start" onClick={(e) => { e.stopPropagation(); restart(p) }}>Start</Button>)
          : stateText(p, now)}
      </span>
      {p.state !== 'idle' && (
        <span className="processes-row__actions" onClick={(e) => e.stopPropagation()}>
          {again && <IconButton label={again} keys={keys} onClick={() => restart(p)}><ArrowClockwiseIcon size={13} aria-hidden /></IconButton>}
          {live(p.state)
            ? <IconButton label="Stop" onClick={() => act('processes.stop', { id: p.id })}><StopIcon size={13} aria-hidden /></IconButton>
            : <IconButton label="Remove" onClick={() => act('processes.remove', { id: p.id })}><XIcon size={13} aria-hidden /></IconButton>}
        </span>
      )}
    </div>
  )
}

/** The selected process: what it runs where (and the page it serves, one picked of several), its buttons, and its output. */
function Selected({ machine, thread, p, act, output }: { machine: MachineEntry; thread: ThreadInfo; p: ProcessInfo; act: Act; output?: { current: OutputControl | undefined } }) {
  const browser = urlKind(useRegistry(), { machine: machine.id, thread })
  // Seen: its failure no longer marks the thread.
  useEffect(() => { if (p.state === 'failed' && !p.seen) act('processes.seen', { id: p.id }) }, [p.id, p.state, p.seen])
  const home = p.cwd.replace(/^\/(Users|home)\/[^/]+/, '~')
  const again = againOf(p)
  const keys = useShortcut(ownRestart(p) ?? '', machine.id)
  const restart = useRestart(machine, thread, act)
  return (
    <div className="processes-selected">
      <div className="processes-bar">
        <span className="processes-bar__command superego-selectable" title={`${p.command}\n${p.cwd}`}>{p.command}</span>
        <span className="processes-bar__cwd superego-selectable" title={p.cwd}><bdi dir="ltr">{home}</bdi></span>
        <span className="processes-bar__buttons">
          {again && (
            // A task's Run again is quiet: what it came to is its result, running it again only sometimes wanted.
            withKeys(again, keys, (
              <Button variant={again === 'Run again' ? 'ghost' : 'default'} onClick={() => restart(p)}>
                {again === 'Start' ? <PlayIcon size={12} aria-hidden /> : <ArrowClockwiseIcon size={12} aria-hidden />}{again}
              </Button>
            ))
          )}
          {live(p.state)
            ? <Button onClick={() => act('processes.stop', { id: p.id })}><StopIcon size={12} aria-hidden />Stop</Button>
            : p.state !== 'idle' && <Button onClick={() => act('processes.remove', { id: p.id })}>Remove</Button>}
        </span>
      </div>
      {p.url && live(p.state) && (
        <div className="processes-url">
          <GlobeIcon size={12} aria-hidden />
          {p.urls && p.urls.length > 1
            ? <Select className="processes-url__pick" aria-label="Address" options={p.urls.map((url) => ({ value: url, label: url }))} value={p.url} onChange={(url) => act('processes.pickUrl', { id: p.id, url })} />
            : <span className="processes-url__address superego-selectable" title={p.url}>{shortUrl(p.url)}</span>}
          {browser && <Button onClick={() => act('pane.open', { thread: thread.id, kind: browser, params: { url: p.url! } })}>Open in Browser</Button>}
        </div>
      )}
      {p.error && ended(p.state) && p.state !== 'lost' && p.exitCode === undefined && <div className="processes-problem" role="alert"><span className="superego-selectable">{p.error}</span></div>}
      <Output machine={machine} p={p} {...(output ? { control: output } : {})} />
    </div>
  )
}

// ── Output: a live tail with colours ─────────────────────────────────────────────────────────────────────────────────

const MAX_LINES = 5000

/** Output as lines of runs, built as it arrives: whole lines parsed once, the line still being written kept raw. */
type Tail = { lines: Run[][]; dropped: number; pending: string; style: Style; have: number | undefined; earlier: boolean }
const emptyTail = (): Tail => ({ lines: [], dropped: 0, pending: '', style: {}, have: undefined, earlier: false })

function append(tail: Tail, text: string) {
  const parts = (tail.pending + text).split('\n')
  tail.pending = parts.pop()!
  for (const line of parts) {
    const parsed = parseLine(line, tail.style)
    tail.style = parsed.style
    tail.lines.push(parsed.runs)
  }
  if (tail.lines.length > MAX_LINES * 1.2) {
    const drop = tail.lines.length - MAX_LINES
    tail.lines.splice(0, drop)
    tail.dropped += drop
    tail.earlier = true
  }
}

const css = (style: Style): CSSProperties | undefined => {
  if (!style.fg && !style.bg && !style.bold && !style.dim && !style.italic && !style.underline && !style.inverse) return undefined
  const [fg, bg] = style.inverse ? [style.bg ?? 'var(--superego-bg)', style.fg ?? 'var(--superego-text)'] : [style.fg, style.bg]
  return {
    color: fg, background: bg, fontWeight: style.bold ? 600 : undefined, opacity: style.dim ? 0.6 : undefined,
    fontStyle: style.italic ? 'italic' : undefined, textDecoration: style.underline ? 'underline' : undefined,
  }
}

const Line = memo(function Line({ runs }: { runs: Run[] }) {
  // A line of the runner's own (dim, `── … ──`): set apart, centred.
  const own = runs.length === 1 && runs[0]!.style.dim && /^── .* ──$/.test(runs[0]!.text)
  if (own) return <div className="processes-line processes-line--own">{runs[0]!.text}</div>
  return <div className="processes-line">{runs.length ? runs.map((run, i) => <span key={i} style={css(run.style)}>{run.text}</span>) : '\u200b'}</div>
})

function Output({ machine, p, control }: { machine: MachineEntry; p: ProcessInfo; control?: { current: OutputControl | undefined } }) {
  const mark = useValue<OutputMark>(machine, OUTPUT, { scope: p.id })
  const tail = useRef<Tail>(emptyTail())
  const [, redraw] = useState(0)
  const busy = useRef(false)
  const mounted = useRef(true)
  const latest = useRef(0)
  const [problem, setProblem] = useState<string>()
  latest.current = mark?.end ?? 0
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  // Pull what's new whenever the end moves (and once to begin with), one request at a time, until caught up.
  useEffect(() => {
    if (busy.current) return
    busy.current = true
    void (async () => {
      try {
        while (mounted.current) {
          const t = tail.current
          if (t.have !== undefined && latest.current < t.have) { tail.current = emptyTail(); continue }
          if (t.have !== undefined && latest.current <= t.have) break
          const since = t.have ?? 0
          const slice = await call<OutputSlice>(machine.id, READ, { id: p.id, since })
          if (!mounted.current) break
          if (t !== tail.current) continue
          if (slice.from > since) t.earlier = true
          append(t, slice.text)
          t.have = slice.end
          redraw((n) => n + 1)
          setProblem(undefined)
          if (slice.end >= latest.current) break
        }
      } catch (error) {
        console.error(`processes: reading ${p.id}: ${(error as Error).message}`)
        setProblem((error as Error).message)
      } finally {
        busy.current = false
      }
    })()
  }, [mark?.end, machine.id, p.id])

  // Follow the end, until scrolled up from it.
  const scroller = useRef<HTMLDivElement>(null)
  const [following, setFollowing] = useState(true)
  const onScroll = () => {
    const el = scroller.current
    if (el) setFollowing(el.scrollTop + el.clientHeight >= el.scrollHeight - 24)
  }
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && following) el.scrollTop = el.scrollHeight
  })
  const follow = () => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
    setFollowing(true)
  }
  // The pane's acts reach it (`follow`; a read's lines and following), as it is now.
  const followingNow = useRef(following)
  followingNow.current = following
  if (control) {
    control.current = {
      id: p.id, loaded: () => tail.current.have !== undefined, follow, following: () => followingNow.current, lines: () => tail.current.lines.length + (tail.current.pending ? 1 : 0),
      scroll: () => scroller.current?.scrollTop ?? 0,
      scrollTo: (top) => { const el = scroller.current; if (el) { el.scrollTop = top; onScroll() } },
    }
  }
  useEffect(() => () => { if (control?.current?.id === p.id) control.current = undefined }, [control, p.id])

  const t = tail.current
  const pending = t.pending ? parseLine(t.pending, t.style).runs : undefined
  const empty = !t.lines.length && !t.pending
  if (problem && empty) return <PaneMessage>Couldn’t read its output: {problem}</PaneMessage>
  if (empty) return <PaneMessage>{p.state === 'idle' ? 'Not started.' : t.have === undefined ? 'Loading…' : 'No output yet.'}</PaneMessage>
  return (
    <div className="processes-output-wrap">
      <div className="processes-output superego-selectable" ref={scroller} onScroll={onScroll}>
        {t.earlier && <div className="processes-line processes-line--own">Earlier output is in its log</div>}
        {t.lines.map((runs, i) => <Line key={t.dropped + i} runs={runs} />)}
        {pending && <Line runs={pending} />}
      </div>
      {!following && (
        <button type="button" className="processes-follow" onClick={follow}><ArrowDownIcon size={12} aria-hidden />Follow</button>
      )}
    </div>
  )
}

// ── A report in the transcript ───────────────────────────────────────────────────────────────────────────────────────

/**
 * A process's end, as it woke the thread: one quiet line (how it ended, a failure's last line) that opens to its last
 * lines, folded as a tool call's row is; Open shows it in the pane (a server's Restart is the notice's action).
 */
function Report({ machine, thread, entry }: EntryProps) {
  const act = useAct(machine)
  const data = entry.data as ReportData | undefined
  if (!data) return null
  const open = () => act('pane.open', { thread: thread.id, kind: PANE, params: { id: data.id } })
  const last = data.failed ? lastLine(data.tail) : undefined
  return (
    <div className={`processes-report${data.failed ? ' is-failed' : ''}`}>
      <details className="processes-report__fold">
        <summary className="processes-report__head">
          <CaretRightIcon className="processes-report__chevron" size={12} aria-hidden />
          <Mark p={{ state: data.failed ? 'failed' : 'exited', exitCode: data.failed ? 1 : 0 }} />
          <span className="processes-report__title">{data.title}</span>
          <span className="processes-report__how">
            {data.how}{data.whileAway ? ', while Superego was stopped' : ''}
            {last && <span className="processes-report__last"> · {last}</span>}
          </span>
        </summary>
        {data.tail ? <pre className="processes-report__tail superego-selectable">{data.tail}</pre> : <div className="processes-report__none">No output.</div>}
      </details>
      {/* Beside the line, not in it: a click on it opens the pane, not the fold. */}
      <button type="button" className="processes-report__open" onClick={open}>Open</button>
    </div>
  )
}
