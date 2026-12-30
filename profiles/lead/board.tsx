// Lead's board, drawn as a git graph (Metro): one row per lane, keyboard-driven.
//
// From the top:
// - The plan (board_plan): its title and where it stands; then a line of what needs the user, each a jump to its row
//   (one folded past the last track opens them). The counts in the header are the graph's nodes', drawn or folded.
// - What the lead asks itself (its ask_user), then its board's questions on no lane of the plan (board_ask), as rows
//   with their options. A board question is one ask: drawn here and at the end of the lead's thread (`useLeadAsks`, beside the
//   conversation), answered in either; a lane's question (any extension's ask) answered here, the lane says so
//   ("Answered on the board"). What the lead flags about a lane (`useLaneFlags`: Proof: Land, Send back; Stalled: It's
//   fine; Failed) on its row, worked there.
// - The graph (graph.ts, its wires metro.ts): what landed on main (a wave all landed folds into one row: space opens
//   it), the Now line (what the lead itself is at: a check, a push), the lanes at work branching off it each on a track
//   of its own and merging back into what waits on them, then the plan below on main. A lane's question, a board question
//   about it or a gate's are drawn on its row with their options; an answered one under it. A lane's live line starts
//   with a badge for what it's at (Test, Push, Deploy…), then its tool call and any held note. A lane on another machine
//   is a row as any other, its machine's two letters in its colour after its title, its live line read there; one whose
//   machine can't be reached stays drawn, muted, saying since when; one done with work to land has Land (l).
// - Answered (folded): answered and closed questions of the board's, until dismissed.
// Empty (shared.ts's `isEmpty`, the daemon's rule too), it's the Now line alone, the last plan cleared off it a line
// under it, and the project's decisions, with the menu that clears them; the first lane of the next grows out of that line. A plan whose final wave landed shows whole while the
// window's in view, then folds to that line (its chevron opens it again). The lead closes the pane it opened once the
// board's empty again, and says so in its thread (`BoardReceipt`, with the board to open again).
//
// Keys: j/k/↑/↓ move, ⏎ open the lane beside, read-only (⌘⏎ go to it), 1–9 answer (z takes it back for 3s), r answer in words,
// o show the question in its thread (Show context: the lane asking, the lane a board question is about, else its ask in the
// lead's thread; selected in the window, scrolled there),
// n/N next/previous question, space fold a wave or the lanes past the last track, or open a lane (held note, report,
// files), c drop a held note, s stop a lane, a archive it, l land a lane on another machine, x dismiss a report or answered question, X clear the board
// (decisions folded away with it, not forgotten),
// ? these keys, esc back to the message box.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import {
  ArchiveIcon, ArrowElbowDownRightIcon, ChatTextIcon, ChatsIcon, defineUiExtension, GitMergeIcon, Glyph, has, keyLabel,
  call, DotsThreeIcon, IconButton, insertInComposer, addToComposer, Markdown, mentionRef, Menu, PaneAction, PaneHeader, PaneItem, PaneNote, TextField, ThreadRef, TreeStructureIcon, useDispatch,
  Lightbox, Question as AskedQuestion, useAllThreads, useMachines, useMethod, useSelection, useThreadAsks, useThreads, useValue, XIcon,
  type AnsweredFrom, type Ask, type Block, type Decision, type EntryProps, type ImageItem, type MachineEntry, type PaneProps, type SlotProps, type ThreadAsk, type ThreadInfo, type ToolCallProps, type ToolRow,
} from 'superego/ui'
import {
  about, BOARD, BOARD_ASK, boardAsk, failedFlag, finishedWords, isEmpty, isQueuedId, LANES, laneParams, LANE_ASK, PANE, proofFlag, QUESTIONS, RECEIPT, remoteKey, stalledFlag,
  type AskOption as Option, type DrawnAsk,
  type Board, type Finished, type HeldNote, type Lane, type Landed, type LeadPaused, type PushRule, type Question, type Receipt,
} from './shared.ts'
// The window's own: a board draws sections extensions give it (`board.section`), which the stable surface has no part for.
import { Slot } from 'superego/unstable'
import { shortOf } from './proof.ts'
import { pushWords, whereTo } from './review.ts'
import { finishedOf, graphOf, planDone, storedPlan, type LiveLane, type Mark, type Node, type Row } from './graph.ts'
import { layoutOf, wiresOf, type Placed } from './metro.ts'
import { LandOffer } from './landing.tsx'
import {
  ago, answeredWhere, Changed, Doing, firstLine, lineOf, listed, NodeMark,
  ProofGap, same, SendingStatus, settled, short, Shot, working,
  askIdOf, type Asking, type Child, type Item, type LaneFlag, type Pending, type Waiting,
  landable, liveState, nodeRows,
} from './board-nodes.tsx'

/** How long a picked answer waits before it's sent, for `z` to take it back. */
const UNDO_MS = 3_000
/** Runs `send` once `ms` are up, unless the function it answers is called first (the answer taken back, or sent sooner). */
export type Later = (send: () => void, ms: number) => () => void
const later: Later = (send, ms) => {
  const t = setTimeout(send, ms)
  return () => clearTimeout(t)
}
/** How long a finished plan shows whole, while the window's in view, before it folds to its line. */
const FOLD_MS = 6_000
/**
 * The board's own: when a picked answer goes (`later`: a test's, to say when its time is up), and when a finished plan
 * folds (`fold`).
 */
export type BoardOptions = { later?: Later; fold?: Later }

