// Lead's board: what needs the user first, each lane once, keyboard-driven.
//
// From the top:
// - The plan (board_plan): its title, where it stands, and a pill a wave, which filters to that wave (again: all).
// - Needs you: open decisions (board_ask), lanes' own questions (useThreadAsks), stalled lanes, failed lanes.
// - In flight: working lanes (the tool call each is in, after a badge for what it's at: Test, Push, Deploy…; a held
//   note), queued starts, planned lanes not started.
// - Ready to land: finished lanes not yet archived (what changed, merged or not, their answer in a line, Archive).
// - Done (folded while there's work on, open once everything is done): archived lanes' reports, until dismissed.
// - Answered (folded): answered and closed decisions, until dismissed.
//
// Keys: j/k/↑/↓ move, ⏎ open the lane beside (⌘⏎ in its place), 1–9 answer (z takes it back for 3s), r answer in words,
// n/N next/previous question, space fold a section or open a lane (held note, report, files), c drop a held note,
// s stop a lane, a archive it, x dismiss a report or answered decision, X clear the board, ? these keys.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  ArchiveIcon, ArrowElbowDownRightIcon, ChatTextIcon, ChatsIcon, DiffStat, defineUiExtension, factsOf, Glyph, has,
  IconButton, Markdown, PaneButton, PaneHeader, PaneMessage, PaneNote, TextField, ThreadRef, useDispatch,
  useMethod, useSelection, useThreadAsks, useThreads, useValue, XIcon,
  type Ask, type MachineEntry, type PaneProps, type ThreadInfo, type ToolRow,
} from 'superego/ui'
import type { Worktree, WorktreeChanges } from 'superego'
import {
  about, BOARD, describe, LANES, PANE, type Board, type Decision, type HeldNote, type Lane, type LaneActivity, type Option,
  type Report,
} from './shared.ts'
import { INTENT_LABEL, laneIntent, type LaneIntent, type ProcessLike } from './intent.ts'

/** How long a picked answer waits before it's sent, for `z` to take it back. */
const UNDO_MS = 3_000