/** Format a verified vendor reset timestamp for display on the paused banner. */
function formatResetTime(resetsAt: number, now: number): string {
  const time = new Date(resetsAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const day = Math.abs(resetsAt - now) > 20 * 3600_000
    ? `${new Date(resetsAt).toLocaleDateString(undefined, { weekday: 'short' })} `
    : ''
  return resetsAt <= now ? `Reset time (${day}${time}) has passed.` : `Resets ${day}${time}.`
}

/** A lead's board as its machine publishes it; an older one's (`older`) has its questions under `decisions`, answered its way. */
type Shown = Board & { older?: true }
function useBoard(machine: MachineEntry, thread: ThreadInfo): Shown | undefined {
  const board = useValue<Board>(machine, BOARD, { scope: thread.id })
  return useMemo(() => board && !board.asks ? { ...board, asks: board.decisions ?? [], older: true } : board ?? undefined, [board])
}

/** The lead's own question answered on its board, as its thread says it ("Answered on the board: …"). */
const ONBOARD: AnsweredFrom = { where: 'on the board' }

/** An ask, as the board answers it. */
function waitingOf(ask: ThreadAsk): Waiting {
  const words = ask.face.flatMap((b) => b.type === 'markdown' ? [b.text] : []).join('\n\n')
  return {
    id: ask.key, at: ask.at, line: ask.title, question: words ? `${words}\n\n${ask.title}` : ask.title,
    ...(ask.options ? { options: ask.options } : {}), ...(ask.pick ? { pick: ask.pick } : {}),
    reply: ask.reply ?? { placeholder: 'Pick an answer', send: () => Promise.reject(new Error(`${ask.kind} takes no answer in words: pick one`)) },
  }
}

/** What a thread waits on the user for: its asks, oldest first (`not`: but those of that extension). */
function useWaiting(machine: string, thread: string, not?: string): readonly Waiting[] {
  const asks = useThreadAsks(machine, thread)
  return useMemo(() => asks.filter((a) => a.extension !== not).map(waitingOf), [asks, not])
}

/** What a lane waits on the user for (its oldest ask), on its machine, lifted to the board by its key: one of these per live lane. */
function Watch({ machine, child, lane, onChange }: { machine: MachineEntry; child: string; lane: string; onChange(lane: string, ask: Waiting | undefined): void }) {
  const [first] = useWaiting(machine.id, child)
  useEffect(() => { onChange(lane, first) }, [lane, first])
  useEffect(() => () => onChange(lane, undefined), [lane])
  return null
}

/** Numbered options; the one picked, marked while it waits to be sent. `inline`: in a line, where none says more. */
function Options({ options, picked, pick, other, look }: { options: readonly Option[]; picked?: number; pick(i: number): void; other(): void; look?(i: number): ReactNode }) {
  // Options with a look of their own: side by side, each its thumbnail over its button.
  const looks = Boolean(look) && options.some((o) => o.image)
  const inline = !looks && options.every((o) => !o.description)
  const button = (o: Option, i: number) => (
    <button key={i} type="button" className={picked === i ? 'is-picked' : ''} onClick={(e) => { e.stopPropagation(); pick(i) }}>
      <kbd>{i + 1}</kbd>
      <span className="lead-board__option">
        <span className="lead-board__label">{o.label}</span>
        {o.description && <span className="lead-board__desc">{o.description}</span>}
      </span>
    </button>
  )
  return (
    <div className={`lead-board__options${inline ? ' is-inline' : ''}${looks ? ' is-looks' : ''}`}>
      {options.map((o, i) => looks
        ? <div key={i} className="lead-board__look">{o.image ? look!(i) : <span className="lead-board__nolook" />}{button(o, i)}</div>
        : button(o, i))}
      {/* An answer in words, last: the next number key, while there is one. */}
      <button type="button" className="lead-board__other" onClick={(e) => { e.stopPropagation(); other() }}>
        {options.length < 9 ? <kbd>{options.length + 1}</kbd> : null}<span className="lead-board__option"><span className="lead-board__label">Other…</span></span>
      </button>
    </div>
  )
}

/** How many lines a question shows until "more" opens it. */
const QUESTION_LINES = 4

/**
 * A question in Markdown, clamped to `QUESTION_LINES`, then a line of what goes with it (`children`: what it goes after,
 * its buttons), led by "more" to read it whole (and "less" to fold it again): "more" only where the clamp cuts something
 * off, measured as the board's width changes.
 */
function Words({ text, open, toggle, children }: { text: string; open: boolean; toggle(): void; children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [cut, setCut] = useState(false)
  useLayoutEffect(() => {
    const md = box.current?.querySelector<HTMLElement>('.md')
    if (!md || open) { setCut(false); return }
    const measure = () => setCut(md.scrollHeight > md.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(md)
    return () => observer.disconnect()
  }, [text, open])
  return (
    <>
      <div ref={box} className="lead-board__words superego-selectable">
        <Markdown text={text} compact {...(open ? {} : { lines: QUESTION_LINES })} />
      </div>
      <div className="lead-board__qfoot">
        {(cut || open) && (
          <button type="button" className="lead-board__more" onClick={(e) => { e.stopPropagation(); toggle() }}>{open ? 'less' : 'more'}</button>
        )}
        {children}
      </div>
    </>
  )
}

/** What a question shows, as the lightbox goes through it: its screenshots, then each option's (captioned by it). */
export function askImages(d: Pick<DrawnAsk, 'images' | 'options'>): ImageItem[] {
  const named = (path: string, caption: string): ImageItem => ({ name: path, path, alt: path.split('/').at(-1) ?? path, caption })
  return [
    ...(d.images ?? []).map((path) => named(path, path)),
    ...d.options.flatMap((o, i) => o.image ? [named(o.image, `${i + 1}. ${o.label}`)] : []),
  ]
}

/** The boards in this window, each showing a lane's row when it's named elsewhere (`LaneLink`): by its lead and lane. */
const rowsAsked = new Set<(lead: string, lane: string) => void>()

/**
 * A lane named outside the board (a batch line's "Landed Docs"): a link that opens the lead's board at its row, opened
 * to its report. `lane`: its thread id here, or its title (a lane on another machine).
 */
export function LaneLink({ machine, lead, lane, children }: { machine: string; lead: string; lane: string; children: ReactNode }) {
  const dispatch = useDispatch()
  const [problem, setProblem] = useState<string>()
  const open = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dispatch('pane.open', { thread: lead, kind: PANE }, { machine }).then(() => {
      setProblem(undefined)
      // Once it's drawn: a board just opened hears it on its next frame.
      requestAnimationFrame(() => { for (const show of rowsAsked) show(lead, lane) })
    }, (error: Error) => {
      console.error("lead: opening the board at a lane's row failed:", error)
      setProblem(error.message)
    })
  }
  return <a href={`thread:${lane}`} className="lead-board__lanelink" title={problem ? `The board couldn't open: ${problem}` : 'Show it on the board'} onClick={open}>{children}</a>
}

const KEYS: [string, string][] = [
  ['j k ↓ ↑', 'Move'],
  [keyLabel('enter'), `Open the thread beside, read-only (${keyLabel('mod+enter')} go to it)`],
  ['1–9', 'Answer the question under the cursor'],
  ['z', 'Take back an answer before it’s sent'],
  ['r', 'Answer in words (as Other…, the number after the options)'],
  ['m', 'Mention the question in the message box, to talk it over in the thread'],
  ['o', 'Show the question in its thread: the lane asking, the lane a board question is about, else its ask in the project’s conversation'],
  ['n N', 'Next and previous open question'],
  ['space', 'Open a landed wave or the lanes folded past the last track; inspect a lane (report, held note, files)'],
  ['c', 'Drop the held follow-up note on the selected lane'],
  ['l', 'Land a lane on another machine that’s done: its branch onto main here'],
  ['s', 'Stop a working or stalled lane'],
  ['i', 'Ignore a lane’s stall, until it stalls again'],
  ['a', 'Archive a finished lane'],
  ['d', 'Dismiss an answered question or a landed report'],
  ['x', 'Clear landed: what landed, is done or was dropped, off the plan with its reports'],
  ['X', 'Clear board: the plan, reports, answered questions, and decisions from view'],
  ['?', 'These keys'],
  ['esc', 'Back to the message box'],
]

/**
 * Put every node on whole pixels and draw the wires between them (metro.ts) in `svg`, from the list's own rounded
 * origin: every coordinate an integer, every 2px rail crisp.
 */
function drawWires(list: HTMLElement, svg: SVGSVGElement, edges: Parameters<typeof wiresOf>[0]) {
  const dots = [...list.querySelectorAll<HTMLElement>('[data-node]')]
  for (const d of dots) d.style.translate = ''
  for (const d of dots) {
    const r = d.getBoundingClientRect()
    d.style.translate = `${Math.round(r.left) - r.left}px ${Math.round(r.top) - r.top}px`
  }
  const R = list.getBoundingClientRect()
  const ox = Math.round(R.left), oy = Math.round(R.top)
  svg.style.left = `${ox - R.left}px`
  svg.style.top = `${oy - R.top}px`
  svg.setAttribute('width', String(Math.ceil(R.width)))
  svg.setAttribute('height', String(Math.ceil(R.height)))
  const at = new Map<string, Placed>()
  for (const d of dots) {
    const r = d.getBoundingClientRect()
    at.set(d.dataset.node!, { x: Math.round(r.left + r.width / 2) - ox, y: Math.round(r.top + r.height / 2) - oy, r: Number(d.dataset.ring) })
  }
  const NS = 'http://www.w3.org/2000/svg'
  svg.replaceChildren(...wiresOf(edges, at).map((w) => {
    const p = document.createElementNS(NS, 'path')
    p.setAttribute('d', w.d)
    p.setAttribute('class', `lead-board__wire is-${w.kind}`)
    if (w.dash) p.style.strokeDasharray = w.dash
    if (w.offset !== undefined) p.style.strokeDashoffset = String(w.offset)
    return p
  }))
}

/** Live lane threads visible to this window. Only the full board also needs branch and proof reads. */
function useBoardThreads(machine: MachineEntry, thread: ThreadInfo) {
  const all = useThreads(machine.id)
  const everywhere = useAllThreads()
  const machines = useMachines()
  const local = useMemo(() => (all ?? []).filter((t) => t.parent === thread.id && !t.archived).sort((a, b) => a.createdAt - b.createdAt), [all, thread.id])
  // Its lanes on other machines, as this window sees them there: threads started for it (`parentAt`, by this machine's daemon id).
  const self = machine.machine?.id
  const seen = useMemo(() => machines.filter((m) => m.id !== machine.id && m.machine).flatMap((on) => (everywhere[on.id] ?? [])
    .filter((t) => self && t.parentAt?.machine === self && t.parentAt.thread === thread.id && !t.archived)
    .map((info) => ({ key: remoteKey(on.machine!.id, info.id), on, info }))), [machines, everywhere, self, machine.id, thread.id])
  return { local, seen, machines }
}

function PausedBanner({ paused, queuedCount, heldCount, now, hasSourceLane, onResume, onOpenLane }: {
  paused: LeadPaused; queuedCount: number; heldCount: number; now: number; hasSourceLane: boolean; onResume(): void; onOpenLane(): void
}) {
  const where = paused.source.role === 'lane' ? `Hit in ${paused.source.title}.` : 'Hit in this thread.'
  const waitingParts = [
    queuedCount ? `${queuedCount} queued` : '',
    heldCount ? `${heldCount} held` : '',
  ].filter(Boolean)
  const waitingText = waitingParts.length
    ? `${waitingParts.join(' and ')}, paused until you resume.`
    : 'New lane starts and held notes stay paused until you resume.'
  const showReset = paused.resetsAt !== undefined && (paused.resetsAt <= now || !/\bresets\b/i.test(paused.reason))
  return (
    <div className="lead-board__inspect lead-board__paused" role="status" aria-live="polite">
      <div className="lead-board__pausedhead">
        <strong>Paused · {paused.agentTitle} usage limit</strong>
      </div>
      <div className="lead-board__pausedreason superego-selectable">{paused.reason}</div>
      <div className="lead-board__pausedmeta superego-selectable">
        {showReset && <span>{formatResetTime(paused.resetsAt!, now)} </span>}
        <span>{where} {waitingText} Failed turns won't retry automatically.</span>
      </div>
      <div className="lead-board__pausedactions">
        <button type="button" className="lead-board__inlinebtn is-primary" onClick={onResume}>Resume</button>
        {hasSourceLane && <button type="button" className="lead-board__inlinebtn" onClick={onOpenLane}>Open lane</button>}
      </div>
    </div>
  )
}

function RecoveryNote({ lane, child, note, unconfirmed, hasNext, hasUnconfirmed, onOpenLane, onDrop }: {
  lane: string; child: Child | undefined; note: HeldNote; unconfirmed: boolean; hasNext: boolean; hasUnconfirmed: boolean; onOpenLane(): void; onDrop(): void
}) {
  const title = child ? `${child.title} (${child.id}${child.remote ? ` on ${child.remote.label}` : ''})` : lane
  const status = unconfirmed ? 'Delivery unconfirmed' : hasUnconfirmed ? 'Next note' : 'Lane unavailable'
  return (
    <div className="lead-board__inspect lead-board__recovery">
      <strong>{status} · {title}</strong>
      <div className="superego-selectable" style={{ whiteSpace: 'pre-wrap' }}>{note.text}</div>
      {unconfirmed && <div>Check the lane transcript. Clearing won't resend this note.{hasNext && ' The next note can then go.'}</div>}
      <div>
        {unconfirmed && child?.info && <button type="button" className="lead-board__inlinebtn" onClick={onOpenLane}>Open lane</button>}
        <button type="button" className="lead-board__inlinebtn" onClick={onDrop}>
          {unconfirmed ? 'Clear unconfirmed note' : 'Drop held note'}
        </button>
      </div>
    </div>
  )
}

type LightboxState = { images: ReturnType<typeof askImages>; start: number }

/**
 * What a question is about, to look at: its screenshots as thumbnails, each opening the lightbox among all its
 * images (its options' too), and a link to its pane (the mockup), opened beside the lead.
 */
function askLook(
  d: DrawnAsk,
  { machine, threadId, onOpenLightbox, onOpenPane }: {
    machine: MachineEntry; threadId: string
    onOpenLightbox(looking: LightboxState): void
    onOpenPane(opening: NonNullable<DrawnAsk['open']>): void
  },
) {
  const images = askImages(d)
  const shot = (path: string, className?: string) => {
    const i = images.findIndex((image) => image.path === path)
    return <Shot key={`${path}:${i}`} machine={machine} thread={threadId} image={images[i]!} open={() => onOpenLightbox({ images, start: i })} {...(className ? { className } : {})} />
  }
  const opening = d.open
  return {
    shots: (d.images?.length || opening) ? (
      <div className="lead-board__shots is-asked">
        {d.images?.map((path) => shot(path))}
        {opening && (
          <button type="button" className="lead-board__inlinebtn lead-board__open" title={`Open ${opening.kind === 'browser' ? 'the page' : 'it'} beside the lead`}
            onClick={(e) => { e.stopPropagation(); onOpenPane(opening) }}>
            {opening.label} ↗
          </button>
        )}
      </div>
    ) : null,
    option: (i: number) => d.options[i]?.image ? shot(d.options[i]!.image!, 'is-look') : null,
  }
}

const drafts = new Map<string, string>()

type QuestionBlockProps = {
  asking: Asking; aside?: ReactNode
  machine: MachineEntry; threadId: string
  expanded: boolean; replying: boolean; draft: string; onDraft(text: string): void; pending: Pending | undefined; failed: string | undefined
  onToggleExpand(): void; onFocusCursor(): void; onShowContext(): void; onMention(): void
  onAnswer(text: string, option?: number): void; onStartReply(): void; onCloseReply(): void
  onOpenLightbox(looking: LightboxState): void; onOpenPane(opening: NonNullable<DrawnAsk['open']>): void
}

/** The question an item asks, its options, and what's being sent. */
function QuestionBlock({
  asking, aside, machine, threadId, expanded, replying, draft, onDraft, pending, failed,
  onToggleExpand, onFocusCursor, onShowContext, onMention, onAnswer, onStartReply, onCloseReply,
  onOpenLightbox, onOpenPane,
}: QuestionBlockProps) {
  const options = asking.kind === 'board' ? asking.asked.options : asking.ask.options ?? []
  const words = asking.kind === 'board' ? asking.asked.question : asking.ask.question.trim() ? asking.ask.question : lineOf(asking.ask)
  const id = askIdOf(asking)
  const look = asking.kind === 'board' ? askLook(asking.asked, { machine, threadId, onOpenLightbox, onOpenPane }) : undefined
  return <>
    <div className="lead-board__q">
      <Words text={words} open={expanded} toggle={onToggleExpand}>
        {aside && <span className="lead-board__aside superego-selectable">{aside}</span>}
        <button type="button" className="lead-board__inlinebtn lead-board__context" title="Show it in its thread (o)"
          onClick={(e) => { e.stopPropagation(); onFocusCursor(); onShowContext() }}>Show context</button>
        {asking.kind !== 'own' && (
          <button type="button" className="lead-board__inlinebtn lead-board__mention" title="Talk it over in the thread: mention it in the message box (m)"
            onClick={(e) => { e.stopPropagation(); onFocusCursor(); onMention() }}>Mention</button>
        )}
      </Words>
    </div>
    {asking.kind === 'board' && asking.asked.replacing && <div className="lead-board__l2 superego-selectable">Your answer replaces {asking.asked.replacing.words}</div>}
    {look?.shots}
    <Options options={options} picked={pending?.key === id ? pending.option : undefined} pick={(i) => onAnswer(options[i]!.label, i)}
      other={onStartReply} {...(look ? { look: look.option } : {})} />
    <SendingStatus itemKey={id} pending={pending} failed={failed} />
    {replying && (
      <TextField
        autoFocus className="lead-board__reply" placeholder="Answer in words" value={draft} onChange={(e) => onDraft(e.target.value)}
        onKeyDown={(e) => {
          const value = e.currentTarget.value.trim()
          if (e.key === 'Enter' && value) { onAnswer(value); onCloseReply() }
          if (e.key === 'Escape') onCloseReply()
          e.stopPropagation()
        }}
      />
    )}
  </>
}

type BoardItemProps = {
  item: Item; isCursor: boolean; project: string; now: number
  answeredOpen: boolean; answeredCount: number; moreOpen: boolean; opened: boolean
  renderQuestion(item: Item, asking: Asking, aside?: ReactNode): ReactNode
  renderNode(item: Item, row: Extract<Row, { type: 'node' }>): ReactNode
  renderRef(aboutRef: string): ReactNode
  renderTitle(node: Node): ReactNode
  renderRow(item: Item, row: Row, className: string, inner: ReactNode, mark?: Mark | 'more'): ReactNode
  onSelect(): void; onToggle(): void; onDismissAnswered(id: string): void
}

function BoardItem({
  item, isCursor, project, now, answeredOpen, answeredCount, moreOpen, opened,
  renderQuestion, renderNode, renderRef, renderTitle, renderRow, onSelect, onToggle, onDismissAnswered,
}: BoardItemProps): ReactNode {
  if (item.kind === 'own') {
    return (
      <div key={item.key} data-key={item.key} className={`lead-board__row is-ask is-loose${isCursor ? ' is-cursor' : ''}`} onClick={onSelect}>
        <div className="lead-board__l1"><Glyph shape="question" /><span className="lead-board__about">{project} asks</span><span className="lead-board__chip is-ask">{ago(now - item.ask.at)}</span></div>
        {renderQuestion(item, { kind: 'own', ask: item.ask })}
      </div>
    )
  }
  if (item.kind === 'loose') {
    const d = item.asked
    return (
      <div key={item.key} data-key={item.key} className={`lead-board__row is-ask is-loose${isCursor ? ' is-cursor' : ''}`} onClick={onSelect}>
        <div className="lead-board__l1"><Glyph shape="question" /><span className="lead-board__about">{d.about.length ? <>{project}, about {d.about.map((a, i) => <span key={a}>{i ? ', ' : ''}{renderRef(a)}</span>)}</> : `${project} asks`}</span><span className="lead-board__chip is-ask">{ago(now - d.at)}</span></div>
        {renderQuestion(item, { kind: 'board', asked: d })}
      </div>
    )
  }
  if (item.kind === 'section') {
    return (
      <div key={item.key} data-key={item.key} className={`lead-board__row lead-board__sechead${isCursor ? ' is-cursor' : ''}`} onClick={onToggle}>
        <span className={`lead-board__chev${answeredOpen ? ' is-open' : ''}`}>▸</span>
        <span className="lead-board__sectitle">Answered</span>
        <span className="lead-board__meta">{answeredCount}</span>
      </div>
    )
  }
  if (item.kind === 'answered') {
    const d = item.asked
    return (
      <div key={item.key} data-key={item.key} className={`lead-board__row is-answered${isCursor ? ' is-cursor' : ''}`} onClick={onSelect}>
        <div className="lead-board__l1"><Glyph shape="landed" className="lead-board__answered" /><span className="lead-board__title">{d.question}</span>
          <IconButton label="Dismiss" onClick={(e) => { e.stopPropagation(); onDismissAnswered(d.id) }}><XIcon /></IconButton></div>
        <div className="lead-board__l2">→ {d.now ? <>Now {d.now.name && `${d.now.name}: `}{d.now.choice}</> : <>{d.answer!.text}{d.name && ` (${d.name})`}</>}{d.now ? '' : d.answer!.by !== 'user' ? ` (closed in ${project})` : answeredWhere(d)} · {ago(now - d.answer!.at)}</div>
      </div>
    )
  }
  const { row } = item
  if (row.type === 'node') return renderNode(item, row)
  if (row.type === 'wave') {
    const shas = row.nodes.map((n) => n.sha).filter((s): s is string => Boolean(s))
    return renderRow(item, row, 'is-past', <>
      <div className="lead-board__l1">
        <span className="lead-board__title">{row.title ?? `Wave ${row.wave + 1}`} · {listed((['landed', 'done'] as const).flatMap((state) => {
          const n = row.nodes.filter((node) => node.state === state).length
          return n ? [`${n} ${state}`] : []
        }))}</span>
        <ProofGap gaps={row.nodes.flatMap((n) => shortOf(n.report?.proof).map((gap) => `${n.title}: ${gap}`))} />
        {shas.length > 0 && <span className="lead-board__sha">{shas.map(short).join(' ')}</span>}
      </div>
      {opened && (
        <div className="lead-board__commits">
          {row.nodes.map((n) => (
            <div key={n.key}><Glyph shape="landed" className={`lead-board__mark--${n.state}`} />{renderTitle(n)}<ProofGap gaps={shortOf(n.report?.proof)} />{n.sha && <span className="lead-board__sha">{short(n.sha)}</span>}{n.report?.changes && <Changed changes={n.report.changes} />}</div>
          ))}
        </div>
      )}
    </>, 'landed')
  }
  if (row.type === 'more') {
    return renderRow(item, row, 'is-plan', <>
      <div className="lead-board__l1">
        <span className="lead-board__title">{moreOpen ? `${row.nodes.length} more` : `+${row.nodes.length} more`}{row.wave !== undefined ? ` in wave ${row.wave + 1}` : ''}</span>
        <span className="lead-board__meta">{moreOpen ? 'space folds them' : 'space shows them'}</span>
      </div>
    </>, 'more')
  }
  return null
}

/**
 * What needs the user, in words: the lead's own question or the board's on no lane, a lane (or a gate) asking, one
 * failed, else one stalled (running long, where one tool call ran all along).
 */
function needWords(node: Node | undefined, project: string, stall: Board['stalled'][string] | undefined) {
  if (!node) return `${project} asks`
  if (node.mark === 'asks') return `${node.title}${node.kind === 'gate' ? ': your OK' : ' asks'}`
  if (node.state === 'failed') return `${node.title} failed`
  return `${node.title} ${stall?.activity ? 'running long' : 'stalled'}`
}

function BoardPane({ machine, thread, later, fold }: PaneProps & { later: Later; fold: Later }) {
  const dispatch = useDispatch()
  const { select } = useSelection()
  const { local, seen, machines } = useBoardThreads(machine, thread)
  const labels = useMemo(() => machines.map((m) => m.label), [machines])
  const mine = useBoard(machine, thread) ?? undefined
  // Who asks and closes on the board: the project, by its name (the conversation is the project's).
  const project = thread.project.name
  const reports = mine?.reports ?? []
  const asked = mine?.asks ?? []
  // The plan read tolerantly, as the daemon reads it: one of a shape it doesn't know (an older daemon's) is none, said.
  const read = useMemo(() => storedPlan(mine?.plan), [mine?.plan])
  const plan = read.plan
  useEffect(() => { if (read.problem) console.warn(`lead: the board's plan can't be read (${read.problem}): showing none`) }, [read.problem])
  const held = mine?.held ?? {}
  const queued = mine?.queued ?? []
  // The project's decisions that stand, by Decisions' own records: its section draws them, the board's menu clears them.
  // None on a machine whose Decisions can't yet clear them (before 1.1).
  const clears = machine.state === 'connected' && has(machine, 'ext:decisions@^1.1')
  const { data: ofConversation } = useMethod<string>(machine.id, 'decisions.scope', { thread: thread.id }, { enabled: !thread.project.id && clears })
  const scope = thread.project.id ?? ofConversation
  const standing = (useValue<Decision[]>(clears && scope ? machine : undefined, 'decisions.records', { scope: scope ?? '' }) ?? []).filter((d) => d.state === 'decided')
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 20_000); return () => clearInterval(t) }, [])
  // Landed from the board (Land): its lane read again, its branch now merged.
  const [landedAt, setLandedAt] = useState(0)
  const unreachable = useMemo(() => mine?.unreachable ?? {}, [mine?.unreachable])
  const changed = [
    ...Object.keys(unreachable),
    ...local.map((c) => `${c.id}:${c.activeAt}:${c.status.state}`), ...seen.map(({ on, info }) => `${on.id}/${info.id}:${info.activeAt}:${info.status.state}`),
    ...machines.map((m) => `${m.id}:${m.state}`), ...reports.map((r) => `${r.id}:${r.at}`), landedAt,
    // The lead's own steps: its lane_land moves main past a lane that did nothing since (rebased, its branch said merged).
    thread.activeAt,
    // A lane there reported (its proof read as it was): `lead.lanes` has its proof from then.
    ...Object.entries(mine?.reported ?? {}).map(([key, at]) => `${key}:${at}`),
  ].join(',')
  const { data, error: unread } = useMethod<Lane[]>(machine.id, LANES, { id: thread.id },
    { enabled: machine.state === 'connected' && has(machine, 'ext:lead'), refresh: changed })
  useEffect(() => { if (unread) console.error("lead: reading the board's lanes failed:", unread) }, [unread])
  const lanes = useMemo(() => Object.fromEntries((data ?? []).map((d) => [d.id, d])), [data])
  /**
   * Every lane: here, then on other machines, each as this window sees it there, joined with what the lead's machine
   * reads of it (`lead.lanes`): a lane there the window doesn't see (its machine not reached from here) is drawn by
   * that. Away (muted, since when): its machine out of reach from here or from the lead's.
   */
  const children = useMemo((): Child[] => {
    const there = new Map<string, Child>()
    const asleep = (on: MachineEntry | undefined) => on?.state === 'asleep' || on?.state === 'waking'
    const at = (on: MachineEntry | undefined, daemon: string, label: string) => ({ daemon, label: on?.label ?? label, ...(on?.colour ? { colour: on.colour } : {}) })
    for (const { key, on, info } of [...seen].sort((a, b) => a.info.createdAt - b.info.createdAt)) {
      const daemon = on.machine!.id
      const since = unreachable[daemon]
      there.set(key, {
        key, id: info.id, title: info.title, on, info,
        remote: { ...at(on, daemon, on.label), away: on.state !== 'connected' || since !== undefined, ...(asleep(on) ? { asleep: true as const } : {}), ...(since !== undefined ? { since } : {}) },
      })
    }
    for (const lane of data ?? []) {
      const r = lane.remote
      if (!r) continue
      const before = there.get(lane.id)
      const on = before?.on ?? machines.find((m) => m.machine?.id === r.machine)
      const since = unreachable[r.machine]
      const away = since !== undefined || Boolean(r.unread) || on?.state !== 'connected'
      there.set(lane.id, {
        key: lane.id, id: r.thread, title: before?.title ?? r.title, ...(on ? { on } : {}), ...(before?.info ? { info: before.info } : {}),
        remote: { ...at(on, r.machine, r.label), away, ...(r.asleep || asleep(on) ? { asleep: true as const } : {}), ...(since !== undefined ? { since } : {}), ...(r.archived ? { archived: true } : {}) },
      })
    }
    return [...local.map((t): Child => ({ key: t.id, id: t.id, title: t.title, on: machine, info: t })), ...there.values()]
  }, [local, seen, data, machines, machine, unreachable])

  // What the lead's own thread waits on the user for besides the board's questions (their asks are those drawn here).
  const own = useWaiting(machine.id, thread.id, about.name)
  // What it flags about each lane (Proof, Stalled, Failed), by the lane's key: drawn on its row, worked there.
  const flagsByLane = useLaneFlags(machine, thread, mine)

  // What each lane waits on, as its Watch says.
  const [waits, setWaits] = useState<Record<string, Waiting>>({})
  const onWait = useMemo(() => (lane: string, ask: Waiting | undefined) => setWaits((w) => {
    if (w[lane] === ask) return w
    const next = { ...w }
    if (ask) next[lane] = ask
    else delete next[lane]
    return next
  }), [])

  const body = useRef<HTMLDivElement>(null)
  const [following, follow] = useState(true)
  const [cursor, setSelection] = useState<{ key: string }>()
  const setCursor = (key: string) => setSelection({ key })
  const [pastFirst, setPastFirst] = useState(false)
  const [folded, setFolded] = useState<Record<string, boolean>>({})
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  // Questions read whole ("more"), by item.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [replying, setReplying] = useState<string>()
  const [failed, setFailed] = useState<Record<string, string>>({})
  const [help, setHelp] = useState(false)
  const [pending, setPending] = useState<Pending>()
  const [trouble, setTrouble] = useState<string>()
  /** A question's screenshots open in the lightbox: all of them, at the one clicked. */
  const [looking, setLooking] = useState<{ images: ImageItem[]; start: number }>()
  const root = useRef<HTMLDivElement>(null)
  const [list, setList] = useState<HTMLDivElement | null>(null)
  const svg = useRef<SVGSVGElement>(null)

  // A picked answer goes when its moment is up, or at once if the board goes away first.
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  /** What's written in answer to each question, until it's kept: a board closed and opened again has it. */
  const [, wrote] = useState(0)
  const draftOf = (key: string) => drafts.get(`${machine.id}/${thread.id}/${key}`) ?? ''
  const write = (key: string, text: string) => { if (text) drafts.set(`${machine.id}/${thread.id}/${key}`, text); else drafts.delete(`${machine.id}/${thread.id}/${key}`); wrote((n) => n + 1) }
  /** The questions on the board, as it was last drawn. */
  const askedNow = useRef(new Set<string>())
  const flush = (p: Pending | undefined) => {
    if (!p) return
    pendingRef.current = undefined
    setPending((q) => q === p ? undefined : q)
    p.send().then(() => { write(p.key, ''); setFailed(({ [p.key]: _, ...rest }) => rest) }, (error: Error) => {
      console.error('lead: answering failed:', error)
      // Its question gone from the board meanwhile: said for the whole of it.
      if (askedNow.current.has(p.key)) setFailed((f) => ({ ...f, [p.key]: error.message }))
      else setTrouble(error.message)
    })
  }
  const [, tick] = useState(0)
  useEffect(() => {
    if (!pending) return
    const cancel = later(() => flush(pending), pending.until - Date.now())
    // Its countdown, kept current.
    const t = setInterval(() => tick((n) => n + 1), 200)
    return () => { cancel(); clearInterval(t) }
  }, [pending])
  useEffect(() => () => flush(pendingRef.current), [])

  // ── The graph ───────────────────────────────────────────────────────────────────────────────────────────────────────
  const childOf = useMemo(() => new Map(children.map((c) => [c.key, c])), [children])
  // A report as it was when the lane reported, its branch as it is now (`lead.lanes`): landed since by the lead, merged.
  const reportsNow = useMemo(() => reports.map((r) => lanes[r.id]?.merged == null ? r : { ...r, merged: lanes[r.id]!.merged!, ...(lanes[r.id]!.work == null ? {} : { work: lanes[r.id]!.work! }) }), [reports, lanes])
  const reportOf = useMemo(() => new Map(reportsNow.map((r) => [r.id, r])), [reportsNow])
  // A lane archived there with its work not landed is drawn by its kept report, not as a lane at work.
  const live: LiveLane[] = children.filter((c) => !c.remote?.archived).map((c) => ({
    id: c.key, title: c.title,
    state: liveState(c, Boolean(waits[c.key]), Boolean(mine?.stalled[c.key])),
    work: lanes[c.key]?.work ?? reportOf.get(c.key)?.work ?? null,
    merged: lanes[c.key]?.merged ?? reportOf.get(c.key)?.merged ?? null,
    ...(mine?.taken?.includes(c.key) ? { taken: true } : {}),
  }))
  const moreOpen = folded['more'] === false
  const [hidePast, setHidePast] = useState(false)
  const input = { plan, known: mine?.known ?? {}, live, reports: reportsNow, queued, asks: asked, ...(mine?.reviews ? { reviews: mine.reviews } : {}) }
  const whole = graphOf(input, { more: moreOpen, hidePast })

  // The plan's final wave landed: shown whole while the window's in view, then folded to its line under Now (its
  // chevron opens it again). Each plan folds once.
  const done = planDone(plan, [...whole.nodes.values()]) && !own.length
  const [foldedPlan, setFoldedPlan] = useState<number>()
  const [openedPlan, setOpenedPlan] = useState<number>()
  useEffect(() => {
    if (!done || !plan || foldedPlan === plan.at) return
    let cancel: (() => void) | undefined
    const wait = () => {
      cancel?.()
      cancel = document.visibilityState === 'visible' ? fold(() => setFoldedPlan(plan.at), FOLD_MS) : undefined
    }
    wait()
    document.addEventListener('visibilitychange', wait)
    return () => { cancel?.(); document.removeEventListener('visibilitychange', wait) }
  }, [done, plan?.at, foldedPlan])
  const planFolded = Boolean(done && plan && foldedPlan === plan.at && openedPlan !== plan.at)
  // Empty (shared.ts's `isEmpty`, as the daemon says it): only Now, and the last plan's line under it.
  const empty = isEmpty({
    plan: Boolean(plan), asks: asked.length, reports: reports.length, queued: queued.length, lanes: children.length,
    held: Object.keys(held).length + Object.keys(mine?.unconfirmed ?? {}).length, paused: Boolean(mine?.paused ?? mine?.asleep), asking: own.length > 0,
  })
  const compact = empty || planFolded
  const strip: Finished | undefined = planFolded && plan ? finishedOf(plan, [...whole.nodes.values()], plan.at) : empty ? mine?.last : undefined
  const graph = planFolded ? graphOf({ known: {}, live: [], reports: [], queued: [], asks: [] }) : whole
  const answered = compact ? [] : asked.filter((d) => d.answer)
  const answeredOpen = folded['section:answered'] === false

  const items: Item[] = [
    ...own.map((ask): Item => ({ key: `own:${ask.id}`, kind: 'own', ask })),
    ...graph.loose.map((d): Item => ({ key: `ask:${d.id}`, kind: 'loose', asked: d })),
    ...graph.rows.filter((r) => r.type !== 'now').map((row): Item => ({ key: row.key, kind: 'row', row })),
    ...(answered.length ? [{ key: 'section:answered', kind: 'section' } as const] : []),
    ...(answeredOpen ? answered.map((d): Item => ({ key: `answered:${d.id}`, kind: 'answered', asked: d })) : []),
  ]
  const nodeOf = (item: Item | undefined) => item?.kind === 'row' && item.row.type === 'node' ? item.row.node : undefined
  const childFor = (node: Node | undefined) => node?.thread ? childOf.get(node.thread) : undefined
  /** What the item asks the user, if anything: its lane's own question first, else the board's drawn on it. */
  const askingOf = (item: Item | undefined): Asking | undefined => {
    if (item?.kind === 'loose') return { kind: 'board', asked: item.asked }
    if (item?.kind === 'own') return { kind: 'own', ask: item.ask }
    const node = nodeOf(item)
    const child = childFor(node)
    if (child && waits[child.key]) return { kind: 'question', child, ask: waits[child.key]! }
    return node?.question ? { kind: 'board', asked: node.question } : undefined
  }

  askedNow.current = new Set(items.flatMap((item) => { const asking = askingOf(item); return asking ? [askIdOf(asking)] : [] }))
  const active = graph.rows.filter((r) => r.track > 0 && r.type === 'node' && r.node.state !== 'scheduled' && r.node.state !== 'queued')
  // Preserve the first question's shortcuts unless following Now took it out of view.
  const initial = pastFirst ? items.find((i) => i.key === active[0]?.key) : undefined
  const at = items.find((i) => i.key === cursor?.key) ?? initial ?? items[0]
  useEffect(() => { if (cursor && cursor.key !== at?.key) setSelection(undefined) }, [cursor, at?.key])

  // A lane named elsewhere in the window (a batch line's): its row, opened to its report, else the landed wave it's in.
  const shown = useRef(input)
  shown.current = input
  useEffect(() => {
    const show = (lead: string, lane: string) => {
      if (lead !== thread.id) return
      const its = (n: Node | undefined) => Boolean(n && (n.thread === lane || same(n.title, lane)))
      const item = graphOf(shown.current).rows.find((r) => r.type === 'node' ? its(r.node) : r.type === 'wave' && r.nodes.some(its))
      if (!item) return
      setHidePast(false)
      setCursor(item.key)
      setOpened((o) => ({ ...o, [item.key]: true }))
    }
    rowsAsked.add(show)
    return () => { rowsAsked.delete(show) }
  }, [thread.id])

  // Only an explicit selection moves the viewport. The default cursor can change as lanes arrive.
  useLayoutEffect(() => {
    const box = body.current
    if (!box || !cursor) return
    const el = box.querySelector<HTMLElement>(`[data-key="${CSS.escape(cursor.key)}"]`)
    if (!el) return
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top
    if (box.scrollHeight > box.clientHeight) follow(false)
    if (top < 0 || el.offsetHeight > box.clientHeight) box.scrollTop += top - 8
    else if (top + el.offsetHeight > box.clientHeight) box.scrollTop += top + el.offsetHeight - box.clientHeight + 8
  }, [cursor])

  // The wires: drawn as the graph changes (its edges, its rows), and as the pane or the list changes size.
  const edges = useRef(graph.edges)
  edges.current = graph.edges
  const shape = JSON.stringify([graph.edges, graph.rows.map((r) => r.key)])
  useLayoutEffect(() => { if (list && svg.current) drawWires(list, svg.current, edges.current) }, [list, shape])
  const lastActive = active.at(-1)?.key
  useLayoutEffect(() => {
    const box = body.current
    const now = list?.querySelector<HTMLElement>('.lead-board__now')
    if (!box || !list || !now) return
    const end = lastActive ? list.querySelector<HTMLElement>(`[data-key="${CSS.escape(lastActive)}"]`)! : now
    // Leave some upcoming work in view, but never scroll past Now even if the live lanes alone fill the pane.
    const target = () => {
      const origin = box.getBoundingClientRect().top - box.scrollTop
      const start = now.getBoundingClientRect().top - origin
      const bottom = end.getBoundingClientRect().bottom - origin
      return Math.max(0, Math.min(box.scrollHeight - box.clientHeight, start - 8,
        Math.max(start - box.clientHeight * .45, bottom + 22 - box.clientHeight)))
    }
    let pinned = box.scrollTop
    const keep = () => {
      if (!following) return
      box.scrollTop = target()
      pinned = box.scrollTop
      const first = box.querySelector('.lead-board__row')
      setPastFirst(Boolean(box.scrollTop > 0 && first && first.getBoundingClientRect().bottom <= box.getBoundingClientRect().top))
    }
    // Our scroll event may arrive after a question or another row resized. Compare against
    // the position we wrote (clamped if content shrank), not the next layout's target.
    const stillPinned = () => Math.abs(box.scrollTop - Math.min(pinned, box.scrollHeight - box.clientHeight)) < 32
    const scroll = () => follow(following ? stillPinned() : Math.abs(box.scrollTop - target()) < 32)
    keep()
    box.addEventListener('scroll', scroll)
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (svg.current) drawWires(list, svg.current, edges.current)
        // A manual scroll can precede its scroll event (notably just after Back to Now).
        // Don't overwrite it with a queued resize. Shrinking content can also clamp scrollTop.
        if (stillPinned()) keep()
      })
    })
    observer.observe(box)
    for (const child of box.children) observer.observe(child)
    for (const row of list.children) if (row !== svg.current) observer.observe(row)
    return () => { cancelAnimationFrame(frame); observer.disconnect(); box.removeEventListener('scroll', scroll) }
  }, [list, shape, lastActive, following])

  // ── Doing things ────────────────────────────────────────────────────────────────────────────────────────────────────
  const on = { machine: machine.id }
  /** Run an action (on the lead's machine, unless `where`); one that fails says so at the top of the board. */
  const act = (id: string, params: Record<string, unknown>, where = on) => {
    dispatch(id, params, where).then(() => setTrouble(undefined), (error: Error) => {
      console.error(`lead: ${id} failed:`, error)
      setTrouble(error.message)
    })
  }
  /**
   * Open a lane's thread (by its key) in full, on its machine, as a thread link does; `beside`: read-only in a pane, as
   * a ⌘-click on one does. A lane on a machine this window doesn't reach can't be: said.
   */
  const open = (key: string, beside = false) => {
    const c = childOf.get(key)
    const id = c?.id ?? key
    if (c?.remote && !c.on) {
      setTrouble(`${c.title} runs on ${c.remote.label}, which this window doesn't reach`)
      return
    }
    if (beside) act('pane.open', { thread: thread.id, kind: 'thread', params: c?.remote ? { thread: id, machine: c.remote.daemon } : { thread: id } })
    else select({ machine: c?.on?.id ?? machine.id, thread: id })
  }
  /** A lane named in a question: by its key, its id (one here), or its title. */
  const named = (name: string) => children.find((c) => c.key === name || same(c.title, name))
  const threadOf = (item: Item | undefined): string | undefined => {
    if (!item) return undefined
    if (item.kind === 'own') return thread.id
    if (item.kind === 'loose' || item.kind === 'answered') {
      const first = item.asked.about[0]
      return first && (named(first)?.key ?? reports.find((r) => r.id === first || same(r.title, first))?.id)
    }
    return nodeOf(item)?.thread
  }

  /** Answer it in words: a field for this question, gone as another takes its place. */
  const reply = (item: Item | undefined) => { const asking = askingOf(item); if (asking) setReplying(askIdOf(asking)) }

  const answer = (item: Item, text: string, option?: number) => {
    const asking = askingOf(item)
    if (!asking) return
    let send: () => Promise<unknown>
    if (asking.kind === 'board') {
      send = () => answerAsked(dispatch, machine, thread, mine?.older, asking.asked.id, text, 'board')
    } else if (asking.kind === 'own') {
      // The lead's own question: answered here, as in its thread, its thread saying so.
      const { ask } = asking
      send = () => option !== undefined && ask.pick ? ask.pick(option, ONBOARD) : ask.reply.send(text, ONBOARD)
    } else {
      // The lane's own ask, answered here: the lane says where (its link back to this board's thread), and the lead's told.
      const { child, ask } = asking
      const from = { where: `on [the board](thread:${child.remote ? `${machine.machine?.hostname ?? machine.label}/${thread.id}` : thread.id})` }
      send = async () => {
        await (option !== undefined && ask.pick ? ask.pick(option, from) : ask.reply.send(text, from))
        await dispatch('lead.relay', { id: thread.id, lane: child.id, question: lineOf(ask), text, ...(child.remote ? { there: child.remote.daemon } : {}) }, on)
      }
    }
    const id = askIdOf(asking)
    if (pending && pending.key !== id) flush(pending)
    setPending({ key: id, text, option, until: Date.now() + UNDO_MS, send })
    setCursor(item.key)
  }

  /**
   * Where a question on the board was asked, to show it in context: a lane's own question in that lane; the board's
   * about a lane that has a thread in that lane; else (a gate, a lane not started, nothing) in the lead's thread, at
   * its ask (the lead's own question, an open one of the board's), or where the lead asked it.
   */
  const contextOf = (item: Item | undefined): { machine: string; thread: string; call?: string; ask?: string } | undefined => {
    const asking = askingOf(item)
    if (!asking) return undefined
    if (asking.kind === 'question') return { machine: asking.child.on?.id ?? machine.id, thread: asking.child.id, ask: asking.ask.id }
    if (asking.kind === 'own') return { machine: machine.id, thread: thread.id, ask: asking.ask.id }
    const node = nodeOf(item)
    const lane = node ? (node.kind === 'gate' ? undefined : node.thread) : threadOf(item)
    const c = lane ? childOf.get(lane) : undefined
    if (c?.on) return { machine: c.on.id, thread: c.id }
    if (lane && !c) return { machine: machine.id, thread: lane }
    if (!asking.asked.answer) return { machine: machine.id, thread: thread.id, ask: boardAsk(asking.asked.id) }
    return { machine: machine.id, thread: thread.id, ...(asking.asked.call ? { call: asking.asked.call } : {}) }
  }
  /**
   * Mention a question in the lead's message box (`@board-ask:<id>`, `@lane-ask:<lane>`), given the keyboard: for the
   * user to talk it over in their own words; the lead reads what it asks, and closes it once settled.
   */
  const mention = (item: Item | undefined) => {
    const asking = askingOf(item)
    // The lead's own question is its to hear answered: answer it.
    if (!asking || asking.kind === 'own') return
    // A lane there's by its key (its machine's daemon id and its id): a name may have a slash in it, or be another's too.
    insertInComposer({ machine: machine.id, thread: thread.id }, asking.kind === 'question'
      ? mentionRef(LANE_ASK, asking.child.key)
      : mentionRef(BOARD_ASK, asking.asked.id))
  }
  /** Show a question in its thread (on its machine), selected in the window, scrolled to it. */
  const showContext = (item: Item | undefined) => {
    const at = contextOf(item)
    if (at) act('thread.select', at)
  }

  const optionsOf = (item: Item | undefined): readonly Option[] => {
    const asking = askingOf(item)
    return asking?.kind === 'board' ? asking.asked.options : asking?.ask.options ?? []
  }

  const dismiss = (item: Item | undefined) => {
    const node = nodeOf(item)
    if (item?.kind === 'answered') act('lead.dismiss', dismissed(thread, mine?.older, item.asked.id))
    else if (node?.report && !(childFor(node)?.info && working(childFor(node)!.info!))) act('lead.dismiss', { id: thread.id, lane: node.report.id })
  }

  const dropNote = (lane: string) => {
    if (held[lane]) act('lead.dropNote', { id: thread.id, lane, revision: held[lane].revision })
  }

  /** Where an action on a lane's thread goes: its own machine. */
  const onIts = (child: Child) => ({ machine: child.on?.id ?? machine.id })
  const stopLane = (child: Child | undefined) => {
    if (child?.info && !child.remote?.away && working(child.info)) act('thread.stop', { thread: child.id }, onIts(child))
  }

  const clearable = Boolean(plan) || asked.some((d) => d.answer) || standing.some((d) => !d.clearedFrom?.includes(thread.id)) || reports.some((r) => !children.some((c) => c.key === r.id && c.info && working(c.info)))
  /** Clear board: the plan, settled reports and answered questions, and decisions from view. */
  const clear = () => { if (clearable) act('lead.clear', { id: thread.id }) }
  /** What Clear landed takes off: lanes landed, done or dropped (a passed gate is landed), drawn or folded. */
  const landedNodes = [...graph.nodes.values()].filter((n) => n.state === 'landed' || n.state === 'done' || n.state === 'dropped')
  const clearLanded = () => {
    if (!landedNodes.length) return
    act('lead.clearLanded', {
      id: thread.id,
      lanes: landedNodes.map((n) => ({ title: n.title, ...(n.planned ? { ref: n.planned } : {}), ...(n.thread ? { thread: n.thread } : {}) })),
    })
  }

  /** Let a lane's stall be: until it stalls anew, or for `minutes`. */
  const quietStall = (key: string, minutes?: number) => {
    if (mine?.stalled[key]) act('lead.quietStall', { id: thread.id, lane: key, ...(minutes ? { minutes } : {}) })
  }

  const archive = (child: Child | undefined) => {
    if (child?.info && !child.remote?.away && settled(child.info)) act('thread.archive', { thread: child.id }, onIts(child))
  }

  const [landing, setLanding] = useState<string>()
  const land = (item: Item | undefined) => {
    const node = nodeOf(item)
    const child = childFor(node)
    if (!item || !landable(node, child) || landing) return
    setLanding(item.key)
    dispatch('lead.land', { id: thread.id, lane: child!.id, there: child!.remote!.daemon }, on).then((result) => {
      const landed = result as Landed
      // Sent back to rebase (it conflicts with main), or landed with what came after failing: said on its row, as the
      // lead is told.
      const said = landed.landed ? landed.problem : landed.text
      setFailed(({ [item.key]: _, ...rest }) => said ? { ...rest, [item.key]: said } : rest)
    }, (error: Error) => {
      console.error('lead: landing failed:', error)
      setFailed((f) => ({ ...f, [item.key]: error.message }))
    }).finally(() => {
      setLanding(undefined)
      setLandedAt(Date.now())
    })
  }

  const giveBack = (key: string) => dispatch('lead.giveBack', { id: thread.id, ...laneParams(key) }, on)

  /** Fold or unfold what folds (a landed wave, the lanes past the last track, Answered); else inspect the lane. */
  const toggle = (item: Item | undefined) => {
    if (!item) return
    setCursor(item.key)
    if (item.kind === 'section' || (item.kind === 'row' && item.row.type === 'more')) setFolded((f) => ({ ...f, [item.key]: !(f[item.key] ?? true) }))
    else setOpened((o) => ({ ...o, [item.key]: !o[item.key] }))
  }
  const folds = (item: Item | undefined) => item?.kind === 'section' || (item?.kind === 'row' && (item.row.type === 'more' || item.row.type === 'wave'))

  const asks = (item: Item) => askingOf(item) !== undefined

  const moveCursor = (delta: 1 | -1) => {
    const next = items[Math.max(0, Math.min(items.length - 1, items.indexOf(at!) + delta))]
    if (next) setCursor(next.key)
  }
  const jumpAsking = (forward: boolean) => {
    const asking = items.filter(asks)
    const i = items.indexOf(at!)
    const next = forward ? asking.find((o) => items.indexOf(o) > i) ?? asking[0] : asking.findLast((o) => items.indexOf(o) < i) ?? asking.at(-1)
    if (next) setCursor(next.key)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Not a key pressed in a portal (a lightbox, a menu) drawn from the board, nor in a field.
    if (!e.currentTarget.contains(e.target as globalThis.Node) || (e.target as HTMLElement).closest('input, textarea, [contenteditable]')) return
    const k = e.key
    const child = childFor(nodeOf(at))
    if (k === 'Enter' && !e.altKey && !e.ctrlKey) {
      const id = threadOf(at)
      if (folds(at)) toggle(at)
      else if (id) open(id, !e.metaKey)
      e.preventDefault()
      return
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (help && (k === 'Escape' || k === '?')) { setHelp(false); e.preventDefault(); return }
    if (/^[1-9]$/.test(k)) {
      const options = optionsOf(at)
      const option = options[Number(k) - 1]
      if (option && at) answer(at, option.label, Number(k) - 1)
      // The number after the options: Other…, an answer in words.
      else if (at && asks(at) && Number(k) === options.length + 1) reply(at)
      e.preventDefault()
      return
    }
    const key = k === 'x' && e.shiftKey ? 'X' : k
    const handlers: Record<string, () => void> = {
      j: () => moveCursor(1),
      ArrowDown: () => moveCursor(1),
      k: () => moveCursor(-1),
      ArrowUp: () => moveCursor(-1),
      z: () => { if (pending) setPending(undefined) },
      r: () => reply(at),
      o: () => showContext(at),
      m: () => mention(at),
      n: () => jumpAsking(true),
      N: () => jumpAsking(false),
      ' ': () => toggle(at),
      c: () => { if (child) dropNote(child.key) },
      l: () => land(at),
      s: () => stopLane(child),
      ...(child ? { i: () => quietStall(child.key) } : {}),
      X: () => clear(),
      x: () => clearLanded(),
      d: () => dismiss(at),
      a: () => archive(child),
      '?': () => setHelp(true),
      Escape: () => {
        dispatch('focus.prompt', {}).catch((error: Error) => {
          console.error('lead: going back to the message box failed:', error)
          setTrouble(error.message)
        })
      },
    }
    const handle = handlers[key]
    if (!handle) return
    handle()
    e.preventDefault()
  }

  // ── Drawing ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const ref = (aboutRef: string) => {
    const c = named(aboutRef)
    if (c) return c.on ? <ThreadRef key={aboutRef} machine={c.on.id} id={c.id} /> : <span key={aboutRef}>{c.title}</span>
    const t = reports.find((r) => r.id === aboutRef || same(r.title, aboutRef))
    return t ? <ThreadRef key={aboutRef} machine={machine.id} id={t.id} /> : <span key={aboutRef}>{aboutRef}</span>
  }
  const question = (item: Item, asking: Asking, aside?: ReactNode) => (
    <QuestionBlock
      asking={asking} aside={aside} machine={machine} threadId={thread.id}
      expanded={Boolean(expanded[item.key])} replying={replying === askIdOf(asking)} draft={draftOf(askIdOf(asking))} onDraft={(text) => write(askIdOf(asking), text)} pending={pending} failed={failed[askIdOf(asking)]}
      onToggleExpand={() => { setCursor(item.key); setExpanded((x) => ({ ...x, [item.key]: !x[item.key] })) }}
      onFocusCursor={() => setCursor(item.key)}
      onShowContext={() => showContext(item)}
      onMention={() => mention(item)}
      onAnswer={(text, option) => answer(item, text, option)}
      onStartReply={() => { setCursor(item.key); setReplying(askIdOf(asking)) }}
      onCloseReply={() => { setReplying(undefined); root.current?.focus() }}
      onOpenLightbox={setLooking}
      onOpenPane={(opening) => act('pane.open', { thread: thread.id, kind: opening.kind, ...(opening.params ? { params: opening.params } : {}) })}
    />
  )

  // Keep recovery above the graph: following Now scrolls past earlier rows and an orphan has no row.
  const recovery = new Set(Object.keys(mine?.unconfirmed ?? {}))
  for (const lane of Object.keys(held)) {
    const child = childOf.get(lane)
    if (!child?.info || child.info.archived || mine?.unavailable?.includes(lane)) recovery.add(lane)
  }
  const nowBusy = thread.status.state === 'working' || Boolean(mine?.own)

  // Every row's text in one column, clear of the outer track: history's, Now's, the lanes' and the plan's.
  const { tracks, col, gutter, beforeMerge } = layoutOf(graph.rows, graph.edges)
  const { rowOf, dot, titleOf, renderNode } = nodeRows({
    machine, labels, now, board: mine, lanes, nodes: graph.nodes, held, recovery, flags: flagsByLane,
    cursor: at, opened, pending, failed, landing, col, nowBusy, beforeMerge,
    childFor, askingOf, folds, question, setCursor, toggle, open, dropNote, quietStall, stopLane, archive, dismiss, land, giveBack,
    openPane: (kind, params) => act('pane.open', { thread: thread.id, kind, params }),
  })
  const renderItem = (item: Item): ReactNode => (
    <BoardItem
      key={item.key} item={item} isCursor={item === at} project={project} now={now}
      answeredOpen={answeredOpen} answeredCount={answered.length} moreOpen={moreOpen} opened={Boolean(opened[item.key])}
      renderQuestion={question} renderNode={renderNode} renderRef={ref} renderTitle={titleOf} renderRow={rowOf}
      onSelect={() => setCursor(item.key)}
      onToggle={() => toggle(item)}
      onDismissAnswered={(id) => act('lead.dismiss', dismissed(thread, mine?.older, id))}
    />
  )

  // The counts, from every node, drawn or folded away: what needs the user (asking, stalled, failed, and the board's
  // questions about no lane), what runs (not what waits on the user), what's left to land (work not merged), what's queued.
  const nodes = [...graph.nodes.values()]
  const placed = new Set(nodes.flatMap((n) => n.question ? [n.question.id] : []))
  type Need = { key: string; node?: Node; asked?: DrawnAsk }
  const needs: Need[] = [
    ...own.map((ask) => ({ key: `own:${ask.id}` })),
    ...graph.loose.filter((d) => !placed.has(d.id)).map((d) => ({ key: `ask:${d.id}`, asked: d })),
    ...nodes.filter((n) => n.mark === 'asks').map((node) => ({ key: node.key, node })),
  ]
  const stalls: Need[] = nodes.filter((n) => n.mark !== 'asks' && (n.state === 'stalled' || n.state === 'failed')).map((node) => ({ key: node.key, node }))
  const runningCount = nodes.filter((n) => n.state === 'working').length
  const toLand = nodes.filter((n) => n.toLand).length
  const queuedCount = nodes.filter((n) => n.state === 'queued').length
  const needing = needs.length + stalls.length
  const watches = children.map((c) => c.on && c.info && !c.remote?.away && <Watch key={c.key} machine={c.on} child={c.id} lane={c.key} onChange={onWait} />)

  /** What needs the user, in a line: each a jump to its row (opening the lanes folded past the last track for one there). */
  const needsLine = [...needs, ...stalls].map(({ key, node }) => {
    const words = needWords(node, project, node && mine?.stalled[node.ref])
    const jump = () => {
      if (!items.some((i) => i.key === key)) setFolded((f) => ({ ...f, more: false }))
      setCursor(key)
      root.current?.focus()
    }
    return <button key={key} type="button" onClick={jump}><NodeMark mark={node?.mark ?? 'asks'} /><span>{words}</span></button>
  })

  const clearMenu = <>
    <Menu.Item disabled={!landedNodes.length} onClick={clearLanded} title="Remove completed lanes and their reports (x)">Clear landed</Menu.Item>
    <Menu.Item disabled={!clearable} onClick={clear} title="The plan, reports and answered questions, and decisions from view (X)">Clear board</Menu.Item>
    {clears && <Menu.Item disabled={!standing.length} onClick={() => act('decisions.askClear', { machine: machine.id, thread: thread.id })}>Clear decisions…</Menu.Item>}
    <Menu.Item onClick={() => setHelp(true)} title="What Lead may push without asking, and the board's keys (?)">Pushing and keys…</Menu.Item>
  </>
  const nowRow = graph.rows.find((r) => r.type === 'now')!
  // A wave of the plan is a divider (its title), not a badge on each row: only before one with more than three lanes,
  // where it starts on main below Now.
  const waveHeads = new Map<string, string>()
  let lastWave: number | undefined
  for (const row of graph.rows.slice(graph.rows.indexOf(nowRow) + 1)) {
    if (row.type !== 'node' || row.track !== 0 || row.node.wave === undefined) continue
    const wave = row.node.wave
    if (wave !== lastWave && (plan?.waves[wave]?.lanes.length ?? 0) > 3) waveHeads.set(row.key, plan?.waves[wave]?.title ?? `Wave ${wave + 1}`)
    lastWave = wave
  }
  return (
    <div className="lead-board" ref={root} tabIndex={0} data-focus onKeyDown={onKeyDown}>
      {watches}
      {(!compact || standing.length > 0) && <PaneHeader>
        {!compact && <PaneNote>
          {mine?.paused ? <span className="lead-board__needing">Paused</span> : null}
          {mine?.paused ? ' · ' : ''}
          {needing ? <span className="lead-board__needing">{needing} need{needing === 1 ? 's' : ''} you</span> : null}
          {needing ? ' · ' : ''}{runningCount} running{toLand ? ` · ${toLand} to land` : ''}{queuedCount ? ` · ${queuedCount} queued` : ''}
        </PaneNote>}
        {!following && <PaneAction label="Back to Now" onClick={() => { follow(true); root.current?.focus() }} />}
        {graph.hasHistory && <PaneAction label={hidePast ? 'Show completed' : 'Hide completed'} onClick={() => setHidePast(!hidePast)} />}
        <PaneItem label="More" icon={DotsThreeIcon} menu={clearMenu}>
          <Menu.Root>
            <Menu.Trigger render={<IconButton label="More" className="lead-board__more" />}><DotsThreeIcon size={16} weight="bold" aria-hidden /></Menu.Trigger>
            <Menu.Popup>{clearMenu}</Menu.Popup>
          </Menu.Root>
        </PaneItem>
      </PaneHeader>}
      <div className="lead-board__overview">
        {trouble && <div className="lead-board__failed superego-selectable">{trouble}</div>}
        {mine?.failing && <div className="lead-board__failed superego-selectable">{mine.failing}</div>}
        {mine?.paused && (
          <PausedBanner
            paused={mine.paused} queuedCount={queued.length} heldCount={Object.keys(held).length} now={now}
            hasSourceLane={Boolean(mine.paused.source.role === 'lane' && childOf.get(mine.paused.source.thread)?.info)}
            onResume={() => act('lead.resume', { id: thread.id })}
            onOpenLane={() => open(mine.paused!.source.thread, true)}
          />
        )}
        {mine?.asleep && (() => {
          const { machine: daemon, link, label, title } = mine.asleep
          const waking = machines.find((m) => m.machine?.id === daemon)?.state === 'waking'
          return (
            <div className="lead-board__inspect lead-board__paused" role="status" aria-live="polite">
              <div className="lead-board__pausedhead"><strong>{label} is {waking ? 'waking' : 'asleep'}</strong></div>
              <div className="lead-board__pausedmeta superego-selectable">“{title}” starts there: this project's lanes run on it.</div>
              {!waking && <div className="lead-board__pausedactions">
                <button type="button" className="lead-board__inlinebtn is-primary" onClick={() => act('machine.wake', { id: link })}>Wake</button>
              </div>}
            </div>
          )
        })()}
        {[...recovery].flatMap((lane) => [
          mine?.unconfirmed?.[lane] && (
            <RecoveryNote
              key={mine.unconfirmed[lane].revision} lane={lane} child={childOf.get(lane)} note={mine.unconfirmed[lane]}
              unconfirmed hasNext={Boolean(held[lane])} hasUnconfirmed
              onOpenLane={() => open(lane, true)}
              onDrop={() => act('lead.dropNote', { id: thread.id, lane, revision: mine.unconfirmed![lane]!.revision, unconfirmed: true })}
            />
          ),
          held[lane] && (
            <RecoveryNote
              key={held[lane].revision} lane={lane} child={childOf.get(lane)} note={held[lane]}
              unconfirmed={false} hasNext={false} hasUnconfirmed={Boolean(mine?.unconfirmed?.[lane])}
              onOpenLane={() => open(lane, true)}
              onDrop={() => act('lead.dropNote', { id: thread.id, lane, revision: held[lane]!.revision, unconfirmed: false })}
            />
          ),
        ])}
        {!planFolded && plan && (plan.title || plan.summary) && (
          <div className="lead-board__plan">
            {plan.title && <div className="lead-board__programme">{plan.title}</div>}
            {plan.summary && <div className="lead-board__summary superego-selectable">{plan.summary}</div>}
          </div>
        )}
        {mine?.push?.remote && (
          <button type="button" className={`lead-board__push${mine.push.url ? '' : ' is-problem'}`} title={`${pushWords(mine.push, true)} Click to change it.`} onClick={() => setHelp(true)}>{pushWords(mine.push)}</button>
        )}
        {needsLine.length > 0 && <div className="lead-board__needs">{needsLine}{needs.length > 1 && <span className="lead-board__hint">n jumps to the next</span>}</div>}
      </div>
      <div className="lead-board__body" ref={body}>
        {items.filter((i) => i.kind === 'own' || i.kind === 'loose').map(renderItem)}
        <div className="lead-board__metro" data-parallel={tracks > 1 || undefined} ref={setList} style={{ '--gutter': `${gutter}px` } as CSSProperties}>
          <svg ref={svg} className="lead-board__wires" aria-hidden />
          {graph.rows.map((row) => {
            if (row.type === 'now') {
              return (
                <Fragment key="now">
                  <div className={`lead-board__now${compact && !nowBusy ? ' is-idle' : ''}`}>
                    {dot('now', nowRow.track, 'now')}
                    <span className="lead-board__chip is-now">Now</span>
                    <Doing machine={machine} lane={thread.id} call={mine?.own} className="lead-board__nowline" {...(compact && !nowBusy ? { otherwise: 'idle' } : {})} />
                  </div>
                  {strip && <PlanStrip last={strip} {...(planFolded ? { onOpen: () => setOpenedPlan(plan!.at) } : {})} />}
                </Fragment>
              )
            }
            const item = items.find((i) => i.key === row.key)
            if (!item) return null
            const head = waveHeads.get(row.key)
            return head === undefined ? renderItem(item) : <Fragment key={row.key}><div className="lead-board__wavehead">{head}</div>{renderItem(item)}</Fragment>
          })}
        </div>
        {items.filter((i) => i.kind === 'section' || i.kind === 'answered').map(renderItem)}
        {/* What extensions keep of the work (Decisions': Direction, the project's standing decisions). */}
        <Slot name="board.section" props={{ machine, thread }} />
      </div>
      {looking && <Lightbox machine={machine} thread={thread.id} images={looking.images} start={looking.start} onClose={() => setLooking(undefined)} />}
      {help && (
        <div className="lead-board__help" onClick={() => setHelp(false)}>
          <PushRules rule={mine?.push} grant={(remote) => act('lead.push', { id: thread.id, remote })} />
          <table><tbody>{KEYS.map(([keys, what]) => <tr key={keys}><td>{keys.split(' ').map((k) => <kbd key={k}>{k}</kbd>)}</td><td>{what}</td></tr>)}</tbody></table>
        </div>
      )}
    </div>
  )
}

/**
 * The push rule in the board's rules (?): what Lead may push without asking, and the user's grant: to one remote, at the
 * one URL it pushes to now (pinned), or back to asking every time. Only here, never Lead's to give itself.
 */
function PushRules({ rule, grant }: { rule: PushRule | undefined; grant(remote: string | null): void }) {
  const offers = (rule?.remotes ?? []).filter((r) => r.urls.length === 1 && !(rule?.url && r.name === rule.remote))
  return (
    <div className="lead-board__rule" onClick={(e) => e.stopPropagation()}>
      <p className="superego-selectable">{pushWords(rule, true)}</p>
      {(rule?.remote || offers.length > 0) && (
        <div className="lead-board__grants">
          {offers.map((r) => (
            <button key={r.name} type="button" className="lead-board__inlinebtn" title={r.urls[0]} onClick={() => grant(r.name)}>
              Let it push review branches to {r.name} <span className="lead-board__granturl">{whereTo(r.urls[0]!)}</span>
            </button>
          ))}
          {rule?.remote && <button type="button" className="lead-board__inlinebtn" onClick={() => grant(null)}>Ask before every push</button>}
        </div>
      )}
      <p>A lane bound to a pull request or Change lands when that merges into its base; Land is for the others.</p>
    </div>
  )
}