const ago = (ms: number) => ms < 60_000 ? 'now' : ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h ${Math.floor((ms % 3_600_000) / 60_000)}m`
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const firstLine = (text: string) => text.split('\n').find((l) => l.trim())?.trim() ?? ''
const working = (t: ThreadInfo) => t.status.state === 'working' || t.status.state === 'blocked'
const settled = (t: ThreadInfo) => t.status.state === 'idle' || t.status.state === 'done' || t.status.state === 'error'

type SectionId = 'action' | 'flight' | 'ready' | 'landed' | 'answered'

/** One row the cursor stops at, in the order drawn. */
type Item =
  | { key: string; kind: 'section'; section: SectionId }
  | { key: string; kind: 'decision'; decision: Decision }
  | { key: string; kind: 'question'; child: ThreadInfo; ask: Ask }
  | { key: string; kind: 'stall' | 'failed'; child: ThreadInfo; report?: Report }
  | { key: string; kind: 'flight'; child: ThreadInfo }
  | { key: string; kind: 'ready'; child: ThreadInfo; report?: Report }
  | { key: string; kind: 'landed'; report: Report }
  | { key: string; kind: 'queued' | 'planned'; title: string; at?: number; wave?: string }

type Section = { id: SectionId; title: string; items: Item[]; collapsible: boolean; defaultFolded: boolean }

/** What a lane waits on the user for, in a line: its ask's own line, else its question's first line. */
const lineOf = (ask: Ask) => ask.line ?? (typeof ask.question === 'string' ? firstLine(ask.question) : 'Waiting for your answer')

/** An answer picked and waiting to be sent: what it answers, in what words, when it goes. */
type Pending = { key: string; text: string; option?: number; until: number; send(): Promise<unknown> }

/** What a lane waits on the user for (its oldest ask), lifted to the board: one of these per live lane. */
function Watch({ machine, child, onChange }: { machine: MachineEntry; child: string; onChange(child: string, ask: Ask | undefined): void }) {
  const [first] = useThreadAsks(machine.id, child)
  useEffect(() => { onChange(child, first) }, [child, first])
  useEffect(() => () => onChange(child, undefined), [child])
  return null
}

/** Numbered options; the one picked, marked while it waits to be sent. */
function Options({ options, picked, pick }: { options: readonly Option[]; picked?: number; pick(i: number): void }) {
  return (
    <div className="lead-board__options">
      {options.map((o, i) => (
        <button key={i} type="button" className={picked === i ? 'is-picked' : ''} onClick={(e) => { e.stopPropagation(); pick(i) }}>
          <kbd>{i + 1}</kbd><span className="lead-board__label">{o.label}</span>{o.description && <span className="lead-board__desc">{o.description}</span>}
        </button>
      ))}
    </div>
  )
}

/** The processes extension's live list of a thread's processes (and its folder's), scoped by the thread. */
const PROCESSES = 'processes.list'
type Process = ProcessLike & { by?: { thread?: string } }

/** What a lane is at, as a badge: Deploy, Push, Land, Test, Build, Install. */
const IntentBadge = ({ at, title }: { at: LaneIntent; title?: string }) => (
  <span className={`lead-board__intent lead-board__intent--${at.intent}`} title={title}>{INTENT_LABEL[at.intent]}</span>
)

/**
 * A lane's live line: a badge for what it's at, then the tool call it's in (else `otherwise`: its branch). What it's at
 * is its call's (worked out by the daemon from the call's whole command), else a task of its own still running, as
 * Processes lists them: live, so a long smoke run started as a process shows Test all along, and not a moment after.
 * `quiet`: drawn only for such a task (a lane that's done but for one).
 */
function Doing({ machine, lane, call, otherwise, prefix, className = '', quiet }: {
  machine: MachineEntry; lane: string; call?: LaneActivity; otherwise?: string; prefix?: string; className?: string; quiet?: boolean
}) {
  const processes = useValue<Process[]>(machine, PROCESSES, { scope: lane })
  const at = laneIntent(call?.intent, (processes ?? []).filter((p) => p.by?.thread === lane))
  const task = at?.process
  if (quiet && !task) return null
  const text = call ? describe(call) : task ? `${task.name ?? task.command} running` : otherwise
  if (!at && !text) return null
  return (
    <div className={`lead-board__doing ${className}`}>
      {at && <IntentBadge at={at} title={task ? `${task.name ? `${task.name}: ` : ''}${task.command}` : text} />}
      {text && <span className="lead-board__step" title={text}>{prefix}{text}</span>}
    </div>
  )
}

/** What a branch changed: +/−, and how many files. */
const Changed = ({ changes }: { changes: WorktreeChanges }) => {
  const count = changes.files.length + (changes.more ?? 0)
  return <span className="lead-board__stat" title={changes.files.map((f) => `${f.path} +${f.added} −${f.removed}`).join('\n')}><DiffStat added={changes.added} removed={changes.removed} /> · {count} {count === 1 ? 'file' : 'files'}</span>
}

const KEYS: [string, string][] = [
  ['j k ↓ ↑', 'Move'],
  ['⏎', 'Open the thread beside (⌘⏎ in its place)'],
  ['1–9', 'Answer the decision or question under the cursor'],
  ['z', 'Take back an answer before it’s sent'],
  ['r', 'Answer in words'],
  ['n N', 'Next and previous open question'],
  ['space', 'Fold a section, or inspect a lane (report, held note, files)'],
  ['c', 'Drop the held follow-up note on the selected lane'],
  ['s', 'Stop a working or stalled lane'],
  ['a', 'Archive a finished lane'],
  ['x', 'Dismiss an answered decision or a landed report'],
  ['X', 'Clear the board: settled reports, answered decisions, the plan'],
  ['? esc', 'These keys'],
]

function BoardPane({ machine, thread }: PaneProps) {
  const dispatch = useDispatch()
  const { select } = useSelection()
  const all = useThreads(machine.id)
  const mine = useValue<Board>(machine, BOARD, { scope: thread.id }) ?? undefined
  const children = useMemo(() => (all ?? []).filter((t) => t.parent === thread.id && !t.archived).sort((a, b) => a.createdAt - b.createdAt), [all, thread.id])
  const reports = mine?.reports ?? []
  const decisions = mine?.decisions ?? []
  const plan = mine?.plan
  const held = mine?.held ?? {}
  const activity = mine?.activity ?? {}
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 20_000); return () => clearInterval(t) }, [])
  const changed = [...children.map((c) => `${c.id}:${c.activeAt}:${c.status.state}`), ...reports.map((r) => `${r.id}:${r.at}`)].join(',')
  const { data } = useMethod<Lane[]>(machine.id, LANES, { id: thread.id },
    { enabled: machine.state === 'connected' && has(machine, 'ext:lead'), refresh: changed })
  const lanes = useMemo(() => Object.fromEntries((data ?? []).map((d) => [d.id, d])), [data])

  // What each lane waits on, as its Watch says.
  const [waits, setWaits] = useState<Record<string, Ask>>({})
  const onWait = useMemo(() => (child: string, ask: Ask | undefined) => setWaits((w) => {
    if (w[child] === ask) return w
    const next = { ...w }
    if (ask) next[child] = ask
    else delete next[child]
    return next
  }), [])

  const [waveFilter, setWaveFilter] = useState<number | null>(null)
  const [cursor, setCursor] = useState<string>()
  const [folded, setFolded] = useState<Record<string, boolean>>({})
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const [replying, setReplying] = useState<string>()
  const [failed, setFailed] = useState<Record<string, string>>({})
  const [help, setHelp] = useState(false)
  const [pending, setPending] = useState<Pending>()
  const [trouble, setTrouble] = useState<string>()
  const root = useRef<HTMLDivElement>(null)

  // Clear wave filter if the plan goes away or shrinks.
  useEffect(() => {
    if (waveFilter !== null && (!plan || waveFilter >= plan.waves.length)) setWaveFilter(null)
  }, [waveFilter, plan?.waves.length])

  // A picked answer goes when its moment is up, or at once if the board goes away first.
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  const flush = (p: Pending | undefined) => {
    if (!p) return
    pendingRef.current = undefined
    setPending((q) => q === p ? undefined : q)
    p.send().then(() => setFailed(({ [p.key]: _, ...rest }) => rest), (error: Error) => {
      console.error('lead: answering failed:', error)
      setFailed((f) => ({ ...f, [p.key]: error.message }))
    })
  }
  const [, tick] = useState(0)
  useEffect(() => {
    if (!pending) return
    const t = setInterval(() => { if (Date.now() >= pending.until) flush(pending); else tick((n) => n + 1) }, 200)
    return () => clearInterval(t)
  }, [pending])
  useEffect(() => () => flush(pendingRef.current), [])

  // ── Wave metadata & filtering ───────────────────────────────────────────────────────────────────────────────────────
  const reportOf = useMemo(() => new Map(reports.map((r) => [r.id, r])), [reports])
  const gone = useMemo(() => reports.filter((r) => !children.some((c) => c.id === r.id)), [reports, children])
  const queued = mine?.queued ?? []
  const queueKey = (q: Board['queued'][number]) => `queued:${q.id ?? q.title}`

  const waveMeta = useMemo(() => {
    if (!plan?.waves.length) return []
    return plan.waves.map((w, index) => {
      const ids = new Set(w.lanes)
      let active = 0
      let landedCount = 0
      for (const lane of w.lanes) {
        const c = children.find((x) => x.id === lane)
        if (c) {
          if (working(c)) active++
          else if (settled(c) && reportOf.get(c.id)?.outcome === 'done') landedCount++
        } else if (gone.some((r) => r.id === lane)) {
          landedCount++
        }
      }
      const done = w.lanes.length > 0 && landedCount === w.lanes.length
      return { index, title: w.title, lanes: w.lanes, ids, active, landedCount, done }
    })
  }, [plan, children, gone, reportOf])

  const activeWave = waveFilter !== null ? waveMeta[waveFilter] : undefined
  const inWave = (idOrTitle: string) => !activeWave || activeWave.ids.has(idOrTitle)
  const waveOfLane = (id: string) => waveMeta.find((w) => w.ids.has(id))

  // ── Build triage buckets (zero duplication: each child belongs to exactly one bucket) ──────────────────────────────
  const decisionItem = (decision: Decision): Item => ({ key: `decision:${decision.id}`, kind: 'decision', decision })

  const actionItems: Item[] = [
    ...decisions.filter((d) => !d.answer && (!activeWave || d.about.length === 0 || d.about.some((a) => inWave(a)))).map(decisionItem),
  ]
  const flightItems: Item[] = []
  const readyItems: Item[] = []

  for (const child of children) {
    if (!inWave(child.id)) continue
    const ask = waits[child.id]
    if (ask) {
      actionItems.push({ key: `question:${child.id}`, kind: 'question', child, ask })
    } else if (mine?.stalled[child.id]) {
      actionItems.push({ key: `stall:${child.id}`, kind: 'stall', child, report: reportOf.get(child.id) })
    } else if (child.status.state === 'error') {
      actionItems.push({ key: `failed:${child.id}`, kind: 'failed', child, report: reportOf.get(child.id) })
    } else if (working(child)) {
      flightItems.push({ key: `flight:${child.id}`, kind: 'flight', child })
    } else {
      readyItems.push({ key: `ready:${child.id}`, kind: 'ready', child, report: reportOf.get(child.id) })
    }
  }

  for (const q of queued) {
    if (activeWave && (!q.id || !activeWave.ids.has(q.id))) continue
    flightItems.push({ key: queueKey(q), kind: 'queued', title: q.title, at: q.at })
  }

  // Planned lanes not yet started or queued.
  if (plan?.waves.length) {
    const knownIds = new Set([...children.map((c) => c.id), ...gone.map((r) => r.id), ...queued.map((q) => q.id).filter(Boolean) as string[]])
    const wavesToShow = activeWave ? [activeWave] : waveMeta
    for (const w of wavesToShow) {
      for (const lane of w.lanes) {
        if (knownIds.has(lane)) continue
        flightItems.push({ key: `planned:${w.index}:${lane}`, kind: 'planned', title: lane, wave: `W${w.index + 1}` })
      }
    }
  }

  const landedItems: Item[] = gone
    .filter((r) => inWave(r.id))
    .map((report): Item => ({ key: `landed:${report.id}`, kind: 'landed', report }))

  const answeredItems: Item[] = decisions
    .filter((d) => Boolean(d.answer))
    .map(decisionItem)

  const hasActiveWork = actionItems.length > 0 || flightItems.length > 0 || readyItems.length > 0

  const sections: Section[] = [
    ...(actionItems.length ? [{ id: 'action' as const, title: 'Needs you', items: actionItems, collapsible: false, defaultFolded: false }] : []),
    ...(flightItems.length ? [{ id: 'flight' as const, title: 'In flight', items: flightItems, collapsible: false, defaultFolded: false }] : []),
    ...(readyItems.length ? [{ id: 'ready' as const, title: 'Ready to land', items: readyItems, collapsible: false, defaultFolded: false }] : []),
    ...(landedItems.length ? [{ id: 'landed' as const, title: 'Done', items: landedItems, collapsible: true, defaultFolded: hasActiveWork }] : []),
    ...(answeredItems.length ? [{ id: 'answered' as const, title: 'Answered', items: answeredItems, collapsible: true, defaultFolded: true }] : []),
  ]

  const isOpen = (s: Section) => !s.collapsible || !(folded[`section:${s.id}`] ?? s.defaultFolded)
  const items: Item[] = sections.flatMap((s) => [
    ...(s.collapsible ? [{ key: `section:${s.id}`, kind: 'section', section: s.id } as Item] : []),
    ...(isOpen(s) ? s.items : []),
  ])

  const at = items.find((i) => i.key === cursor) ?? items[0]
  useEffect(() => { if (cursor !== undefined && at && at.key !== cursor) setCursor(at.key) }, [cursor, at?.key])

  // Keep the cursor in view within the board.
  useEffect(() => {
    const box = root.current?.querySelector<HTMLElement>('.lead-board__body')
    const el = box?.querySelector<HTMLElement>(`[data-key="${CSS.escape(at?.key ?? '')}"]`)
    if (!box || !el) return
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
    if (top < box.scrollTop) box.scrollTop = top - 8
    else if (top + el.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + el.offsetHeight - box.clientHeight + 8
  }, [at?.key])

  // ── Doing things ────────────────────────────────────────────────────────────────────────────────────────────────────
  const on = { machine: machine.id }
  /** Run an action; one that fails says so at the top of the board. */
  const act = (id: string, params: Record<string, unknown>) => {
    dispatch(id, params, on).then(() => setTrouble(undefined), (error: Error) => {
      console.error(`lead: ${id} failed:`, error)
      setTrouble(error.message)
    })
  }
  const open = (id: string, beside = true) => beside
    ? act('pane.open', { thread: thread.id, kind: 'thread', params: { thread: id } })
    : select({ machine: machine.id, thread: id })

  const threadOf = (item: Item | undefined): string | undefined => {
    if (!item) return undefined
    if (item.kind === 'decision') {
      const aboutFirst = item.decision.about[0]
      return aboutFirst && (children.find((c) => c.id === aboutFirst || same(c.title, aboutFirst))?.id ?? reports.find((r) => r.id === aboutFirst || same(r.title, aboutFirst))?.id)
    }
    if ('child' in item) return item.child.id
    if (item.kind === 'landed') return item.report.id
    return undefined
  }

  const answer = (item: Item, text: string, option?: number) => {
    if (item.kind === 'decision') {
      if (item.decision.answer) return
      const send = () => dispatch('lead.decide', { id: thread.id, decision: item.decision.id, text }, on)
      if (pending && pending.key !== item.key) flush(pending)
      setPending({ key: item.key, text, option, until: Date.now() + UNDO_MS, send })
    } else if (item.kind === 'question') {
      const { child, ask } = item
      const send = async () => {
        await (option !== undefined && ask.pick ? ask.pick(option) : ask.reply.send(text))
        await dispatch('lead.relay', { id: thread.id, lane: child.id, question: lineOf(ask), text }, on)
      }
      if (pending && pending.key !== item.key) flush(pending)
      setPending({ key: item.key, text, option, until: Date.now() + UNDO_MS, send })
    }
    setCursor(item.key)
  }

  const optionsOf = (item: Item | undefined): readonly Option[] =>
    item?.kind === 'decision' && !item.decision.answer ? item.decision.options : item?.kind === 'question' ? item.ask.options ?? [] : []

  const dismiss = (item: Item | undefined) => {
    if (item?.kind === 'decision' && item.decision.answer) act('lead.dismiss', { id: thread.id, decision: item.decision.id })
    else if (item?.kind === 'landed') act('lead.dismiss', { id: thread.id, lane: item.report.id })
    else if (item?.kind === 'ready' && item.report) act('lead.dismiss', { id: thread.id, lane: item.child.id })
  }

  const dropNote = (childId: string) => {
    if (held[childId]) act('lead.dropNote', { id: thread.id, lane: childId })
  }

  const stopLane = (child: ThreadInfo) => {
    if (working(child)) act('thread.stop', { thread: child.id })
  }

  const clearable = Boolean(plan) || decisions.some((d) => d.answer) || reports.some((r) => !children.some((c) => c.id === r.id && working(c)))
  const clear = () => { if (clearable) act('lead.clear', { id: thread.id }) }

  const archive = (item: Item | undefined) => {
    if (item && 'child' in item && settled(item.child)) act('thread.archive', { thread: item.child.id })
  }

  const toggle = (item: Item | undefined) => {
    if (item?.kind === 'section') {
      const s = sections.find((x) => x.id === item.section)!
      setFolded((f) => ({ ...f, [item.key]: isOpen(s) }))
    } else if (item) {
      setOpened((o) => ({ ...o, [item.key]: !o[item.key] }))
    }
  }

  const asks = (item: Item) => (item.kind === 'decision' && !item.decision.answer) || item.kind === 'question'

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('input, textarea, [contenteditable]')) return
    const k = e.key
    if (k === 'Enter' && !e.altKey && !e.ctrlKey) {
      const id = threadOf(at)
      if (at?.kind === 'section') toggle(at)
      else if (id) open(id, !e.metaKey)
    } else if (e.metaKey || e.ctrlKey || e.altKey) return
    else if (help && (k === 'Escape' || k === '?')) setHelp(false)
    else if (k === 'j' || k === 'ArrowDown' || k === 'k' || k === 'ArrowUp') {
      const i = items.indexOf(at!)
      const next = items[Math.max(0, Math.min(items.length - 1, i + (k === 'j' || k === 'ArrowDown' ? 1 : -1)))]
      if (next) setCursor(next.key)
    } else if (/^[1-9]$/.test(k)) {
      const option = optionsOf(at)[Number(k) - 1]
      if (option && at) answer(at, option.label, Number(k) - 1)
    } else if (k === 'z') { if (pending) setPending(undefined) }
    else if (k === 'r') { if (at && asks(at)) setReplying(at.key) }
    else if (k === 'n' || k === 'N') {
      const asking = items.filter(asks)
      const i = items.indexOf(at!)
      const next = k === 'n' ? asking.find((o) => items.indexOf(o) > i) ?? asking[0] : asking.findLast((o) => items.indexOf(o) < i) ?? asking.at(-1)
      if (next) setCursor(next.key)
    } else if (k === ' ') toggle(at)
    else if (k === 'c') { if (at && 'child' in at) dropNote(at.child.id) }
    else if (k === 's') { if (at && 'child' in at) stopLane(at.child) }
    else if (k === 'X' || (k === 'x' && e.shiftKey)) clear()
    else if (k === 'x') dismiss(at)
    else if (k === 'a') archive(at)
    else if (k === '?') setHelp(true)
    else if (k === 'Escape') {
      if (waveFilter !== null) setWaveFilter(null)
      else root.current?.blur()
    } else return
    e.preventDefault()
  }

  // ── Drawing ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const ref = (aboutRef: string) => {
    const t = children.find((c) => c.id === aboutRef || same(c.title, aboutRef)) ?? reports.find((r) => r.id === aboutRef || same(r.title, aboutRef))
    return t ? <ThreadRef key={aboutRef} machine={machine.id} id={t.id} /> : <span key={aboutRef}>{aboutRef}</span>
  }
  const row = (item: Item, className: string, inner: ReactNode) => (
    <div key={item.key} data-key={item.key} className={`lead-board__item ${className}${item === at ? ' is-cursor' : ''}`} onClick={() => { setCursor(item.key); if (item.kind === 'section') toggle(item) }}>
      {inner}
    </div>
  )
  const reply = (item: Item) => replying === item.key && (
    <TextField
      autoFocus className="lead-board__reply" placeholder="Answer in words"
      onKeyDown={(e) => {
        const value = e.currentTarget.value.trim()
        if (e.key === 'Enter' && value) { answer(item, value); setReplying(undefined); root.current?.focus() }
        if (e.key === 'Escape') { setReplying(undefined); root.current?.focus() }
        e.stopPropagation()
      }}
    />
  )
  const sending = (item: Item) => {
    if (pending?.key === item.key) {
      return <div className="lead-board__sending">Sending “{pending.text}” in {Math.max(1, Math.ceil((pending.until - Date.now()) / 1000))}… <kbd>z</kbd> takes it back</div>
    }
    return failed[item.key] ? <div className="lead-board__failed superego-selectable">{failed[item.key]}</div> : null
  }

  const heldBadge = (childId: string, note: HeldNote | undefined) => note && (
    <span className="lead-board__held" title={note.text}>
      {note.count === 1 ? '1 note held' : `${note.count} notes held`}
      <button type="button" className="lead-board__inlinebtn" onClick={(e) => { e.stopPropagation(); dropNote(childId) }} title="Drop held note (c)">Drop</button>
    </span>
  )

  const inspectBlock = (itemKey: string, note: HeldNote | undefined, changes: WorktreeChanges | undefined) => opened[itemKey] && (note || changes?.files.length) && (
    <div className="lead-board__inspect superego-selectable">
      {note && (
        <div>
          <div className="lead-board__heldhead">{note.count === 1 ? 'Held note' : `${note.count} held notes`}, sent when the lane is free</div>
          <Markdown text={note.text} compact />
        </div>
      )}
      {changes?.files.length ? (
        <div className="lead-board__files">
          {changes.files.slice(0, 8).map((f) => (
            <div key={f.path} className="lead-board__file">
              <span>{f.path}</span>
              <DiffStat added={f.added} removed={f.removed} />
            </div>
          ))}
          {(changes.more ?? 0) + Math.max(0, changes.files.length - 8) > 0 && (
            <div className="lead-board__meta">+{(changes.more ?? 0) + Math.max(0, changes.files.length - 8)} more files</div>
          )}
        </div>
      ) : null}
    </div>
  )

  const said = (item: Item, report: Report) => report.answer && (
    <div className="lead-board__sub lead-board__said superego-selectable"><Markdown text={report.answer} compact {...(opened[item.key] ? {} : { lines: 1 })} /></div>
  )

  const renderItem = (item: Item): ReactNode => {
    if (item.kind === 'decision') {
      const { decision: d } = item
      if (d.answer) {
        return row(item, 'lead-board__ask is-answered', <>
          <div className="lead-board__line"><Glyph shape="landed" className="lead-board__answered" /><span className="lead-board__q">{d.question}</span>
            <IconButton label="Dismiss" onClick={(e) => { e.stopPropagation(); dismiss(item) }}><XIcon /></IconButton></div>
          <div className="lead-board__about">→ {d.answer.text}{d.answer.by === 'lead' ? ' (closed by the lead)' : ''} · {ago(now - d.answer.at)}</div>
        </>)
      }
      return row(item, 'lead-board__ask', <>
        <div className="lead-board__line"><Glyph shape="question" /><span className="lead-board__q">{d.question}</span></div>
        <div className="lead-board__about">{d.about.length ? <>the lead, about {d.about.map((a, i) => <span key={a}>{i ? ', ' : ''}{ref(a)}</span>)}</> : 'the lead'} · {ago(now - d.at)}</div>
        <Options options={d.options} picked={pending?.key === item.key ? pending.option : undefined} pick={(i) => answer(item, d.options[i]!.label, i)} />
        {sending(item)}{reply(item)}
      </>)
    }
    if (item.kind === 'question') {
      const { child, ask } = item
      const note = held[child.id]
      const options = ask.options ?? []
      return row(item, 'lead-board__ask', <>
        <div className="lead-board__line"><Glyph shape="question" /><span className="lead-board__q">{lineOf(ask)}</span>{heldBadge(child.id, note)}</div>
        <div className="lead-board__about"><ThreadRef machine={machine.id} id={child.id} glyph={false} /> asks · {ago(now - ask.at)}</div>
        {options.length > 0 && <Options options={options} picked={pending?.key === item.key ? pending.option : undefined} pick={(i) => answer(item, options[i]!.label, i)} />}
        {sending(item)}{reply(item)}
        {inspectBlock(item.key, note, mine?.changes[child.id])}
      </>)
    }
    if (item.kind === 'stall') {
      const { child } = item
      const stall = mine!.stalled[child.id]!
      const note = held[child.id]
      const changes = mine?.changes[child.id]
      return row(item, 'lead-board__ask', <>
        <div className="lead-board__line">
          <Glyph shape="stalled" />
          <span className="lead-board__q"><ThreadRef machine={machine.id} id={child.id} glyph={false} /> stalled {ago(now - stall.since)}</span>
          {heldBadge(child.id, note)}
          <button type="button" className="lead-board__inlinebtn" onClick={(e) => { e.stopPropagation(); stopLane(child) }} title="Stop lane (s)">Stop</button>
        </div>
        {stall.activity && <Doing machine={machine} lane={child.id} call={stall.activity} prefix="in " className="is-stalled" />}
        {inspectBlock(item.key, note, changes)}
      </>)
    }
    if (item.kind === 'failed') {
      const { child, report } = item
      return row(item, 'lead-board__ask', <>
        <div className="lead-board__line">
          <span className="lead-board__q"><ThreadRef machine={machine.id} id={child.id} /> failed</span>
          <span className="lead-board__ago">{ago(now - child.activeAt)}</span>
          <IconButton label="Archive" onClick={(e) => { e.stopPropagation(); archive(item) }}><ArchiveIcon /></IconButton>
        </div>
        {(child.status.msg || report?.answer) && <div className="lead-board__about">{firstLine(child.status.msg ?? report?.answer ?? '')}</div>}
      </>)
    }
    if (item.kind === 'flight') {
      const { child } = item
      const tree = factsOf<Worktree>(child, 'worktrees')
      const changes = mine?.changes[child.id]
      const call = activity[child.id]
      const note = held[child.id]
      const w = waveOfLane(child.id)
      return row(item, 'lead-board__lane', <>
        <div className="lead-board__line">
          <ThreadRef machine={machine.id} id={child.id} className="lead-board__title" />
          {w && !activeWave && <span className="lead-board__wavepill">W{w.index + 1}</span>}
          {heldBadge(child.id, note)}
          {changes?.files.length ? <Changed changes={changes} /> : null}
          <span className="lead-board__ago" title="Since its last step">{ago(now - child.activeAt)}</span>
        </div>
        <Doing machine={machine} lane={child.id} call={call} otherwise={tree?.branch} />
        {mine?.problems[child.id] && <div className="lead-board__failed superego-selectable">{mine.problems[child.id]}</div>}
        {inspectBlock(item.key, note, changes)}
      </>)
    }
    if (item.kind === 'ready') {
      const { child, report } = item
      const d = lanes[child.id]
      const changes = mine?.changes[child.id] ?? report?.changes
      const merged = d?.merged ?? report?.merged
      const w = waveOfLane(child.id)
      return row(item, 'lead-board__lane', <>
        <div className="lead-board__line">
          <ThreadRef machine={machine.id} id={child.id} className="lead-board__title" />
          {w && !activeWave && <span className="lead-board__wavepill">W{w.index + 1}</span>}
          {changes?.files.length ? <Changed changes={changes} /> : null}
          {merged !== null && merged !== undefined && <span className="lead-board__meta">{merged ? 'merged' : 'not merged'}</span>}
          <span className="lead-board__ago">{ago(now - child.activeAt)}</span>
          <IconButton label="Archive" onClick={(e) => { e.stopPropagation(); archive(item) }}><ArchiveIcon /></IconButton>
        </div>
        <Doing machine={machine} lane={child.id} quiet />
        {report ? said(item, report) : d?.answer ? <div className="lead-board__sub">{d.answer}</div> : null}
        {mine?.problems[child.id] && <div className="lead-board__failed superego-selectable">{mine.problems[child.id]}</div>}
        {inspectBlock(item.key, undefined, changes)}
      </>)
    }
    if (item.kind === 'landed') {
      const { report } = item
      const merged = lanes[report.id]?.merged ?? report.merged
      return row(item, 'lead-board__lane', <>
        <div className="lead-board__line">
          <ThreadRef machine={machine.id} id={report.id} className="lead-board__title">{report.title}</ThreadRef>
          {report.changes?.files.length ? <Changed changes={report.changes} /> : null}
          {merged !== null && merged !== undefined && <span className="lead-board__meta">{merged ? 'merged' : 'not merged'}</span>}
          <span className="lead-board__ago">{ago(now - report.at)}</span>
          <IconButton label="Dismiss" onClick={(e) => { e.stopPropagation(); dismiss(item) }}><XIcon /></IconButton>
        </div>
        {said(item, report)}
        {inspectBlock(item.key, undefined, report.changes)}
      </>)
    }
    if (item.kind === 'queued' || item.kind === 'planned') {
      return row(item, 'lead-board__lane is-quiet', <>
        <div className="lead-board__line">
          <Glyph shape={item.kind === 'queued' ? 'queued' : 'idle'} />
          <span className="lead-board__title">{item.title}</span>
          {item.wave && !activeWave && <span className="lead-board__wavepill">{item.wave}</span>}
          <span className="lead-board__meta">{item.kind}</span>
          {item.at && <span className="lead-board__ago">{ago(now - item.at)}</span>}
        </div>
      </>)
    }
    return null
  }

  const drawn = Boolean(items.length || plan)

  const runningCount = children.filter(working).length
  const needingCount = actionItems.length
  const watches = children.map((c) => <Watch key={c.id} machine={machine} child={c.id} onChange={onWait} />)
  if (!drawn) return <>{watches}<PaneMessage>No lanes yet.</PaneMessage></>

  return (
    <div className="lead-board" ref={root} tabIndex={0} data-focus onKeyDown={onKeyDown}>
      {watches}
      <PaneHeader>
        <PaneNote>{needingCount ? `${needingCount} need${needingCount === 1 ? 's' : ''} you · ` : ''}{runningCount} running{queued.length ? ` · ${queued.length} queued` : ''}</PaneNote>
        <PaneButton onClick={clear} disabled={!clearable} title="Settled reports, answered decisions and the plan (X)">Clear board</PaneButton>
      </PaneHeader>
      <div className="lead-board__body">
        {trouble && <div className="lead-board__failed superego-selectable">{trouble}</div>}
        {plan && (plan.title || plan.summary || waveMeta.length > 0) && (
          <div className="lead-board__plan">
            {plan.title && <div className="lead-board__programme">{plan.title}</div>}
            {plan.summary && <div className="lead-board__summary">{plan.summary}</div>}
            {waveMeta.length > 0 && (
              <div className="lead-board__waves">
                {waveMeta.map((w) => {
                  const selected = waveFilter === w.index
                  return (
                    <button
                      key={w.index}
                      type="button"
                      className={`lead-board__wavechip${selected ? ' is-selected' : ''}${w.done ? ' is-done' : ''}`}
                      onClick={() => setWaveFilter(selected ? null : w.index)}
                      title={selected ? 'Show all waves' : `Show only wave ${w.index + 1}`}
                    >
                      <Glyph shape={w.done ? 'landed' : w.active > 0 ? 'working' : 'idle'} />
                      <span>W{w.index + 1} · {w.title}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}
        {sections.map((s) => {
          const openSection = isOpen(s)
          const headerItem = s.collapsible ? items.find((i) => i.key === `section:${s.id}`) : undefined
          return (
            <section key={s.id} className={`lead-board__section lead-board__section--${s.id}`}>
              {s.collapsible && headerItem ? (
                row(headerItem, 'lead-board__sechead', <>
                  <span className={`lead-board__chev${openSection ? ' is-open' : ''}`}>▸</span>
                  <span className="lead-board__sectitle">{s.title}</span>
                  <span className="lead-board__meta">{s.items.length}</span>
                </>)
              ) : (
                <div className="lead-board__heading">
                  <span>{s.title}</span>
                  <span className="lead-board__meta">{s.items.length}</span>
                </div>
              )}
              {openSection && s.items.map(renderItem)}
            </section>
          )
        })}
      </div>
      {help && (
        <div className="lead-board__help" onClick={() => setHelp(false)}>
          <table><tbody>{KEYS.map(([keys, what]) => <tr key={keys}><td>{keys.split(' ').map((k) => <kbd key={k}>{k}</kbd>)}</td><td>{what}</td></tr>)}</tbody></table>
        </div>
      )}
    </div>
  )
}

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.pane(PANE, { title: 'Board', component: BoardPane, menu: true })

    const threadArg = (args: Record<string, unknown>) => typeof args.thread === 'string' ? args.thread : undefined
    const titleArg = (args: Record<string, unknown>) => typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined
    const refSubject = (call: Parameters<NonNullable<ToolRow['subject']>>[0]) => {
      const id = threadArg(call.call.arguments)
      return id ? <ThreadRef machine={call.machine.id} id={id} /> : undefined
    }

    superego.tool('lane_start', {
      icon: ArrowElbowDownRightIcon,
      verbs: ['Started lane', 'Starting lane', 'Start lane failed'],
      verb: (c) => c.result?.text.startsWith('Queued as ') ? 'Queued lane' : undefined,
      subject: (c) => titleArg(c.call.arguments) ?? 'lane',
      phrase: (n) => `started ${n} ${n === 1 ? 'lane' : 'lanes'}`,
      weight: 2,
    })
    superego.tool('lane_send', {
      icon: ChatTextIcon,
      verbs: ['Sent to lane', 'Sending to lane', 'Send to lane failed'],
      verb: (c) => /(Held your note|Added to the held note|Replaced the held note)/.test(c.result?.text ?? '') ? 'Held note for' : undefined,
      subject: refSubject,
      phrase: (n) => `messaged ${n} ${n === 1 ? 'lane' : 'lanes'}`,
      weight: 2,
    })
    superego.tool('lane_drop_note', {
      icon: XIcon,
      verbs: ['Dropped note for', 'Dropping note for', 'Drop note failed'],
      subject: refSubject,
      phrase: (n) => `dropped ${n} ${n === 1 ? 'note' : 'notes'}`,
    })
    superego.tool('lane_read', {
      icon: ChatsIcon,
      verbs: ['Read lane', 'Reading lane', 'Read lane failed'],
      subject: refSubject,
      phrase: (n) => `read ${n} ${n === 1 ? 'lane' : 'lanes'}`,
      weight: 1,
    })
    superego.tool('lane_list', {
      icon: ChatsIcon,
      verbs: ['Listed lanes', 'Listing lanes', 'List lanes failed'],
      subject: () => null,
      phrase: () => 'checked lanes',
      weight: 1,
    })
    superego.tool('lane_archive', {
      icon: ArchiveIcon,
      verbs: ['Archived lane', 'Archiving lane', 'Archive lane failed'],
      subject: refSubject,
      phrase: (n) => `archived ${n} ${n === 1 ? 'lane' : 'lanes'}`,
      weight: 1,
    })

    const css = `
      .lead-board { flex: 1; min-height: 0; display: flex; flex-direction: column; position: relative; outline: none; }
      .lead-board__body { flex: 1; min-height: 0; overflow: auto; padding: var(--superego-space-2) var(--superego-space-3) var(--superego-space-6); line-height: 1.45; }
      .lead-board kbd { font: var(--superego-text-sm) var(--superego-mono); min-width: 18px; height: 18px; display: inline-grid; place-items: center; padding: 0 4px; border-radius: 4px; background: var(--superego-code-chip); color: var(--superego-muted); }
      .lead-board__item { border-radius: var(--superego-radius); padding: 5px var(--superego-space-3); margin: 0 calc(-1 * var(--superego-space-3)); }
      .lead-board__item.is-cursor { background: var(--superego-hover); }
      .lead-board:focus-within .lead-board__item.is-cursor { background: var(--superego-selected); }
      .lead-board__line { display: flex; align-items: center; gap: 8px; min-height: 22px; min-width: 0; }
      .lead-board__title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .lead-board__meta, .lead-board__ago, .lead-board__stat { color: var(--superego-faint); font-size: var(--superego-text-sm); white-space: nowrap; font-variant-numeric: tabular-nums; }
      .lead-board__ago { min-width: 3em; text-align: right; }
      .lead-board__sub { margin-left: 22px; color: var(--superego-muted); font-size: var(--superego-text-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .lead-board__sub.is-stalled, .lead-board__about.is-stalled { color: var(--superego-status-blocked-text); }
      .lead-board__doing { margin-left: 22px; display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--superego-muted); font-size: var(--superego-text-sm); }
      .lead-board__doing.is-stalled .lead-board__step { color: var(--superego-status-blocked-text); }
      .lead-board__step { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      /* What a lane is at: Test, Build, Install and Land calm, Push and Deploy a little louder (Metro's chip: 11px, 17px high). */
      .lead-board__intent { --intent: var(--superego-muted); flex: none; font-size: 11px; line-height: 17px; padding: 0 6px; border-radius: 4px; white-space: nowrap;
        color: color-mix(in oklab, var(--intent) 85%, var(--superego-text)); background: color-mix(in oklab, var(--intent) 12%, transparent); }
      .lead-board__intent--test, .lead-board__intent--build, .lead-board__intent--install { background: var(--superego-code-chip); color: var(--superego-muted); }
      .lead-board__intent--land { --intent: var(--superego-status-success); }
      .lead-board__intent--push { --intent: var(--superego-link); font-weight: 600; }
      .lead-board__intent--deploy { --intent: light-dark(#7c3aed, #a78bfa); font-weight: 600; background: color-mix(in oklab, var(--intent) 16%, transparent); }
      .lead-board__said { white-space: normal; }
      .lead-board__said .md { line-height: 1.5; }
      .lead-board .superego-status.lead-board__answered { color: var(--superego-faint); }
      .lead-board__heading { display: flex; align-items: center; justify-content: space-between; padding: 5px 0; font-weight: 600; color: var(--superego-muted); }
      .lead-board__sechead { display: flex; align-items: center; gap: 8px; cursor: pointer; user-select: none; }
      .lead-board__sectitle { flex: 1; font-weight: 600; color: var(--superego-muted); }
      .lead-board__chev { width: 12px; color: var(--superego-faint); font-size: var(--superego-text-sm); transition: transform .15s ease; }
      .lead-board__chev.is-open { transform: rotate(90deg); }
      .lead-board__ask { padding-top: 7px; padding-bottom: 7px; }
      .lead-board__ask.is-answered { opacity: .6; }
      .lead-board__q { flex: 1; min-width: 0; }
      .lead-board__about { margin-left: 22px; color: var(--superego-muted); font-size: var(--superego-text-sm); }
      .lead-board__options { display: flex; flex-direction: column; gap: 1px; margin: 6px 0 0 14px; }
      .lead-board__options button { all: unset; display: flex; align-items: baseline; gap: 8px; padding: 3px 8px; border-radius: var(--superego-radius); cursor: default; }
      .lead-board__options button:hover { background: var(--superego-hover); }
      .lead-board__options button.is-picked { background: color-mix(in oklab, var(--superego-accent) 14%, transparent); }
      .lead-board__options button.is-picked kbd { background: var(--superego-accent); color: var(--superego-accent-text); }
      .lead-board__desc { color: var(--superego-muted); font-size: var(--superego-text-sm); }
      .lead-board__sending { margin: 6px 0 0 22px; font-size: var(--superego-text-sm); color: var(--superego-accent); display: flex; gap: 6px; align-items: center; }
      .lead-board__failed { margin: 6px 0 0 22px; font-size: var(--superego-text-sm); color: var(--superego-status-error-text); }
      .lead-board__reply { margin: 6px 0 0 22px; width: calc(100% - 22px); }
      .lead-board__plan { padding: var(--superego-space-2) 0; }
      .lead-board__programme { font-weight: 600; }
      .lead-board__summary { color: var(--superego-muted); margin-top: 2px; }
      .lead-board__waves { display: flex; flex-wrap: wrap; gap: 6px; margin-top: var(--superego-space-2); }
      .lead-board__wavechip { all: unset; display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 999px; font-size: var(--superego-text-sm); color: var(--superego-muted); background: var(--superego-hover); cursor: pointer; }
      .lead-board__wavechip:hover { color: var(--superego-text); }
      .lead-board__wavechip.is-selected { background: color-mix(in oklab, var(--superego-accent) 18%, transparent); color: var(--superego-accent); }
      .lead-board__wavechip.is-done { opacity: .75; }
      .lead-board__wavepill { font-size: var(--superego-text-sm); padding: 0 5px; border-radius: 4px; background: var(--superego-code-chip); color: var(--superego-faint); white-space: nowrap; }
      .lead-board__held { display: inline-flex; align-items: center; gap: 5px; font-size: var(--superego-text-sm); color: var(--superego-accent); white-space: nowrap; }
      .lead-board__inlinebtn { all: unset; font-size: var(--superego-text-sm); padding: 1px 6px; border-radius: 4px; background: var(--superego-code-chip); color: var(--superego-muted); cursor: pointer; white-space: nowrap; }
      .lead-board__inlinebtn:hover { background: var(--superego-hover); color: var(--superego-text); }
      .lead-board__inspect { margin: 6px 0 2px 22px; padding: 6px 8px; border-radius: var(--superego-radius); background: var(--superego-hover); font-size: var(--superego-text-sm); display: flex; flex-direction: column; gap: 6px; }
      .lead-board__heldhead { font-weight: 600; color: var(--superego-accent); margin-bottom: 2px; }
      .lead-board__files { display: flex; flex-direction: column; gap: 2px; }
      .lead-board__file { display: flex; justify-content: space-between; gap: 12px; color: var(--superego-muted); font-family: var(--superego-mono); font-size: var(--superego-text-sm); }
      .lead-board__section { margin-top: var(--superego-space-4); }
      .lead-board__body > :first-child { margin-top: 0; }
      .lead-board__lane.is-quiet .lead-board__title { color: var(--superego-muted); }
      .lead-board__help { position: absolute; inset: 0; z-index: 1; background: color-mix(in oklab, var(--superego-bg) 92%, transparent); backdrop-filter: blur(6px); padding: var(--superego-space-6); }
      .lead-board__help td { padding: 4px 18px 4px 0; vertical-align: top; }
      .lead-board__help td:first-child { white-space: nowrap; display: flex; gap: 4px; }
    `
    superego.style(css)
  },
})