/** A plan done with, in a line under Now: its title, how many lanes landed, pushed; `onOpen`, it opens it whole again. */
function PlanStrip({ last, onOpen }: { last: Finished; onOpen?: () => void }) {
  const line = <>
    <NodeMark mark="landed" />
    <span className="lead-board__striptitle">{last.title}</span>
    <span className="lead-board__stripwords">{finishedWords(last)}</span>
    {onOpen && <span className="lead-board__chev" aria-hidden>›</span>}
  </>
  return onOpen
    ? <button type="button" className="lead-board__strip is-open" title="Show the plan" onClick={onOpen}>{line}</button>
    : <div className="lead-board__strip">{line}</div>
}

/** The lead closed the board it opened: the plan it ended on, in a line, and the board to open again (C3's receipt). */
function BoardReceipt({ machine, thread, entry }: EntryProps) {
  const { last } = (entry.data ?? {}) as Receipt
  const { show, failed } = useShowBoard(machine, thread)
  return (
    <div className="lead-receipt">
      <TreeStructureIcon size={14} aria-hidden className="lead-receipt__icon" />
      {last
        ? <><span className="lead-receipt__title">{last.title}</span><span className="lead-receipt__words">{finishedWords(last)}</span></>
        : <span className="lead-receipt__words">Board closed</span>}
      <a href="#board" className="lead-ask__board" onClick={(e) => { e.preventDefault(); void show() }}>Board</a>
      {failed && <span className="lead-ask__failed superego-selectable">{failed}</span>}
    </div>
  )
}

// ── A board question in the lead's thread ─────────────────────────────────────────────────────────────────────────────────
/**
 * A question's parts as an ask draws them: what leads up to it, then the question itself, its last paragraph
 * (unless that's a list or code: then it's all context), as Agent UI's questions are.
 */
function partsOf(text: string): { context: string; question: string } {
  const paragraphs = text.trim().split(/\n[ \t]*\n/)
  const last = paragraphs.at(-1)!.trim()
  if (/^([-*+•]\s|\d+[.)]\s|```|>|\|)/.test(last)) return { context: text.trim(), question: '' }
  return { context: paragraphs.slice(0, -1).join('\n\n').trim(), question: last }
}

/** Open the lead's board beside its thread: a failure said where it was asked for (`failed`), and logged. */
function useShowBoard(machine: MachineEntry, thread: ThreadInfo) {
  const dispatch = useDispatch()
  const [failed, setFailed] = useState<string>()
  const show = () => dispatch('pane.open', { thread: thread.id, kind: PANE }, { machine: machine.id }).then(() => setFailed(undefined), (error: Error) => {
    console.error('lead: opening the board failed:', error)
    setFailed(error.message)
  })
  return { show, failed }
}

function WorkingLanes({ machine, thread }: SlotProps['composer.above']) {
  const { local, seen } = useBoardThreads(machine, thread)
  const board = useBoard(machine, thread)
  const { show, failed } = useShowBoard(machine, thread)
  const remote = new Set(seen.filter(({ on, info }) =>
    on.state === 'connected' && board?.unreachable?.[on.machine!.id] === undefined && working(info)
  ).map(({ key }) => key))
  const count = local.filter(working).length + remote.size
  if (!count) return null
  return (
    <>
      <button type="button" className="lead-working" title="Open board" onClick={show}>
        <TreeStructureIcon size={14} aria-hidden />
        {count} {count === 1 ? 'lane' : 'lanes'} working
      </button>
      {failed && <span className="lead-ask__failed superego-selectable">{failed}</span>}
    </>
  )
}

/** "the board", a link that opens it. */
function BoardLink({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const { show, failed } = useShowBoard(machine, thread)
  return (
    <>
      <a href="#board" className="lead-ask__board" onClick={(e) => { e.preventDefault(); e.stopPropagation(); void show() }}>the board</a>
      {failed && <span className="lead-ask__failed superego-selectable"> ({failed})</span>}
    </>
  )
}

/** A Markdown line as plain words: an ask's title. */
const plain = (text: string) => firstLine(text).replace(/\*\*|__|`/g, '').replace(/^#+\s*/, '').trim()
/** Words as Markdown shows them, its marks escaped. */
const plainMarkdown = (text: string) => text.replace(/[\\`*_[\]<>#|~]/g, (c) => `\\${c}`)
/**
 * What a question is about, on its ask: its screenshots side by side, then its options' (each captioned with its
 * number and label), each opening the lightbox among them all; then the link to its pane (the mockup).
 */
function lookFace(d: DrawnAsk): Block[] {
  const image = (src: string, caption?: string): Block => ({ type: 'image', src, alt: src.split('/').at(-1) ?? src, ...(caption ? { caption } : {}) })
  const looks = d.options.flatMap((o, i) => o.image ? [image(o.image, `${i + 1}. ${o.label}`)] : [])
  return [
    ...(d.images?.length ? [{ type: 'row', blocks: d.images.map((path) => image(path)) } satisfies Block] : []),
    ...(looks.length ? [{ type: 'row', blocks: looks } satisfies Block] : []),
    ...(d.open ? [{ type: 'open', label: d.open.label, kind: d.open.kind, ...(d.open.params ? { params: d.open.params } : {}) } satisfies Block] : []),
  ]
}

/**
 * The board's open questions (board_ask) as asks of the lead's thread (`superego.asks`), answered by the lead's own
 * action on its machine (so from any window, or the phone): each at the end of its thread, `aside` (the message box
 * stays the lead's), saying it's on the board too. The same question the board draws: answered on either, it's gone from both, and the lead
 * told once.
 */
function useLeadAsks({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }): Ask[] | undefined {
  const board = useBoard(machine, thread)
  const dispatch = useDispatch()
  return useMemo(() => {
    if (!board) return undefined
    return board.asks.filter((d) => !d.answer).map((d): Ask => {
      // In its thread, `on` the thread; from elsewhere (the board), the board's.
      const answer = (text: string, from?: AnsweredFrom) =>
        answerAsked(dispatch, machine, thread, board.older, d.id, text, from ? 'board' : 'thread')
      const { context, question } = partsOf(d.question)
      return {
        key: boardAsk(d.id), at: d.at, kind: 'Question', tone: 'ask', aside: true,
        title: plain(question || d.question),
        face: [
          ...(context ? [{ type: 'markdown', text: context } satisfies Block] : []),
          ...(d.replacing ? [{ type: 'markdown', text: `Your answer replaces ${plainMarkdown(d.replacing.words).replace(/^(D\d+):/, `[$1](decision:${d.replacing.id}):`)}` } satisfies Block] : []),
          ...lookFace(d),
          { type: 'markdown', text: `On [the board](pane:${PANE}) too: answered on either.` },
        ],
        options: d.options,
        pick: (index, from) => answer(d.options[index]!.label, from),
        reply: { placeholder: 'Or answer in your own words…', send: (text, from) => answer(text, from) },
      }
    })
  }, [board, dispatch, machine, thread.id])
}

/**
 * What the lead flags about its lanes, by the lane's key, each worked by the lead's own actions on its machine:
 * - A lane's report, with work not landed: Proof, Land (`lead.land`, lane_land's path; a failure said under it), and a
 *   reply that sends it back with the user's words (`lead.sendBack`). Gone once its branch is merged, while the lane
 *   works again, or as it's archived.
 * - A lane stalled (It's fine, `lead.quietStall`) or failed, and a reply to the lane.
 */
function useLaneFlags(machine: MachineEntry, thread: ThreadInfo, board: Board | undefined): Map<string, LaneFlag[]> {
  const dispatch = useDispatch()
  const threads = useThreads(machine.id)
  return useMemo(() => {
    const by = new Map<string, LaneFlag[]>()
    if (!board) return by
    const lead = (action: string, params: Record<string, unknown>) => dispatch(action, { id: thread.id, ...params }, { machine: machine.id })
    /** A lane's thread here, as the window has it: none for one there, or one it doesn't list. */
    const local = (key: string) => threads?.find((t) => t.id === key)
    const sendBack = (key: string, flag: 'proof' | 'stalled' | 'failed', placeholder: string): LaneFlag['reply'] =>
      ({ placeholder, send: (text) => lead('lead.sendBack', { ...laneParams(key), text, flag }) })
    const put = (lane: string, flag: LaneFlag) => by.set(lane, [...by.get(lane) ?? [], flag])

    for (const r of [...board.reports, ...board.remoteReports ?? []]) {
      if (r.outcome !== 'done' || !r.work || r.merged) continue
      const lane = local(r.id)
      // A lane here: while it's at work again (sent back), or archived, it has nothing to land now.
      if (!r.id.includes('/') && (lane === undefined || lane.archived || (lane.status.state !== 'idle' && lane.status.state !== 'done'))) continue
      // Bound to a review: its merge lands it, and its row says how it stands, so there's nothing here to do.
      if (board.reviews?.[r.id]) continue
      put(r.id, {
        key: proofFlag(r.id), kind: 'Proof', tone: 'proof', title: r.title,
        actions: [{
          id: 'land', label: 'Land', primary: true,
          run: async () => {
            const landed = await lead('lead.land', laneParams(r.id)) as Landed
            // Not landed (sent back to rebase, or refused): said under it, which stays.
            if (!landed.landed) throw new Error(landed.text)
          },
        }],
        reply: sendBack(r.id, 'proof', 'Send it back with what to do…'),
      })
    }
    for (const [key, stall] of Object.entries(board.stalled)) {
      put(key, {
        key: stalledFlag(key), kind: 'Stalled', tone: 'problem', title: stall.title ?? local(key)?.title ?? key,
        actions: [{ id: 'fine', label: 'It’s fine', run: () => lead('lead.quietStall', { lane: key }) }],
        reply: sendBack(key, 'stalled', 'Tell the lane…'),
      })
    }
    for (const [key, failed] of Object.entries(board.failed ?? {})) {
      put(key, { key: failedFlag(key), kind: 'Failed', tone: 'problem', title: failed.title, actions: [], reply: sendBack(key, 'failed', 'Tell the lane what to do…') })
    }
    return by
  }, [board, dispatch, machine.id, thread.id, threads])
}

/** The user's answer to what the board asks, by Lead's own action on its machine. */
/**
 * The user's answer to what the board asks, by Lead's own action on its machine; an older one's (`older`) its way: by
 * Decisions where that kept them, else by Lead's from before.
 */
const answerAsked = (dispatch: ReturnType<typeof useDispatch>, machine: MachineEntry, thread: ThreadInfo, older: boolean | undefined, id: string, text: string, on: 'board' | 'thread') =>
  !older ? dispatch('lead.answer', { id: thread.id, ask: id, text, on }, { machine: machine.id })
    : has(machine, 'ext:decisions') ? dispatch('decisions.answer', { id, text, on }, { machine: machine.id })
    : dispatch('lead.decide', { id: thread.id, decision: id, text, on }, { machine: machine.id })
/** An answered question off the board, as its Lead names the param: an older one's `decision`. */
const dismissed = (thread: ThreadInfo, older: boolean | undefined, id: string) => ({ id: thread.id, [older ? 'decision' : 'ask']: id })

/**
 * A board_ask call in the lead's thread, never folded away (as the agent's questions aren't): while it's open, a line
 * saying so (it's asked on the board, and at the thread's end); answered, the question as it was asked, the
 * option picked marked, and where: "Answered on the board: Hold" (the board a link), "Answered here", "Closed in
 * Ledger" (the project's name), and the decision it was kept as; off the board (dismissed, cleared), as it was asked.
 */
function BoardAsked({ machine, thread, call, result }: ToolCallProps) {
  const d = useBoard(machine, thread)?.asks.find((a) => a.call === call.id)
  const { question, options } = askedOf(call.arguments)
  const line = firstLine(partsOf(question).question || question).replace(/\*\*|__|`/g, '')
  if (!result || result.isError) return <div className="lead-ask__note"><span className="lead-ask__q">? {line}</span> {result ? firstLine(result.text) : 'asking…'}</div>
  if (d && !d.answer) return <div className="lead-ask__note"><span className="lead-ask__q">? {line}</span> open, on <BoardLink machine={machine} thread={thread} /> and below</div>
  const answer = d?.answer
  const picked = answer ? options.findIndex((o) => o.label === answer.text) : -1
  return (
    <section className="lead-ask">
      <AskedQuestion {...partsOf(question)} options={options} {...(picked >= 0 ? { picked } : {})}>
        <div className="lead-ask__answer">
          {!answer ? 'Off the board'
            : answer.by !== 'user' ? <>Closed in {thread.project.name}: {answer.text}</>
            : answer.on === 'thread' ? <>Answered here: {answer.text}</>
            : <>Answered on <BoardLink machine={machine} thread={thread} />: {answer.text}</>}
          {d?.now && <>, now {d.now.name && `${d.now.name}: `}{d.now.choice}</>}
          {d?.name && d.kept && <> <button type="button" className="lead-board__number" title={`Point at ${d.name} in your message`}
            onClick={() => addToComposer({ machine: machine.id, thread: thread.id }, { label: `${d.name} · ${plain(partsOf(d.question).question || d.question)}`, words: mentionRef('decision', d.kept!), icon: <Glyph shape="question" />, files: [] })}>{d.name}</button></>}
        </div>
      </AskedQuestion>
    </section>
  )
}

/** board_ask's arguments, as asked: its question and options. */
const askedOf = (args: Record<string, unknown>): { question: string; options: Option[] } => ({
  question: typeof args.question === 'string' ? args.question : '',
  options: Array.isArray(args.options) ? args.options.flatMap((o): Option[] => typeof o === 'string' ? [{ label: o }]
    : o && typeof o === 'object' && typeof (o as Option).label === 'string' ? [{ label: (o as Option).label, ...(typeof (o as Option).description === 'string' ? { description: (o as Option).description! } : {}) }]
    : []) : [],
})

/** In thread details (⌘I): a compact jump row when the lead thread has board state. */
function BoardDetails({ machine, thread }: SlotProps['details.section']) {
  const dispatch = useDispatch()
  const board = useBoard(machine, thread)
  const threads = useThreads(machine.id)
  if (!board) return null
  const lanes = (threads ?? []).filter((t) => t.parent === thread.id)
  const needs = board.asks.filter((d) => !d.answer).length + lanes.filter((t) => t.status.state === 'blocked').length
  const runningIds = new Set([...lanes.filter((t) => t.status.state === 'working').map((t) => t.id), ...Object.keys(board.activity)])
  const running = runningIds.size
  const queued = board.queued.length
  const landed = board.reports.filter((r) => r.merged).length + (board.plan?.waves.flatMap((w) => w.lanes).filter((l) => Boolean(l.landed)).length ?? 0)
  const hasState = Boolean(board.plan || lanes.length || queued || board.asks.length || board.reports.length || Object.keys(board.activity).length)
  if (!hasState) return null
  const summary = needs ? `${needs} needs you`
    : running ? `${running} running`
    : queued ? `${queued} queued`
    : landed ? `${landed} landed`
    : board.reports.length ? `${board.reports.length} ${board.reports.length === 1 ? 'report' : 'reports'}`
    : 'active'
  const tone = needs ? ' is-warn' : ''
  const open = () => void dispatch('pane.open', { thread: thread.id, kind: PANE }, { machine: machine.id, source: 'details' })
    .catch((error) => console.error(error))
  return (
    <button type="button" className="threads-details__surface-row" onClick={open}>
      <TreeStructureIcon size={14} className="threads-details__row-icon" aria-hidden />
      <span className="threads-details__row-label">Board</span>
      <span className={`threads-details__row-meta${tone}`}>{summary}</span>
    </button>
  )
}

export function leadBoard(options: BoardOptions = {}) {
  const pane = (props: PaneProps) => <BoardPane {...props} later={options.later ?? later} fold={options.fold ?? later} />
  return defineUiExtension({
    ...about,
    setup(superego) {
      superego.pane(PANE, { title: 'Board', icon: TreeStructureIcon, component: pane, menu: true })
      superego.slot('details.section', BoardDetails)
      // Its open questions at the end of its thread (beside the conversation): the same ones the board draws.
      superego.asks(useLeadAsks)
      superego.slot('composer.above', WorkingLanes)
      // Land, in a lane's own thread: above its composer, while it's done with work to land.
      superego.slot('composer.above', LandOffer, { children: true })
      superego.entry(RECEIPT, BoardReceipt)

      // What the board asks, offered by @ in the lead's message box (the board's Mention puts one there): a question of
      // its own, or a lane's, which links to the lane.
      const questions = async ({ machine, thread }: { machine: MachineEntry; thread?: ThreadInfo }, kind: Question['kind']) =>
        thread && has(machine, 'ext:lead')
          ? (await call<Question[]>(machine.id, QUESTIONS, { id: thread.id })).filter((q) => q.kind === kind).map(({ id, label, detail }) => ({ id, label, ...(detail ? { detail } : {}) }))
          : []
      superego.composer.mention({ kind: BOARD_ASK, title: 'Questions on the board', list: (where) => questions(where, BOARD_ASK), href: false })
      superego.composer.mention({ kind: LANE_ASK, title: "Lanes' questions", list: (where) => questions(where, LANE_ASK), href: (id) => `thread:${id}` })

      const threadArg = (args: Record<string, unknown>) => typeof args.thread === 'string' ? args.thread : undefined
      const titleArg = (args: Record<string, unknown>) => typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined
      const refSubject = (call: Parameters<NonNullable<ToolRow['subject']>>[0]) => {
        const id = threadArg(call.call.arguments)
        return id ? <ThreadRef machine={call.machine.id} id={id} /> : undefined
      }

      // A question asked, where the lead asked it: open, or answered and where. Never folded away.
      superego.tool('board_ask', BoardAsked, { fold: false })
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
        verb: (c) => /(Held your note|Added to the held note)/.test(c.result?.text ?? '') ? 'Held note for' : undefined,
        subject: refSubject,
        phrase: (n) => `messaged ${n} ${n === 1 ? 'lane' : 'lanes'}`,
        weight: 2,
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
      // Landed, on the line a stretch of routine turns folds to: "Landed Docs, Icons", each opening the board at its row.
      superego.tool('lane_land', {
        icon: GitMergeIcon,
        verbs: ['Landed', 'Landing', 'Land failed'],
        verb: (c) => /^(Not landed|Nothing to land)/.test(c.result?.text ?? '') ? 'Didn\'t land' : undefined,
        subject: refSubject,
        phrase: (n) => `landed ${n} ${n === 1 ? 'lane' : 'lanes'}`,
        weight: 3,
        done: {
          verb: 'Landed',
          what: (c) => {
            const said = c.result?.text ?? ''
            const here = /^Landed \[(.+?)\]\(thread:([^)]+)\)/.exec(said)
            const there = /^Landed "(.+?)" \(thread \S+ on [^)]+\)/.exec(said)
            if (here) return <LaneLink machine={c.machine.id} lead={c.thread.id} lane={here[2]!}>{here[1]}</LaneLink>
            if (there) return <LaneLink machine={c.machine.id} lead={c.thread.id} lane={there[1]!}>{there[1]}</LaneLink>
            return undefined
          },
        },
      })
      superego.tool('lane_archive', {
        icon: ArchiveIcon,
        verbs: ['Archived lane', 'Archiving lane', 'Archive lane failed'],
        verb: (c) => c.result?.text.startsWith('Cancelled ') ? 'Cancelled lane' : undefined,
        subject: (c) => isQueuedId(threadArg(c.call.arguments) ?? '')
          ? /^Cancelled "(.+)" \(queued-/.exec(c.result?.text ?? '')?.[1] ?? 'queued lane'
          : refSubject(c),
        phrase: (n) => `archived ${n} ${n === 1 ? 'lane' : 'lanes'}`,
        weight: 1,
      })

      const css = `
        .lead-board { flex: 1; min-height: 0; display: flex; flex-direction: column; position: relative; outline: none; --ask-wash: light-dark(#e4780012, #ff923014); }
        .lead-board__overview { max-height: 35%; overflow: auto; overflow-wrap: anywhere; padding: 22px 20px var(--superego-space-3); font-size: 14px; line-height: 1.4; }
        .lead-board__overview:empty { display: none; }
        .lead-board__body { flex: 1; min-height: 0; overflow: auto; overflow-anchor: none; padding: 0 10px 22px; font-size: 14px; line-height: 1.4; container-type: inline-size; }
        .lead-board kbd { font: 11px var(--superego-mono); min-width: 16px; height: 16px; display: inline-grid; place-items: center; padding: 0 3px; border-radius: 4px; background: var(--superego-code-chip); color: var(--superego-muted); }
        .lead-board__needing { color: var(--superego-status-blocked-text); }
        .lead-board__plan { margin-bottom: 2px; }
        .lead-board__plan:not(:first-child) { margin-top: var(--superego-space-4); }
        .lead-board__programme { font-weight: 600; font-size: 17px; letter-spacing: -.02em; }
        .lead-board__summary { color: var(--superego-muted); margin-top: 6px; line-height: 1.5; }
        .lead-board__needs { display: flex; gap: 6px 14px; flex-wrap: wrap; margin: 8px 0 2px; font-size: var(--superego-text-sm); }
        .lead-board__needs button { all: unset; display: inline-flex; gap: 5px; align-items: center; color: var(--superego-status-blocked-text); cursor: pointer; }
        .lead-board__needs button:hover span { text-decoration: underline; }
        .lead-board__hint { color: var(--superego-status-blocked-text); }

        .lead-board__metro { position: relative; margin-top: 12px; }
        .lead-board__wires { position: absolute; left: 0; top: 0; pointer-events: none; overflow: visible; z-index: 1; }
        .lead-board__wire { fill: none; stroke-width: 1.5; stroke-linecap: butt; stroke-linejoin: round; }
        .lead-board__wire.is-past { stroke: var(--superego-faint); opacity: .45; stroke-linecap: round; }
        .lead-board__wire.is-live { stroke: var(--superego-status-working); stroke-linecap: round; }
        .lead-board__wire.is-ask { stroke: var(--superego-status-blocked); stroke-linecap: round; }
        .lead-board__wire.is-next { stroke: var(--superego-faint); opacity: .55; }
        .lead-board__wire.is-soft { stroke: var(--superego-faint); opacity: .55; stroke-linecap: round; }

        .lead-board__row { position: relative; padding: 10px 10px 10px var(--gutter, 10px); min-height: 40px; min-width: 0; border-radius: 6px; overflow-wrap: anywhere; }
        .lead-board__row.is-loose { padding-left: 8px; margin-bottom: 4px; }
        .lead-board__row.is-ask { background: var(--ask-wash); }
        .lead-board__row.is-cursor:not(.is-past) { background: var(--superego-hover); }
        .lead-board:focus-within .lead-board__row.is-cursor { background: var(--superego-selected); }
        .lead-board__row.is-ask.is-cursor { background: color-mix(in srgb, var(--ask-wash), var(--superego-selected)); }
        .lead-board__row > *:not(.lead-board__dot), .lead-board__now > *:not(.lead-board__dot) { position: relative; z-index: 2; }
        .lead-board__dot { position: absolute; top: 13px; width: 14px; height: 14px; font-size: 14px; display: grid; place-items: center; z-index: 3; --wash: transparent;
          background: radial-gradient(circle, var(--wash) var(--r), transparent calc(var(--r) + .01px)), radial-gradient(circle, var(--superego-bg) var(--r), transparent calc(var(--r) + .01px)); }
        .lead-board__row.is-live .lead-board__dot { --wash: color-mix(in srgb, var(--superego-accent) 8%, transparent); }
        .lead-board__row.is-ask .lead-board__dot { --wash: var(--ask-wash); }
        .lead-board__row.is-cursor:not(.is-past) .lead-board__dot { --wash: var(--superego-hover); }
        .lead-board:focus-within .lead-board__row.is-cursor .lead-board__dot { --wash: var(--superego-selected); }
        .lead-board__row.is-ask.is-cursor .lead-board__dot { --wash: color-mix(in srgb, var(--ask-wash), var(--superego-selected)); }
        .lead-board .lead-board__mark--landed { color: var(--superego-muted); }
        .lead-board .lead-board__mark--ready { color: var(--superego-accent); }
        .lead-board .lead-board__mark--planned, .lead-board .lead-board__mark--more, .lead-board .lead-board__mark--dropped { color: var(--superego-faint); }
        .lead-board .lead-board__mark--gate, .lead-board .lead-board__mark--archived { color: var(--superego-faint); }
        .lead-board .lead-board__mark--done { color: var(--superego-muted); }
        .lead-board .lead-board__mark--decided { color: var(--superego-muted); }
        .lead-board__clock { color: var(--superego-muted); }

        .lead-board__l1 { display: flex; gap: 8px; align-items: center; min-width: 0; min-height: 20px; }
        .lead-board__l2 { font-size: var(--superego-text-sm); color: var(--superego-muted); display: flex; gap: 8px; align-items: center; min-width: 0; margin-top: 1px; }
        .lead-board__l2 > span:not(.lead-board__intent) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .lead-board__l2 .lead-board__clock { font-size: 14px; }
        .lead-board__title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: inherit; text-decoration: none; }
        .lead-board__title.is-link { color: var(--superego-link); cursor: pointer; }
        .lead-board__title.is-missing { color: var(--superego-faint); }
        .lead-board__named { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; }
        .lead-board__named > .lead-board__title { flex: 0 1 auto; }
        /* A lane's machine: two letters in its colour, as the Projects sidebar's chips. */
        .lead-board__machine { flex: none; display: inline-grid; place-items: center; min-width: 20px; height: 16px; padding: 0 3px; border-radius: 4px; font-size: 10px; font-weight: 600; line-height: 1; letter-spacing: .02em; color: var(--superego-muted); background: color-mix(in srgb, currentColor 14%, transparent); cursor: default; }
        .lead-board__row.is-away > * { opacity: .6; }
        .lead-board__row.is-away .lead-board__title.is-link { color: var(--superego-muted); }
        .lead-board .lead-board__mark--away { color: var(--superego-faint); }
        .lead-board__inlinebtn.lead-board__land { color: var(--superego-accent); font-weight: 600; }
        .lead-board__taken { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 4px; font-size: var(--superego-text-sm); color: var(--superego-status-blocked-text); }
        .lead-board__flag { margin-top: 3px; }
        .lead-board__flagline { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .lead-board__inlinebtn.is-primary { color: var(--superego-accent); font-weight: 600; }
        .lead-board__inlinebtn:disabled { opacity: .6; cursor: default; }
        /* A lane flag's kind is a label (its tone's colour, no box); its actions are buttons. */
        .lead-board__flagkind { flex: none; font-size: 10.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--superego-muted); }
        .lead-board__flagkind[data-tone="proof"] { color: var(--superego-status-success); }
        .lead-board__flagkind[data-tone="problem"] { color: var(--superego-status-error-text, var(--superego-status-error)); }
        .lead-board__flagbtn { all: unset; flex: none; font-size: 11.5px; line-height: 18px; padding: 0 8px; border-radius: 5px; background: var(--superego-raised); box-shadow: inset 0 0 0 1px var(--superego-line), 0 1px 1px rgb(0 0 0 / .04); color: var(--superego-text); cursor: pointer; white-space: nowrap; }
        .lead-board__flagbtn:hover { background: var(--superego-hover); }
        .lead-board__flagbtn:focus-visible { outline: 2px solid var(--superego-accent); outline-offset: 1px; }
        .lead-board__flagbtn.is-primary { background: var(--superego-accent); color: var(--superego-accent-text); box-shadow: none; font-weight: 600; }
        .lead-board__flagbtn.is-primary:hover { background: color-mix(in srgb, var(--superego-accent), black 8%); }
        .lead-board__flagbtn:disabled { opacity: .6; cursor: default; }
        .lead-board__flag .lead-board__reply { margin-top: 4px; }
        .lead-board__inlinebtn.lead-board__land:disabled { opacity: .6; cursor: default; }
        .lead-board__row.is-past .lead-board__title { color: var(--superego-muted); }
        .lead-board__row.is-past .lead-board__l1 { gap: 12px; }
        .lead-board__row.is-plan { min-height: 42px; }
        .lead-board__row:is(.is-plan,.is-past,.is-live) { cursor: pointer; }
        .lead-board__row:is(.is-plan,.is-past):hover { background: var(--superego-hover); }
        .lead-board__title.is-link:hover { text-decoration: underline; }
        .lead-board__gap { flex: none; width: 13px; height: 13px; border: 1.5px solid; border-radius: 50%; color: var(--superego-status-blocked-text); text-align: center; font: bold 10px/11px var(--superego-font); }
        .lead-board__totals, .lead-board__age { flex: none; text-align: right; font-size: 12.5px; font-variant-numeric: tabular-nums; }
        .lead-board__totals { display: grid; grid-template-columns: minmax(35px, max-content) minmax(33px, max-content); gap: 3px; white-space: nowrap; filter: saturate(.58); }
        .lead-board__totals .stat--del { grid-column: 2; }
        .lead-board__age { width: 58px; color: var(--superego-faint); }
        .lead-board__gate { display: flex; gap: 6px; align-items: center; font-size: 13px; color: var(--superego-muted); }
        .lead-board__gate svg { flex: none; }
        .lead-board__row.is-live { padding-block: 12px; min-height: 69px; background: color-mix(in srgb, var(--superego-accent) 8%, transparent); }
        .lead-board__row.is-live .lead-board__dot { top: 16px; }
        .lead-board__row.is-live .lead-board__title { color: var(--superego-link); }
        .lead-board__row.is-live .lead-board__doing { margin-top: 5px; }
        .lead-board__row.is-live:not([data-open]) .lead-board__ago { display: none; }
        .lead-board__row[data-open] :is(.lead-board__l1, .lead-board__l2) { flex-wrap: wrap; }
        .lead-board__row[data-open] .lead-board__step, .lead-board__row.is-plan .lead-board__l2 > span { white-space: normal; }
        .lead-board__row[data-open] .lead-board__title { white-space: normal; min-width: 5em; }
        .lead-board__row.is-live .lead-board__stat { font-size: 12.5px; }
        .lead-board__nowline .lead-board__intent--test { background: none; font-size: 13px; padding: 0; }
        .lead-board__expand { color: var(--superego-faint); flex: none; }
        @container (max-width: 495px) {
          .lead-board__age, .lead-board__totals, .lead-board__row.is-live:not([data-open]) .lead-board__l1 .lead-board__stat { display: none; }
          .lead-board__gate { max-width: 45%; }
        }
        .lead-board__row.is-ask .lead-board__title { font-weight: 500; }
        .lead-board__wavehead { font-size: var(--superego-text-xs); color: var(--superego-faint); padding: 8px 0 2px calc(var(--gutter) + 4px); border-top: 1px solid var(--superego-border); margin-top: 4px; }
        .lead-board__chip { flex: none; font-size: 11px; padding: 0 6px; border-radius: 4px; background: var(--superego-code-chip); color: var(--superego-muted); white-space: nowrap; line-height: 17px; }
        .lead-board__chip.is-ask { background: var(--ask-wash); color: var(--superego-status-blocked-text); }
        .lead-board__chip.is-error { color: var(--superego-status-error-text); }
        .lead-board__stall { display: inline-flex; align-items: center; gap: 3px; border: 0; font: inherit; font-size: 11px; line-height: 17px; cursor: pointer; }
        .lead-board__stall:hover, .lead-board__stall[data-popup-open] { background: color-mix(in srgb, var(--ask-wash), currentColor 10%); }
        .lead-board__chip.is-now { background: none; color: var(--superego-link); font-size: 14px; font-weight: 600; padding: 0; }
        .lead-board__sha { flex: none; font-family: var(--superego-mono); font-size: 11px; color: var(--superego-faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
        .lead-board__meta, .lead-board__ago, .lead-board__stat { color: var(--superego-faint); font-size: var(--superego-text-sm); white-space: nowrap; font-variant-numeric: tabular-nums; }
        .lead-board__l1 .lead-board__stat { flex: none; }
        .lead-board__decided { color: var(--superego-faint); }
        .lead-board__decided b { color: var(--superego-muted); font-weight: 500; }
        /* A lane's review: its name a link to its pane, how it stands after it; red where it needs work, green once it landed the lane. */
        .lead-board__review { gap: 6px; }
        .lead-board__review > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
        .lead-board__reviewname { color: var(--superego-text); font-weight: 500; text-decoration: none; flex: none; }
        a.lead-board__reviewname { color: var(--superego-link); }
        a.lead-board__reviewname:hover { text-decoration: underline; }
        .lead-board__review.is-problem > span:last-child { color: var(--superego-status-error-text); }
        .lead-board__review.is-landed > span:last-child { color: var(--superego-status-success); }
        .lead-board__review.is-unknown > span:last-child { font-style: italic; }
        .lead-board__push { display: block; max-width: 100%; padding: 0; border: 0; background: none; font: inherit; font-size: var(--superego-text-sm); color: var(--superego-muted); margin-top: 4px; text-align: left; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .lead-board__push:hover { color: var(--superego-text); }
        .lead-board__push.is-problem { color: var(--superego-status-error-text); white-space: normal; }
        .lead-board__rule { max-width: 60ch; margin-bottom: var(--superego-space-5); padding-bottom: var(--superego-space-4); border-bottom: 1px solid var(--superego-border); color: var(--superego-muted); cursor: default; }
        .lead-board__rule p { margin: 0 0 var(--superego-space-2); }
        .lead-board__grants { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; margin-bottom: var(--superego-space-2); }
        .lead-board__grants button { white-space: normal; text-align: left; max-width: 100%; overflow-wrap: anywhere; }
        .lead-board__granturl { color: var(--superego-muted); margin-left: 4px; }
        .lead-board__said { margin-top: 1px; font-size: var(--superego-text-sm); color: var(--superego-faint); min-width: 0; }
        .lead-board__chips { display: flex; flex-wrap: wrap; gap: 4px; margin: 3px 0 1px; cursor: pointer; width: fit-content; }
        .lead-board__row .lead-board__said { cursor: pointer; }
        .lead-board__pchip { display: inline-flex; align-items: center; gap: 4px; height: 18px; padding: 0 6px; border-radius: 5px; font-size: 11.5px; color: var(--superego-muted); background: var(--superego-hover); font-variant-numeric: tabular-nums; white-space: nowrap; }
        .lead-board__pchip .superego-status { font-size: 11px; }
        .lead-board__pchip.is-held .superego-status { color: var(--superego-status-success); }
        .lead-board__pchip.is-short, .lead-board__pchip.is-know { color: var(--superego-status-blocked-text); background: var(--ask-wash); }
        .lead-board__proof { display: flex; flex-direction: column; gap: 2px; padding-top: 6px; border-top: 1px solid var(--superego-border); }
        .lead-board__proofhead { font-weight: 600; font-size: var(--superego-text-sm); }
        .lead-board__proofhead span { font-weight: 400; color: var(--superego-faint); }
        .lead-board__check { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--superego-muted); }
        .lead-board__check .superego-status { flex: none; font-size: 12px; color: var(--superego-status-success); }
        .lead-board__check.is-short .superego-status { color: var(--superego-status-blocked); }
        .lead-board__check code { font: var(--superego-text-xs) var(--superego-mono); color: var(--superego-text); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .lead-board__check .lead-board__meta { margin-left: auto; flex: none; padding-left: 8px; }
        .lead-board__shots { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0 2px 18px; }
        .lead-board__shot { all: unset; width: 84px; height: 54px; border-radius: 5px; border: 1px solid var(--superego-border); overflow: hidden; display: grid; place-items: center; background: var(--superego-bg); font-size: 10.5px; color: var(--superego-faint); cursor: pointer; }
        .lead-board__shot:disabled { cursor: default; }
        .lead-board__shot img { width: 100%; height: 100%; object-fit: cover; object-position: top left; }
        .lead-board__shot.is-broken span { padding: 4px; text-align: center; color: var(--superego-status-error-text); overflow: hidden; }
        .lead-board__shots.is-asked { margin: 6px 0 2px; align-items: center; }
        .lead-board__shots.is-asked .lead-board__shot { width: 120px; height: 76px; }
        .lead-board__open { font-size: var(--superego-text-sm); }
        .lead-board__options.is-looks { flex-direction: row; flex-wrap: wrap; gap: 8px 12px; align-items: flex-start; }
        .lead-board__look { display: flex; flex-direction: column; gap: 3px; width: 148px; min-width: 0; }
        .lead-board__look .lead-board__shot.is-look, .lead-board__nolook { width: 148px; height: 94px; }
        .lead-board__nolook { border-radius: 5px; border: 1px dashed var(--superego-border); box-sizing: border-box; }
        .lead-board__options.is-looks .lead-board__look > button:not(.lead-board__shot) { margin: 0; max-width: 100%; }
        .lead-board__said .md { line-height: 1.45; }
        .lead-board__commits { padding-top: 2px; font-size: var(--superego-text-sm); }
        .lead-board__commits > div { display: flex; gap: 7px; align-items: center; color: var(--superego-muted); }
        .lead-board__now { position: relative; display: flex; align-items: center; height: 32px; padding-inline: var(--gutter) 10px; margin-top: 6px; }
        .lead-board__now::after { content: ''; flex: 1; margin-left: 6px; height: 1px; background: var(--superego-accent); opacity: .35; }
        .lead-board__metro[data-parallel] .lead-board__now { margin-bottom: 24px; }
        .lead-board__row[data-before-merge] { margin-bottom: 18px; }
        .lead-board__now .lead-board__dot { top: 9px; }
        .lead-board__doing.lead-board__nowline { margin: 0; padding-left: 10px; color: var(--superego-link); }
        .lead-board__now.is-idle .lead-board__step { font-family: inherit; font-size: var(--superego-text-sm); color: var(--superego-muted); }
        /* The last plan, in a line under Now (E1, C2): the one folded just now raised, and opening it again. */
        .lead-board__strip { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 10px; width: calc(100% - var(--gutter, 10px) + 10px); height: 36px; margin: 8px 0 0 calc(var(--gutter, 10px) - 10px); padding: 0 10px; border-radius: 8px; font-size: 13.5px; color: var(--superego-muted); }
        .lead-board__strip.is-open { background: var(--superego-hover); color: var(--superego-text); cursor: pointer; }
        .lead-board__strip.is-open:hover { background: var(--superego-selected); }
        .lead-board__striptitle { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
        .lead-board__strip:not(.is-open) .lead-board__striptitle { font-weight: 400; }
        .lead-board__stripwords { flex: none; color: var(--superego-muted); font-size: 12.5px; }

        .lead-board__doing { display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--superego-muted); font-size: var(--superego-text-sm); }
        .lead-board__doing.is-stalled .lead-board__step { color: var(--superego-status-blocked-text); }
        .lead-board__step { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--superego-mono); font-size: 12px; }
        /* What a lane is at: Test, Build, Install and Land calm, Push and Deploy a little louder (Metro's chip: 11px, 17px high). */
        .lead-board__intent { --intent: var(--superego-muted); flex: none; font-size: 11px; line-height: 17px; padding: 0 6px; border-radius: 4px; white-space: nowrap;
          color: color-mix(in oklab, var(--intent) 85%, var(--superego-text)); background: color-mix(in oklab, var(--intent) 12%, transparent); }
        .lead-board__intent--test, .lead-board__intent--build, .lead-board__intent--install { background: var(--superego-code-chip); color: var(--superego-muted); }
        .lead-board__intent--land { --intent: var(--superego-status-success); }
        .lead-board__intent--push { --intent: var(--superego-link); font-weight: 600; }
        .lead-board__intent--deploy { --intent: light-dark(#7c3aed, #a78bfa); font-weight: 600; background: color-mix(in oklab, var(--intent) 16%, transparent); }

        /* A question: its Markdown clamped (more opens it), then what it goes after and its buttons, in a line that wraps. */
        .lead-board__q { margin-top: 2px; min-width: 0; padding-right: 8px; }
        .lead-board__words { min-width: 0; max-width: 80ch; overflow-wrap: anywhere; }
        .lead-board__words .md { line-height: 1.45; }
        .lead-board__qfoot { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; margin-top: 3px; min-width: 0; }
        .lead-board__more { all: unset; flex: none; cursor: pointer; color: var(--superego-link); font-size: var(--superego-text-sm); user-select: none; }
        .lead-board__more:hover { text-decoration: underline; }
        .lead-board__number { all: unset; cursor: pointer; font: var(--superego-text-xs) var(--superego-mono); color: var(--superego-faint); }
        .lead-board__qfoot .lead-board__aside { min-width: 0; font-size: var(--superego-text-sm); overflow-wrap: anywhere; }
        .lead-board__context, .lead-board__mention { user-select: none; }
        .lead-board__options button.lead-board__other .lead-board__label { color: var(--superego-muted); }
        .lead-board__aside { color: var(--superego-faint); }
        .lead-board__about { flex: 1; min-width: 0; color: var(--superego-muted); font-size: var(--superego-text-sm); }
        /* Options: each its number, then its label (wrapping, never clipped) with its description under it, full width. */
        .lead-board__options { display: flex; flex-direction: column; gap: 1px; margin-top: 5px; min-width: 0; padding-right: 8px; }
        .lead-board__options.is-inline { flex-direction: row; flex-wrap: wrap; gap: 4px 12px; }
        .lead-board__options button:not(.lead-board__shot) { all: unset; box-sizing: border-box; display: flex; align-items: baseline; gap: 7px; padding: 2px 6px; margin: 0 0 0 -6px; border-radius: 6px; cursor: default; min-width: 0; max-width: calc(100% + 6px); }
        .lead-board__options button > kbd { flex: none; }
        .lead-board__option { flex: 0 1 auto; min-width: 0; max-width: 80ch; display: flex; flex-direction: column; overflow-wrap: anywhere; }
        .lead-board__options button:not(.lead-board__shot):hover { background: var(--superego-hover); }
        .lead-board__options button.is-picked { background: color-mix(in oklab, var(--superego-accent) 14%, transparent); }
        .lead-board__options button.is-picked kbd { background: var(--superego-accent); color: var(--superego-accent-text); }
        .lead-board__desc { color: var(--superego-muted); font-size: var(--superego-text-sm); line-height: 1.4; }
        .lead-board__sending { margin-top: 6px; font-size: var(--superego-text-sm); color: var(--superego-accent); display: flex; gap: 6px; align-items: center; }
        .lead-board__failed { margin-top: 6px; font-size: var(--superego-text-sm); color: var(--superego-status-error-text); }
        .lead-board__reply { margin-top: 6px; width: 100%; }
        .lead-board__row.is-answered { padding-left: 8px; opacity: .6; }
        .lead-board .superego-status.lead-board__answered { color: var(--superego-faint); }
        .lead-board__sechead { display: flex; align-items: center; gap: 8px; cursor: pointer; user-select: none; padding: 22px 0 8px; margin: 14px 10px 0; border-top: 1px solid var(--superego-border); border-radius: 0; }
        .lead-board__sectitle { flex: 1; color: var(--superego-muted); }
        .lead-board__chev { width: 12px; color: var(--superego-faint); font-size: var(--superego-text-sm); transition: transform .15s ease; }
        .lead-board__chev.is-open { transform: rotate(90deg); }
        .lead-board__held { display: inline-flex; align-items: center; gap: 5px; font-size: var(--superego-text-sm); color: var(--superego-link); white-space: nowrap; flex: none; }
        .lead-board__number:hover { color: var(--superego-text); }
        .lead-board__number:focus-visible { outline: 2px solid var(--superego-accent); }
        .lead-board__inlinebtn { all: unset; flex: none; font-size: 11.5px; padding: 1px 7px; border-radius: 5px; background: var(--superego-code-chip); color: var(--superego-muted); cursor: pointer; white-space: nowrap; }
        .lead-board__inlinebtn:hover { background: var(--superego-hover); color: var(--superego-text); }
        .lead-board__inlinebtn.is-primary { background: var(--superego-accent); color: var(--superego-accent-text); font-weight: 500; padding: 3px 10px; }
        .lead-board__inlinebtn.is-primary:hover { filter: brightness(1.06); }
        .lead-board__inspect { margin: 6px 0 2px; padding: 6px 8px; border-radius: var(--superego-radius); background: var(--superego-hover); font-size: var(--superego-text-sm); display: flex; flex-direction: column; gap: 6px; }
        .lead-board__paused { border: 1px solid color-mix(in oklab, var(--superego-status-blocked-text) 35%, var(--superego-border)); background: color-mix(in oklab, var(--superego-status-blocked-text) 8%, var(--superego-bg)); padding: 10px 12px; gap: 5px; }
        .lead-board__pausedhead { color: var(--superego-status-blocked-text); }
        .lead-board__pausedreason { color: var(--superego-text); font-weight: 500; }
        .lead-board__pausedmeta { color: var(--superego-muted); line-height: 1.4; }
        .lead-board__pausedactions { display: flex; align-items: center; gap: 8px; margin-top: 3px; }
        .lead-board__recovery button + button { margin-left: 6px; }
        .lead-board__heldhead { font-weight: 600; color: var(--superego-accent); margin-bottom: 2px; }
        .lead-board__files { display: flex; flex-direction: column; gap: 2px; }
        .lead-board__file { display: flex; justify-content: space-between; gap: 12px; color: var(--superego-muted); font-family: var(--superego-mono); font-size: var(--superego-text-sm); }
        .lead-board__help { position: absolute; inset: 0; z-index: 4; background: color-mix(in oklab, var(--superego-bg) 92%, transparent); backdrop-filter: blur(6px); padding: var(--superego-space-6); overflow: auto; }
        .lead-board__help td { padding: 4px 18px 4px 0; vertical-align: top; }
        .lead-board__help td:first-child { white-space: nowrap; display: flex; gap: 4px; }
        /* Maximized: a lane's live line beside its title, in a second column. */
        @container (min-width: 820px) {
          .lead-board__metro > .lead-board__row:not(.is-ask,.is-past,.is-plan) { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 16px; align-content: start; }
          .lead-board__metro > .lead-board__row:not(.is-ask,.is-past,.is-plan) > .lead-board__l1 { grid-column: 1; }
          .lead-board__metro > .lead-board__row:not(.is-ask,.is-past,.is-plan) > :not(.lead-board__l1):not(.lead-board__dot) { grid-column: 2; margin-top: 0; min-height: 20px; }
          .lead-board__metro > .lead-board__row:not(.is-ask,.is-past,.is-plan) > .lead-board__inspect, .lead-board__metro > .lead-board__row:not(.is-ask,.is-past,.is-plan) > .lead-board__commits { grid-column: 1 / -1; }
        }
      `
      superego.style(css + `
        .lead-working {
          display: flex; align-items: center; gap: 5px; padding: 4px 8px; border-radius: var(--superego-radius);
          appearance: none; border: 0; background: transparent; cursor: pointer;
          font: inherit; font-size: var(--superego-text-sm); color: var(--superego-muted);
        }
        .lead-working:hover { color: var(--superego-text); background: var(--superego-hover); }
        /* A board question in the lead's thread: its line about the board, and its row opened. */
        .lead-ask__also { color: var(--superego-muted); font-size: var(--superego-text-sm); }
        .lead-ask__board { color: var(--superego-link); text-decoration: none; cursor: pointer; }
        .lead-ask__board:hover { text-decoration: underline; }
        .lead-ask__failed { color: var(--superego-status-error-text); }
        .lead-ask { margin: var(--superego-space-2) 0; }
        .lead-ask__answer { color: var(--superego-muted); margin-top: var(--superego-space-1); }
        .lead-ask__note { color: var(--superego-muted); margin: var(--superego-space-2) 0; }
        .lead-ask__q { color: var(--superego-text); }
        /* The board closed, in the lead's thread: the plan it ended on, and Board to open it again. */
        .lead-receipt { display: flex; align-items: center; gap: 10px; font-size: 13.5px; }
        .lead-receipt__icon { flex: none; color: var(--superego-status-success); }
        .lead-receipt__title { font-weight: 500; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .lead-receipt__words { flex: 1; color: var(--superego-muted); font-size: 12.5px; white-space: nowrap; }
      `)
    },
  })
}

export default leadBoard()
