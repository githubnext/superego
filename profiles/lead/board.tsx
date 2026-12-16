// Lead's board, drawn as a git graph (Metro): one row per lane, keyboard-driven.
//
// From the top:
// - The plan (board_plan): its title and where it stands; then a line of what needs the user, each a jump to its row
//   (one folded past the last track opens them). The counts in the header are the graph's nodes', drawn or folded.
// - What the lead asks itself (its ask_user), then decisions on no lane of the plan (board_ask), as rows with their
//   options. A decision is one card: drawn here and at the end of the lead's thread (`useLeadCards`, beside the
//   conversation), answered in either; a lane's question (an ask, or a card that waits) answered here, the lane says so
//   ("Answered on the board"). The lead's cards about a lane (Proof: Land, Send back; Stalled: It's fine; Failed) on
//   its row, worked there.
// - The graph (graph.ts, its wires metro.ts): what landed on main (a wave all landed folds into one row: space opens
//   it), the Now line (what the lead itself is at: a check, a push), the lanes at work branching off it each on a track
//   of its own and merging back into what waits on them, then the plan below on main. A lane's question, a decision
//   about it or a gate's are drawn on its row with their options; an answered one under it. A lane's live line starts
//   with a badge for what it's at (Test, Push, Deploy…), then its tool call and any held note. A lane on another machine
//   is a row as any other, its machine's two letters in its colour after its title, its live line read there; one whose
//   machine can't be reached stays drawn, muted, saying since when; one done with work to land has Land (l).
// - Answered (folded): answered and closed decisions, until dismissed.
//
// Keys: j/k/↑/↓ move, ⏎ open the lane beside, read-only (⌘⏎ go to it), 1–9 answer (z takes it back for 3s), r answer in words,
// o show the question in its thread (Show context: the lane asking, the lane a decision is about, else its card in the
// lead's thread; selected in the window, scrolled there),
// n/N next/previous question, space fold a wave or the lanes past the last track, or open a lane (held note, report,
// files), c drop a held note, s stop a lane, a archive it, l land a lane on another machine, x dismiss a report or answered decision, X clear the board,
// ? these keys, esc back to the message box.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import {
  ArchiveIcon, ArrowElbowDownRightIcon, ChatTextIcon, ChatsIcon, DiffStat, defineUiExtension, factsOf, GitMergeIcon, Glyph, has, keyLabel,
  call, CaretDownIcon, DotsThreeIcon, IconButton, insertInComposer, Markdown, mentionRef, Menu, PaneAction, PaneHeader, PaneItem, PaneMessage, PaneNote, TextField, ThreadRef, TreeStructureIcon, useDispatch,
  Lightbox, Question as AskedQuestion, Tooltip, useImageSource, useAllThreads, useMachines, useMethod, useSelection, useThreadCards, useThreads, useValue, XIcon,
  ProjectSectionRow,
  type AnsweredFrom, type Block, type Card, type DeckCard, type ImageItem, type MachineEntry, type PaneProps, type ProjectSlotProps, type SlotProps, type ThreadInfo, type ToolCallProps, type ToolRow,
} from 'superego/ui'
import type { Worktree, WorktreeChanges } from 'superego'
import {
  about, BOARD, decisionAsk, describe, failedCard, LANES, laneParams, MENTION, PANE, proofCard, QUESTIONS, remoteKey, stalledCard, type Board, type Decision, type HeldNote, type Lane, type LaneActivity,
  type Landed, type LeadPaused, type Option, type Proof, type Question, type Report,
} from './shared.ts'
import { shortOf } from './proof.ts'
import { INTENT_LABEL, laneIntent, type LaneIntent, type ProcessLike } from './intent.ts'
import { graphOf, storedPlan, type LiveLane, type Mark, type Node, type Row } from './graph.ts'
import { MAIN_X, RING, wiresOf, type Placed } from './metro.ts'
import { LandOffer } from './landing.tsx'

/** How long a picked answer waits before it's sent, for `z` to take it back. */
const UNDO_MS = 3_000
/** Runs `send` once `ms` are up, unless the function it answers is called first (the answer taken back, or sent sooner). */
export type Later = (send: () => void, ms: number) => () => void
const later: Later = (send, ms) => {
  const t = setTimeout(send, ms)
  return () => clearTimeout(t)
}
/** The board's own: when a picked answer goes (`later`: a test's, to say when its time is up). */
export type BoardOptions = { later?: Later }

/** Format a verified vendor reset timestamp for display on the paused banner. */
function formatResetTime(resetsAt: number, now: number): string {
  const time = new Date(resetsAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const day = Math.abs(resetsAt - now) > 20 * 3600_000
    ? `${new Date(resetsAt).toLocaleDateString(undefined, { weekday: 'short' })} `
    : ''
  return resetsAt <= now ? `Reset time (${day}${time}) has passed.` : `Resets ${day}${time}.`
}

/** A stall in a word and how long: one tool call running all along (a long test or build, or one hung), or no progress at all. */
const stalledWords = (stall: Board['stalled'][string], now: number) => `${stall.activity ? 'running' : 'stalled'} ${ago(now - stall.since)}`
const ago = (ms: number) => ms < 60_000 ? 'now' : ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h ${Math.floor((ms % 3_600_000) / 60_000)}m`
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const firstLine = (text: string) => text.split('\n').find((l) => l.trim())?.trim() ?? ''
const working = (t: ThreadInfo) => t.status.state === 'working' || t.status.state === 'blocked'
const settled = (t: ThreadInfo) => t.status.state === 'idle' || t.status.state === 'done' || t.status.state === 'error'
const short = (sha: string) => sha.slice(0, 8)
/** When a scheduled lane is next checked: a time today, else a day and time. */
const clock = (at: number, now: number) => {
  const d = new Date(at)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return new Date(now).toDateString() === d.toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`
}
/** What a lane gone from the lanes is, in words. */
const PAST_WORDS = { landed: 'landed', done: 'done', dropped: 'archived, not merged', archived: 'archived' } as const
/** A list in words: "a, b and c". */
const listed = (names: string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

/**
 * A lane of the lead's, by its key (a thread here by its id; one on another machine by `remoteKey`): its thread's id
 * and title; `on`, its machine as this window has it, and `info`, its thread as the window sees it (neither, for a
 * machine this window doesn't reach or hasn't heard from); `remote`, where it runs when that's another machine.
 */
type Child = { key: string; id: string; title: string; on?: MachineEntry; info?: ThreadInfo; remote?: There }
/**
 * Another machine a lane runs on: its daemon id, its name and colour, and whether it's out of reach (`away`: from here
 * or from the lead's machine), since when the lead's machine found so (`since`).
 */
type There = { daemon: string; label: string; colour?: number; away: boolean; since?: number; archived?: true }

/**
 * What a row asks the user, if it does: a decision (board_ask), a lane's own question, or the lead's own (an ask of its
 * thread that isn't a decision: its ask_user).
 */
type Asking = { kind: 'decision'; decision: Decision } | { kind: 'question'; child: Child; ask: Waiting } | { kind: 'own'; ask: Waiting }

/** One row the cursor stops at, in the order drawn. */
type Item =
  | { key: string; kind: 'loose'; decision: Decision }
  | { key: string; kind: 'own'; ask: Waiting }
  | { key: string; kind: 'row'; row: Row }
  | { key: 'section:answered'; kind: 'section' }
  | { key: string; kind: 'answered'; decision: Decision }

/** Where the user answered a decision, after its answer: on its card in the lead's thread (the board's, said by nothing). */
const answeredWhere = (d: Decision) => d.answer?.by === 'user' && d.answer.on === 'thread' ? ' in the thread' : ''

/** The lead's own question answered on its board, as its thread says it ("Answered on the board: …"). */
const ONBOARD: AnsweredFrom = { where: 'on the board' }

/** What a lane waits on the user for, in a line: its card's title, else its question's first line. */
const lineOf = (ask: Waiting) => ask.line || firstLine(ask.question) || 'Waiting for your answer'

/** An answer picked and waiting to be sent: what it answers, in what words, when it goes. */
type Pending = { key: string; text: string; option?: number; until: number; send(): Promise<unknown> }

/**
 * A card that waits, as the board answers it: its title the question with its face's words before it, its options and
 * how they're answered. One without a reply refuses words, saying so.
 */
type Waiting = Pick<DeckCard, 'options' | 'pick'> & {
  id: string; at: number; line: string; question: string
  reply: { placeholder: string; send(text: string, from?: AnsweredFrom): Promise<unknown> }
}

/** A card that waits, as the board answers it. */
function waitingOf(card: DeckCard): Waiting {
  const words = card.face.flatMap((b) => b.type === 'markdown' ? [b.text] : []).join('\n\n')
  return {
    id: card.key, at: card.at, line: card.title, question: words ? `${words}\n\n${card.title}` : card.title,
    ...(card.options ? { options: card.options } : {}), ...(card.pick ? { pick: card.pick } : {}),
    reply: card.reply ?? { placeholder: 'Pick an answer', send: () => Promise.reject(new Error(`${card.kind} takes no answer in words: pick one`)) },
  }
}

/** What a thread waits on the user for: its cards that wait, oldest first (`not`: but those of that extension). */
function useWaiting(machine: string, thread: string, not?: string): readonly Waiting[] {
  const cards = useThreadCards(machine, thread)
  return useMemo(() => cards.filter((c) => c.waits && c.extension !== not).map(waitingOf), [cards, not])
}

/** What a lane waits on the user for (its oldest ask or card), on its machine, lifted to the board by its key: one of these per live lane. */
function Watch({ machine, child, lane, onChange }: { machine: MachineEntry; child: string; lane: string; onChange(lane: string, ask: Waiting | undefined): void }) {
  const [first] = useWaiting(machine.id, child)
  useEffect(() => { onChange(lane, first) }, [lane, first])
  useEffect(() => () => onChange(lane, undefined), [lane])
  return null
}

/** A name in two letters by the plain rule: a name of words their initials ("old box": "ob"), else its first two. */
function plainInitials(label: string): string {
  const words = label.split(/[\s._-]+/).filter(Boolean)
  return words.length > 1 ? words.slice(0, 2).map((w) => [...w][0]).join('') : [...label.trim()].slice(0, 2).join('')
}
/**
 * A machine's name in two letters, as the Projects sidebar's chips have it (its `initials`): where that's another of
 * `labels`' too, its first letter and the next one that differs from theirs ("workbox" and "workstation": "wb", "ws").
 */
export function initials(label: string, labels: readonly string[] = []): string {
  const plain = plainInitials(label)
  const lower = (s: string) => s.toLocaleLowerCase()
  const clash = labels.filter((other) => other !== label && lower(plainInitials(other)) === lower(plain))
  if (!clash.length) return plain
  const letters = (s: string) => [...lower(s).replace(/[\s._-]+/g, '')]
  const mine = [...label.replace(/[\s._-]+/g, '')]
  const own = letters(label)
  const theirs = clash.map(letters)
  const at = own.findIndex((c, i) => i > 0 && theirs.every((other) => other[i] !== c))
  return at < 0 ? plain : mine[0]! + mine[at]!
}

/** A lane's machine, after its title, as the Projects sidebar draws machines: two letters in its colour, its name the tooltip. */
function MachineChip({ there, labels }: { there: There; labels: readonly string[] }) {
  const style = there.colour ? { color: `var(--superego-machine-${there.colour})` } : undefined
  return (
    <Tooltip content={there.label} side="top">
      <span className="lead-board__machine" role="img" aria-label={there.label} data-machine={there.daemon} style={style}>{initials(there.label, labels)}</span>
    </Tooltip>
  )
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

/** The processes extension's live list of a thread's processes (and its folder's), scoped by the thread. */
const PROCESSES = 'processes.list'
type Process = ProcessLike & { by?: { thread?: string } }

/** What a lane is at, as a badge: Deploy, Push, Land, Test, Build, Install. */
const IntentBadge = ({ at, title }: { at: LaneIntent; title?: string }) => (
  <span className={`lead-board__intent lead-board__intent--${at.intent}`} title={title}>{INTENT_LABEL[at.intent]}</span>
)

/**
 * A lane's live line: a badge for what it's at, then the tool call it's in (else `otherwise`: its branch), then
 * `children` (a held note, how long). What it's at is its call's (worked out by the daemon from the call's whole
 * command), else a task of its own still running, as Processes lists them: live, so a long smoke run started as a
 * process shows Test all along, and not a moment after. `quiet`: drawn only for such a task (a lane that's done but for
 * one, the lead between checks).
 */
function Doing({ machine, lane, call, otherwise, prefix, className = '', quiet, children }: {
  machine: MachineEntry; lane: string; call?: LaneActivity; otherwise?: string; prefix?: string; className?: string; quiet?: boolean; children?: ReactNode
}) {
  const processes = useValue<Process[]>(machine, PROCESSES, { scope: lane })
  const at = laneIntent(call?.intent, (processes ?? []).filter((p) => p.by?.thread === lane))
  const task = at?.process
  if (quiet && !task) return null
  const text = call ? describe(call) : task ? `${task.name ?? task.command} running` : otherwise
  if (!at && !text && !children) return null
  return (
    <div className={`lead-board__doing ${className}`}>
      {at && <IntentBadge at={at} title={task ? `${task.name ? `${task.name}: ` : ''}${task.command}` : text} />}
      {text && <span className="lead-board__step" title={text}>{prefix}{text}</span>}
      {children}
    </div>
  )
}

/** What a branch changed: +/−, and how many files. */
const Changed = ({ changes }: { changes: WorktreeChanges }) => {
  const count = changes.files.length + (changes.more ?? 0)
  return <span className="lead-board__stat" title={changes.files.map((f) => `${f.path} +${f.added} −${f.removed}`).join('\n')}><DiffStat added={changes.added} removed={changes.removed} /> · {count} {count === 1 ? 'file' : 'files'}</span>
}

/**
 * How many things a report says are worth knowing: the items of a list under a line that says so ("Worth knowing",
 * "Some things you might not expect", "Caveats").
 */
export function toKnow(report: string | undefined): number {
  const lines = (report ?? '').split('\n')
  const at = lines.findIndex((l) => /^\W*(worth knowing|some things you might not expect|things to know|caveats?)\b/i.test(l.trim()))
  if (at < 0) return 0
  let n = 0
  for (const line of lines.slice(at + 1)) {
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) n++
    else if (line.trim() && n) break
  }
  return n
}

function ProofGap({ gaps }: { gaps: string[] }) {
  if (!gaps.length) return null
  return <span className="lead-board__gap" title={gaps.join('\n')} role="img" aria-label={gaps.join('; ')}>!</span>
}

/**
 * A lane's proof in a few chips: its checks (all holding up, or where they fall short), its shots, and what its report
 * says is worth knowing.
 */
function ProofChips({ proof, said, onClick }: { proof: Proof | undefined; said: string | undefined; onClick?: (e: MouseEvent) => void }) {
  const short = shortOf(proof)
  const know = toKnow(said)
  const checks = proof?.checks.length ?? 0
  if (!checks && !proof?.shots.length && !short.length && !know) return null
  return (
    <div className="lead-board__chips" onClick={onClick} title="Its report and proof (space)">
      {short.length ? <span className="lead-board__pchip is-short" title={short.join('\n')}><Glyph shape="question" />{short.length === 1 ? shortLine(short[0]!) : `${short.length} short of proof`}</span>
        : checks ? <span className="lead-board__pchip is-held" title={proof!.checks.map((c) => c.command).join('\n')}><Glyph shape="landed" />{checks === 1 ? '1 check' : `${checks} checks`}</span> : null}
      {proof?.shots.length ? <span className="lead-board__pchip">{proof.shots.length === 1 ? '1 shot' : `${proof.shots.length} shots`}</span> : null}
      {know ? <span className="lead-board__pchip is-know">{know} to know</span> : null}
    </div>
  )
}
/** A shortfall in a chip's few words: "smoke never ran", "typecheck stale", "tests failed", "no checks". */
const shortLine = (said: string) => {
  const command = /`([^`]+)`/.exec(said)?.[1]
  const name = command?.split(/\s+/).find((w, i, all) => i === all.length - 1 || !/^(pnpm|npm|yarn|bun|npx|node|run)$/.test(w)) ?? command
  if (/names (\S+), which it never ran/.test(said)) return `${/names (\S+),/.exec(said)![1]} never ran`
  if (!command) return /ran no checks/.test(said) ? 'no checks' : said
  if (/was piped/.test(said)) return `${name} unclear`
  return /failed/.test(said) ? `${name} failed` : `${name} ran before its last edit`
}

/**
 * A screenshot's thumbnail: a lane's proof shot, or what a decision is about. Read for `thread` (the lane's, the lead's)
 * from its machine (the window's images, the lightbox's too); a click opens the set it's in at it. One that can't be
 * read says so, and why on hover.
 */
function Shot({ machine, thread, image, open, className = '' }: { machine: MachineEntry; thread: string; image: ImageItem; open(): void; className?: string }) {
  const { src, problem } = useImageSource(machine, thread, image, true)
  useEffect(() => { if (problem) console.error(`lead board: reading the shot ${image.name} failed: ${problem}`) }, [image.name, problem])
  return (
    <button type="button" className={`lead-board__shot${problem ? ' is-broken' : ''} ${className}`} title={problem ? `${image.name}: ${problem}` : image.name} aria-label={`Open ${image.alt}`}
      onClick={(e) => { e.stopPropagation(); open() }}>
      {src ? <img src={src} alt={image.alt} /> : <span>{problem ? `Can't be read: ${problem}` : image.alt}</span>}
    </button>
  )
}

/** What a decision shows, as the lightbox goes through it: its screenshots, then each option's (captioned by it). */
export function decisionImages(d: Pick<Decision, 'images' | 'options'>): ImageItem[] {
  const named = (path: string, caption: string): ImageItem => ({ name: path, path, alt: path.split('/').at(-1) ?? path, caption })
  return [
    ...(d.images ?? []).map((path) => named(path, path)),
    ...d.options.flatMap((o, i) => o.image ? [named(o.image, `${i + 1}. ${o.label}`)] : []),
  ]
}

/**
 * A lane's proof whole: each check as it last ended, its shots, and where it falls short. Its shots open in the
 * lightbox, all of them to go through, read whole from the lane's machine; on one this window doesn't reach
 * (`machine` none), only named.
 */
function ProofBlock({ proof, machine, lane }: { proof: Proof; machine: MachineEntry | undefined; lane: string }) {
  const [shown, setShown] = useState<number>()
  const images = useMemo(() => proof.shots.map((path): ImageItem => ({ name: path, path, alt: path.split('/').at(-1) ?? path, caption: path })), [proof.shots])
  if (!proof.checks.length && !proof.shots.length && !proof.unrun?.length) return null
  return (
    <div className="lead-board__proof">
      <div className="lead-board__proofhead">Proof <span>· what it ran, read from its thread</span></div>
      {proof.checks.map((c) => (
        <div key={c.command} className={`lead-board__check${c.ok && !c.stale ? '' : ' is-short'}`} title={c.last}>
          <Glyph shape={c.ok ? (c.stale ? 'question' : 'landed') : 'error'} />
          <code>{c.command}</code>
          <span className="lead-board__meta">{!c.ok ? 'failed' : c.stale ? 'before its last edit' : 'passed'}</span>
        </div>
      ))}
      {proof.unrun?.map((name) => (
        <div key={name} className="lead-board__check is-short"><Glyph shape="question" /><code>{name}</code><span className="lead-board__meta">named in its report, never ran</span></div>
      ))}
      {images.length > 0 && (
        <div className="lead-board__shots">
          {images.map((image, i) => machine
            ? <Shot key={image.name} machine={machine} thread={lane} image={image} open={() => setShown(i)} />
            : <button key={image.name} type="button" className="lead-board__shot" title={`${image.name}: its machine can't be reached`} disabled><span>{image.alt}</span></button>)}
        </div>
      )}
      {machine && shown !== undefined && <Lightbox machine={machine} thread={lane} images={images} start={shown} onClose={() => setShown(undefined)} />}
    </div>
  )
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

/** A scheduled lane's mark: a clock (Glyph has none). */
const ClockMark = () => (
  <span className="superego-status lead-board__clock" aria-hidden>
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"><circle cx="8" cy="8" r="5.4" /><path d="M8 5.2V8l1.9 1.3" /></svg>
  </span>
)

/** A node's mark on its rail. */
function NodeMark({ mark, busy = false }: { mark: Mark | 'now' | 'more'; busy?: boolean }) {
  if (mark === 'scheduled') return <ClockMark />
  const shape = mark === 'now' ? (busy ? 'working' : 'done') : mark === 'asks' || mark === 'gate' ? 'question' : mark === 'ready' ? 'done'
    : mark === 'failed' ? 'error' : mark === 'dropped' || mark === 'archived' || mark === 'away' ? 'idle'
    : mark === 'done' || mark === 'decided' ? 'landed'
    : mark === 'planned' || mark === 'queued' || mark === 'more' ? 'queued' : mark
  return <Glyph shape={shape} className={`lead-board__mark--${mark}`} />
}

const KEYS: [string, string][] = [
  ['j k ↓ ↑', 'Move'],
  [keyLabel('enter'), `Open the thread beside, read-only (${keyLabel('mod+enter')} go to it)`],
  ['1–9', 'Answer the decision or question under the cursor'],
  ['z', 'Take back an answer before it’s sent'],
  ['r', 'Answer in words (as Other…, the number after the options)'],
  ['m', 'Mention the question in the message box, to talk it over in the thread'],
  ['o', 'Show the question in its thread: the lane asking, the lane a decision is about, else its card in the project’s conversation'],
  ['n N', 'Next and previous open question'],
  ['space', 'Open a landed wave or the lanes folded past the last track; inspect a lane (report, held note, files)'],
  ['c', 'Drop the held follow-up note on the selected lane'],
  ['l', 'Land a lane on another machine that’s done: its branch onto main here'],
  ['s', 'Stop a working or stalled lane'],
  ['i', 'Ignore a lane’s stall, until it stalls again'],
  ['a', 'Archive a finished lane'],
  ['d', 'Dismiss an answered decision or a landed report'],
  ['x', 'Clear landed: what landed, is done or was dropped, off the plan with its reports'],
  ['X', 'Clear everything: the plan, reports and answered decisions'],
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

/**
 * One of the lead's cards about a lane (`useLeadCards`: Proof, Stalled, Failed), on the lane's row: its kind, its
 * actions (but Open lane: its title opens it) and its reply, in a field of its own (⏎ sends, esc lets it go). What
 * it shows is the row's already (the report, its proof; the stall). A failure is said under it, and logged.
 */
function LaneCard({ card }: { card: DeckCard }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [replying, setReplying] = useState(false)
  const run = (work: () => Promise<unknown>) => {
    setBusy(true)
    return work().then(() => { setProblem(undefined); return true }, (error: Error) => {
      console.error(`lead: ${card.kind} card of ${card.title}:`, error)
      setProblem(error.message)
      return false
    }).finally(() => setBusy(false))
  }
  const { reply } = card
  return (
    <div className="lead-board__card" data-card={card.id} data-kind={card.kind} onClick={(e) => e.stopPropagation()}>
      <div className="lead-board__cardline">
        <span className="lead-board__cardkind" data-tone={card.tone}>{card.kind}</span>
        {(card.actions ?? []).filter((a) => a.id !== 'open').map((a) => (
          <button key={a.id} type="button" className={`lead-board__cardbtn${a.primary ? ' is-primary' : ''}`} data-action={a.id} disabled={busy}
            onClick={() => void run(a.run)}>{a.label}</button>
        ))}
        {reply && (
          <button type="button" className="lead-board__cardbtn" data-action="reply" disabled={busy} title={reply.placeholder}
            onClick={() => setReplying((r) => !r)}>{card.kind === 'Proof' ? 'Send back…' : 'Tell it…'}</button>
        )}
      </div>
      {reply && replying && (
        <TextField autoFocus className="lead-board__reply" placeholder={reply.placeholder} disabled={busy}
          onKeyDown={(e) => {
            e.stopPropagation()
            const field = e.currentTarget
            const words = field.value.trim()
            if (e.key === 'Escape') setReplying(false)
            if (e.key !== 'Enter' || !words) return
            void run(() => reply.send(words)).then((sent) => { if (sent) { field.value = ''; setReplying(false) } })
          }} />
      )}
      {problem && <div className="lead-board__failed superego-selectable">{problem}</div>}
    </div>
  )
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

function BoardPane({ machine, thread, later }: PaneProps & { later: Later }) {
  const dispatch = useDispatch()
  const { select } = useSelection()
  const { local, seen, machines } = useBoardThreads(machine, thread)
  const labels = useMemo(() => machines.map((m) => m.label), [machines])
  const mine = useValue<Board>(machine, BOARD, { scope: thread.id }) ?? undefined
  // Who asks and closes on the board: the project, by its name (the conversation is the project's).
  const project = thread.project.name
  const reports = mine?.reports ?? []
  const decisions = mine?.decisions ?? []
  // The plan read tolerantly, as the daemon reads it: one of a shape it doesn't know (an older daemon's) is none, said.
  const read = useMemo(() => storedPlan(mine?.plan), [mine?.plan])
  const plan = read.plan
  useEffect(() => { if (read.problem) console.warn(`lead: the board's plan can't be read (${read.problem}): showing none`) }, [read.problem])
  const held = mine?.held ?? {}
  const activity = mine?.activity ?? {}
  const queued = mine?.queued ?? []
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
    const at = (on: MachineEntry | undefined, daemon: string, label: string) => ({ daemon, label: on?.label ?? label, ...(on?.colour ? { colour: on.colour } : {}) })
    for (const { key, on, info } of [...seen].sort((a, b) => a.info.createdAt - b.info.createdAt)) {
      const daemon = on.machine!.id
      const since = unreachable[daemon]
      there.set(key, {
        key, id: info.id, title: info.title, on, info,
        remote: { ...at(on, daemon, on.label), away: on.state !== 'connected' || since !== undefined, ...(since !== undefined ? { since } : {}) },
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
        remote: { ...at(on, r.machine, r.label), away, ...(since !== undefined ? { since } : {}), ...(r.archived ? { archived: true } : {}) },
      })
    }
    return [...local.map((t): Child => ({ key: t.id, id: t.id, title: t.title, on: machine, info: t })), ...there.values()]
  }, [local, seen, data, machines, machine, unreachable])

  // What the lead's own thread waits on the user for besides its decisions (their cards are the decisions drawn here).
  const own = useWaiting(machine.id, thread.id, about.name)
  // Its decisions' cards: answered here by them, so the deck keeps how (History).
  const leadCards = useThreadCards(machine.id, thread.id)
  const decisionCard = (d: Decision) => leadCards.find((c) => c.extension === about.name && c.key === decisionAsk(d.id))
  // Its cards about each lane (Proof, Stalled, Failed), by the lane's key: drawn on its row, worked there.
  const cardsByLane = useMemo(() => {
    const by = new Map<string, DeckCard[]>()
    for (const card of leadCards) {
      if (card.extension !== about.name) continue
      const lane = [proofCard(''), stalledCard(''), failedCard('')].find((prefix) => card.key.startsWith(prefix))
      if (!lane) continue
      const key = card.key.slice(lane.length)
      by.set(key, [...by.get(key) ?? [], card])
    }
    return by
  }, [leadCards])
  /** A lane's cards on its row: none for a node that isn't a lane's. */
  const laneCards = (node: Node) => {
    const cards = node.thread ? cardsByLane.get(node.thread) : undefined
    return cards?.length ? cards.map((card) => <LaneCard key={card.id} card={card} />) : null
  }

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
  /** A decision's screenshots open in the lightbox: all of them, at the one clicked. */
  const [looking, setLooking] = useState<{ images: ImageItem[]; start: number }>()
  const root = useRef<HTMLDivElement>(null)
  const [list, setList] = useState<HTMLDivElement | null>(null)
  const svg = useRef<SVGSVGElement>(null)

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
    state: c.remote?.away || !c.info ? 'away' : waits[c.key] ? 'asks' : mine?.stalled[c.key] ? 'stalled' : c.info.status.state === 'error' ? 'failed' : working(c.info) ? 'working' : 'ready',
    work: lanes[c.key]?.work ?? reportOf.get(c.key)?.work ?? null,
    merged: lanes[c.key]?.merged ?? reportOf.get(c.key)?.merged ?? null,
  }))
  /** What a lane is doing (its tool call), and what its branch changed: the lead's tick's for a lane here, read there for one there. */
  const callOf = (c: Child) => c.remote ? lanes[c.key]?.remote?.activity : activity[c.key]
  const changesOf = (c: Child) => c.remote ? lanes[c.key]?.remote?.changes : mine?.changes[c.key]
  const moreOpen = folded['more'] === false
  const [hidePast, setHidePast] = useState(false)
  const input = { plan, known: mine?.known ?? {}, live, reports: reportsNow, queued, decisions }
  const graph = graphOf(input, { more: moreOpen, hidePast })
  const answered = decisions.filter((d) => d.answer)
  const answeredOpen = folded['section:answered'] === false

  const items: Item[] = [
    ...own.map((ask): Item => ({ key: `own:${ask.id}`, kind: 'own', ask })),
    ...graph.loose.map((decision): Item => ({ key: `decision:${decision.id}`, kind: 'loose', decision })),
    ...graph.rows.filter((r) => r.type !== 'now').map((row): Item => ({ key: row.key, kind: 'row', row })),
    ...(answered.length ? [{ key: 'section:answered', kind: 'section' } as const] : []),
    ...(answeredOpen ? answered.map((decision): Item => ({ key: `answered:${decision.id}`, kind: 'answered', decision })) : []),
  ]
  const nodeOf = (item: Item | undefined) => item?.kind === 'row' && item.row.type === 'node' ? item.row.node : undefined
  const childFor = (node: Node | undefined) => node?.thread ? childOf.get(node.thread) : undefined
  /** What the item asks the user, if anything: its lane's own question first, else the decision drawn on it. */
  const askingOf = (item: Item | undefined): Asking | undefined => {
    if (item?.kind === 'loose') return { kind: 'decision', decision: item.decision }
    if (item?.kind === 'own') return { kind: 'own', ask: item.ask }
    const node = nodeOf(item)
    const child = childFor(node)
    if (child && waits[child.key]) return { kind: 'question', child, ask: waits[child.key]! }
    return node?.decision ? { kind: 'decision', decision: node.decision } : undefined
  }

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
  /** A lane named in a decision: by its key, its id (one here), or its title. */
  const named = (name: string) => children.find((c) => c.key === name || same(c.title, name))
  const threadOf = (item: Item | undefined): string | undefined => {
    if (!item) return undefined
    if (item.kind === 'own') return thread.id
    if (item.kind === 'loose' || item.kind === 'answered') {
      const first = item.decision.about[0]
      return first && (named(first)?.key ?? reports.find((r) => r.id === first || same(r.title, first))?.id)
    }
    return nodeOf(item)?.thread
  }

  const answer = (item: Item, text: string, option?: number) => {
    const asking = askingOf(item)
    if (!asking) return
    let send: () => Promise<unknown>
    if (asking.kind === 'decision') {
      const card = decisionCard(asking.decision)
      send = () => card ? (option !== undefined && card.pick ? card.pick(option, ONBOARD) : card.reply!.send(text, ONBOARD))
        : dispatch('lead.decide', { id: thread.id, decision: asking.decision.id, text, on: 'board' }, on)
    } else if (asking.kind === 'own') {
      // The lead's own question: answered here, as on its card, its thread saying so.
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
    if (pending && pending.key !== item.key) flush(pending)
    setPending({ key: item.key, text, option, until: Date.now() + UNDO_MS, send })
    setCursor(item.key)
  }

  /**
   * Where a question on the board was asked, to show it in context: a lane's own question in that lane; a decision
   * about a lane that has a thread in that lane; else (a gate, a lane not started, nothing) in the lead's thread, at
   * its card (the lead's own question, an open decision), or where the lead asked it.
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
    if (!asking.decision.answer) return { machine: machine.id, thread: thread.id, ask: decisionAsk(asking.decision.id) }
    return { machine: machine.id, thread: thread.id, ...(asking.decision.call ? { call: asking.decision.call } : {}) }
  }
  /**
   * Mention a question in the lead's message box (`@decision:<id>`, `@lane-ask:<lane>`), given the keyboard: for the user
   * to talk it over in their own words; the lead reads what it asks, and closes it once settled.
   */
  const mention = (item: Item | undefined) => {
    const asking = askingOf(item)
    // The lead's own question is its to hear answered: answer it.
    if (!asking || asking.kind === 'own') return
    // A lane there's by its key (its machine's daemon id and its id): a name may have a slash in it, or be another's too.
    insertInComposer({ machine: machine.id, thread: thread.id }, asking.kind === 'question'
      ? mentionRef(MENTION.laneAsk, asking.child.key)
      : mentionRef(MENTION.decision, asking.decision.id))
  }
  /** Show a question in its thread (on its machine), selected in the window, scrolled to it. */
  const showContext = (item: Item | undefined) => {
    const at = contextOf(item)
    if (at) act('thread.select', at)
  }

  const optionsOf = (item: Item | undefined): readonly Option[] => {
    const asking = askingOf(item)
    return asking?.kind === 'decision' ? asking.decision.options : asking?.ask.options ?? []
  }

  const dismiss = (item: Item | undefined) => {
    const node = nodeOf(item)
    if (item?.kind === 'answered') act('lead.dismiss', { id: thread.id, decision: item.decision.id })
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

  const clearable = Boolean(plan) || decisions.some((d) => d.answer) || reports.some((r) => !children.some((c) => c.key === r.id && c.info && working(c.info)))
  /** Clear everything: the plan, settled reports and answered decisions. */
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

  /** Whether a lane is on another machine, done, with work there to land: Land lands it (lane_land's path). */
  const landable = (node: Node | undefined, child: Child | undefined) =>
    Boolean(node?.toLand && child?.remote && !child.remote.away && child.info && settled(child.info))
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

  /** Fold or unfold what folds (a landed wave, the lanes past the last track, Answered); else inspect the lane. */
  const toggle = (item: Item | undefined) => {
    if (!item) return
    setCursor(item.key)
    if (item.kind === 'section' || (item.kind === 'row' && item.row.type === 'more')) setFolded((f) => ({ ...f, [item.key]: !(f[item.key] ?? true) }))
    else setOpened((o) => ({ ...o, [item.key]: !o[item.key] }))
  }
  /** A click that opens (or closes) a lane's report and proof, as space does. */
  const inspect = (item: Item) => (e: MouseEvent) => { e.stopPropagation(); toggle(item) }
  const folds = (item: Item | undefined) => item?.kind === 'section' || (item?.kind === 'row' && (item.row.type === 'more' || item.row.type === 'wave'))

  const asks = (item: Item) => askingOf(item) !== undefined

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Not a key pressed in a portal (a lightbox, a menu) drawn from the board, nor in a field.
    if (!e.currentTarget.contains(e.target as globalThis.Node) || (e.target as HTMLElement).closest('input, textarea, [contenteditable]')) return
    const k = e.key
    const child = childFor(nodeOf(at))
    if (k === 'Enter' && !e.altKey && !e.ctrlKey) {
      const id = threadOf(at)
      if (folds(at)) toggle(at)
      else if (id) open(id, !e.metaKey)
    } else if (e.metaKey || e.ctrlKey || e.altKey) return
    else if (help && (k === 'Escape' || k === '?')) setHelp(false)
    else if (k === 'j' || k === 'ArrowDown' || k === 'k' || k === 'ArrowUp') {
      const i = items.indexOf(at!)
      const next = items[Math.max(0, Math.min(items.length - 1, i + (k === 'j' || k === 'ArrowDown' ? 1 : -1)))]
      if (next) setCursor(next.key)
    } else if (/^[1-9]$/.test(k)) {
      const options = optionsOf(at)
      const option = options[Number(k) - 1]
      if (option && at) answer(at, option.label, Number(k) - 1)
      // The number after the options: Other…, an answer in words.
      else if (at && asks(at) && Number(k) === options.length + 1) setReplying(at.key)
    } else if (k === 'z') { if (pending) setPending(undefined) }
    else if (k === 'r') { if (at && asks(at)) setReplying(at.key) }
    else if (k === 'o') showContext(at)
    else if (k === 'm') mention(at)
    else if (k === 'n' || k === 'N') {
      const asking = items.filter(asks)
      const i = items.indexOf(at!)
      const next = k === 'n' ? asking.find((o) => items.indexOf(o) > i) ?? asking[0] : asking.findLast((o) => items.indexOf(o) < i) ?? asking.at(-1)
      if (next) setCursor(next.key)
    } else if (k === ' ') toggle(at)
    else if (k === 'c') { if (child) dropNote(child.key) }
    else if (k === 'l') land(at)
    else if (k === 's') stopLane(child)
    else if (k === 'i' && child) quietStall(child.key)
    else if (k === 'X' || (k === 'x' && e.shiftKey)) clear()
    else if (k === 'x') clearLanded()
    else if (k === 'd') dismiss(at)
    else if (k === 'a') archive(child)
    else if (k === '?') setHelp(true)
    else if (k === 'Escape') {
      dispatch('focus.prompt', {}).catch((error: Error) => {
        console.error('lead: going back to the message box failed:', error)
        setTrouble(error.message)
      })
    }
    else return
    e.preventDefault()
  }

  // ── Drawing ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const ref = (aboutRef: string) => {
    const c = named(aboutRef)
    if (c) return c.on ? <ThreadRef key={aboutRef} machine={c.on.id} id={c.id} /> : <span key={aboutRef}>{c.title}</span>
    const t = reports.find((r) => r.id === aboutRef || same(r.title, aboutRef))
    return t ? <ThreadRef key={aboutRef} machine={machine.id} id={t.id} /> : <span key={aboutRef}>{aboutRef}</span>
  }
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
  /**
   * What a decision is about, to look at: its screenshots as thumbnails, each opening the lightbox among all its
   * images (its options' too), and a link to its pane (the mockup), opened beside the lead.
   */
  const lookOf = (d: Decision) => {
    const images = decisionImages(d)
    const shot = (path: string, className?: string) => {
      const i = images.findIndex((image) => image.path === path)
      return <Shot key={`${path}:${i}`} machine={machine} thread={thread.id} image={images[i]!} open={() => setLooking({ images, start: i })} {...(className ? { className } : {})} />
    }
    const opening = d.open
    return {
      shots: (d.images?.length || opening) ? (
        <div className="lead-board__shots is-decision">
          {d.images?.map((path) => shot(path))}
          {opening && (
            <button type="button" className="lead-board__inlinebtn lead-board__open" title={`Open ${opening.kind === 'browser' ? 'the page' : 'it'} beside the lead`}
              onClick={(e) => { e.stopPropagation(); act('pane.open', { thread: thread.id, kind: opening.kind, ...(opening.params ? { params: opening.params } : {}) }) }}>
              {opening.label} ↗
            </button>
          )}
        </div>
      ) : null,
      option: (i: number) => d.options[i]?.image ? shot(d.options[i]!.image!, 'is-look') : null,
    }
  }
  /** The question an item asks, its options, and what's being sent. */
  const question = (item: Item, asking: Asking, aside?: ReactNode) => {
    const options = asking.kind === 'decision' ? asking.decision.options : asking.ask.options ?? []
    const words = asking.kind === 'decision' ? asking.decision.question : asking.ask.question.trim() ? asking.ask.question : lineOf(asking.ask)
    const look = asking.kind === 'decision' ? lookOf(asking.decision) : undefined
    return <>
      <div className="lead-board__q">
        <Words text={words} open={Boolean(expanded[item.key])} toggle={() => { setCursor(item.key); setExpanded((x) => ({ ...x, [item.key]: !x[item.key] })) }}>
          {aside && <span className="lead-board__aside superego-selectable">{aside}</span>}
          <button type="button" className="lead-board__inlinebtn lead-board__context" title="Show it in its thread (o)"
            onClick={(e) => { e.stopPropagation(); setCursor(item.key); showContext(item) }}>Show context</button>
          {asking.kind !== 'own' && (
            <button type="button" className="lead-board__inlinebtn lead-board__mention" title="Talk it over in the thread: mention it in the message box (m)"
              onClick={(e) => { e.stopPropagation(); setCursor(item.key); mention(item) }}>Mention</button>
          )}
        </Words>
      </div>
      {look?.shots}
      <Options options={options} picked={pending?.key === item.key ? pending.option : undefined} pick={(i) => answer(item, options[i]!.label, i)}
        other={() => { setCursor(item.key); setReplying(item.key) }} {...(look ? { look: look.option } : {})} />
      {sending(item)}{reply(item)}
    </>
  }

  const pausedBanner = (paused: LeadPaused) => {
    const sourceChild = paused.source.role === 'lane' ? childOf.get(paused.source.thread) : undefined
    const where = paused.source.role === 'lane' ? `Hit in ${paused.source.title}.` : 'Hit in this thread.'
    const waitingParts = [
      queued.length ? `${queued.length} queued` : '',
      Object.keys(held).length ? `${Object.keys(held).length} held` : '',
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
          <button type="button" className="lead-board__inlinebtn is-primary" onClick={() => act('lead.resume', { id: thread.id })}>
            Resume
          </button>
          {sourceChild?.info && (
            <button type="button" className="lead-board__inlinebtn" onClick={() => open(paused.source.thread, true)}>
              Open lane
            </button>
          )}
        </div>
      </div>
    )
  }

  // Keep recovery above the graph: following Now scrolls past earlier rows and an orphan has no row.
  const recovery = new Set(Object.keys(mine?.unconfirmed ?? {}))
  for (const lane of Object.keys(held)) {
    const child = childOf.get(lane)
    if (!child?.info || child.info.archived || mine?.unavailable?.includes(lane)) recovery.add(lane)
  }
  const recoveryNote = (lane: string, note: HeldNote | undefined, unconfirmed: boolean) => {
    if (!note) return null
    const child = childOf.get(lane)
    const title = child ? `${child.title} (${child.id}${child.remote ? ` on ${child.remote.label}` : ''})` : lane
    const status = unconfirmed ? 'Delivery unconfirmed' : mine?.unconfirmed?.[lane] ? 'Next note' : 'Lane unavailable'
    return (
      <div className="lead-board__inspect lead-board__recovery" key={note.revision}>
        <strong>{status} · {title}</strong>
        <div className="superego-selectable" style={{ whiteSpace: 'pre-wrap' }}>{note.text}</div>
        {unconfirmed && <div>Check the lane transcript. Clearing won't resend this note.{held[lane] && ' The next note can then go.'}</div>}
        <div>
          {unconfirmed && child?.info && <button type="button" className="lead-board__inlinebtn" onClick={() => open(lane, true)}>Open lane</button>}
          <button type="button" className="lead-board__inlinebtn" onClick={() => act('lead.dropNote', { id: thread.id, lane, revision: note.revision, unconfirmed })}>
            {unconfirmed ? 'Clear unconfirmed note' : 'Drop held note'}
          </button>
        </div>
      </div>
    )
  }
  const heldBadge = (lane: string, note: HeldNote | undefined) => note && (
    <span className="lead-board__held" title={note.text}>
      {note.count === 1 ? '1 note held' : `${note.count} notes held`}
      <button type="button" className="lead-board__inlinebtn" onClick={(e) => { e.stopPropagation(); dropNote(lane) }} title="Drop held note (c)">Drop</button>
    </span>
  )

  const inspectBlock = (itemKey: string, note: HeldNote | undefined, changes: WorktreeChanges | undefined, said?: string, proven?: { proof: Proof; child: Child | undefined; lane: string | undefined }) => opened[itemKey] && (note || changes?.files.length || said || proven) && (
    <div className="lead-board__inspect superego-selectable">
      {said && <Markdown text={said} compact />}
      {proven && (
        <ProofBlock proof={proven.proof} machine={proven.child ? proven.child.on : machine} lane={proven.child?.id ?? proven.lane ?? ''} />
      )}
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

  const nowBusy = thread.status.state === 'working' || Boolean(mine?.own)
  const dot = (key: string, track: number, mark: Mark | 'now' | 'more') => {
    const r = mark === 'now' && !nowBusy ? RING.ready : RING[mark]
    return <span className="lead-board__dot" data-node={key} data-ring={r} style={{ left: col(track) - 7, '--r': `${r}px` } as CSSProperties}><NodeMark mark={mark} busy={mark === 'now' ? nowBusy : false} /></span>
  }
  /** Its title, a link to its thread (on its machine), and the machine's chip after it for a lane on another. */
  const titleOf = (node: Node) => {
    const there = childFor(node)?.remote
    const href = there ? `thread:${childFor(node)!.key}` : `thread:${node.thread}`
    const title = node.thread
      ? <a href={href} className={`lead-board__title is-link${node.missing ? ' is-missing' : ''}`} title={`${node.title} (${keyLabel('mod+click')}: go to it)`}
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); open(node.thread!, !(e.metaKey || e.ctrlKey)) }}>{node.title}</a>
      : <span className={`lead-board__title${node.missing ? ' is-missing' : ''}`} title={node.title}>{node.title}</span>
    return there ? <span className="lead-board__named">{title}<MachineChip there={there} labels={labels} /></span> : title
  }
  /** The last answered decision about a lane, in a line under it. */
  const decided = (node: Node) => node.decided?.answer && (
    <div className="lead-board__l2 lead-board__decided">
      <span>✓ {node.decided.answer.by === 'lead' ? 'Settled' : 'You decided'} <b>{node.decided.answer.text}</b>{answeredWhere(node.decided)} · {ago(now - node.decided.answer.at)}</span>
    </div>
  )
  /** What a planned lane still waits on, by name. */
  const waitsOn = (node: Node) => {
    const names = node.after.map((k) => graph.nodes.get(k)).filter((n): n is Node => n !== undefined && n.state !== 'landed' && n.state !== 'done').map((n) => n.title)
    return names.length ? `waits on ${listed(names.length > 3 ? [...names.slice(0, 3), `${names.length - 3} more`] : names)}` : undefined
  }

  // Main can use the whole width again once the last branch has merged into it.
  const lastTrack = graph.rows.findLast((r) => r.track > 0)
  const tracks = lastTrack?.track ?? 0
  // Keep the compact pitch for crowded boards. The label and lane titles clear the same outer rail.
  const pitch = tracks > 4 ? 13 : 16
  const col = (track: number) => MAIN_X + (track ? 16 + (track - 1) * pitch : 0)
  const merges = new Set(graph.edges.filter((e) => e.shape === 'merge').map((e) => e.to))
  const lastMerge = graph.rows.findLastIndex((r) => merges.has(r.key))
  const through = new Set(graph.rows.slice(graph.rows.findIndex((r) => r.type === 'now'), Math.max(0, lastMerge)).map((r) => r.key))
  const beforeMerge = tracks > 1 && merges.size ? lastTrack : undefined
  const rowOf = (item: Item, row: Row, className: string, inner: ReactNode, mark?: Mark | 'more') => (
    <div key={item.key} data-key={item.key} data-before-merge={row === beforeMerge || undefined} data-main={!row.track && !through.has(row.key) || undefined} data-open={opened[item.key] || undefined}
      className={`lead-board__row ${className}${item === at ? ' is-cursor' : ''}`}
      onClick={(e) => {
        // Not a click in a portal (a lightbox, a menu) drawn from it.
        if (!e.currentTarget.contains(e.target as globalThis.Node)) return
        if ((e.target as HTMLElement).closest('.lead-board__inspect, .superego-selectable, button, a')) return
        if (folds(item) || e.currentTarget.matches('.is-past, .is-plan, .is-live')) toggle(item)
        else setCursor(item.key)
      }}>
      {mark && dot(row.key, row.track, mark)}
      {inner}
    </div>
  )

  const renderNode = (item: Item, row: Extract<Row, { type: 'node' }>): ReactNode => {
    const { node } = row
    const child = childFor(node)
    const asking = askingOf(item)
    const note = child && !recovery.has(child.key) ? held[child.key] : undefined
    const changes = (child ? changesOf(child) : undefined) ?? node.report?.changes
    const problem = mine?.problems[node.ref] ?? (child?.remote ? lanes[child.key]?.remote?.problem : undefined)
    const past = node.state === 'landed' || node.state === 'done' || node.state === 'dropped' || node.state === 'archived'
    const quiet = node.state === 'planned' || node.state === 'queued' || node.state === 'scheduled' || (past && node.state !== 'landed')
    const cls = `${asking ? 'is-ask' : node.state === 'working' ? 'is-live' : past ? 'is-past' : quiet ? 'is-plan' : ''}`
    const extra = problem && <div className="lead-board__failed superego-selectable">{problem}</div>

    if (asking) {
      const chip = asking.kind !== 'decision' ? `asks · ${ago(now - asking.ask.at)}` : node.kind === 'gate' ? 'your OK' : `asks · ${ago(now - asking.decision.at)}`
      const aside = node.kind === 'gate' ? waitsOn(node)?.replace(/^waits on/, 'Goes after') : undefined
      return rowOf(item, row, cls, <>
        <div className="lead-board__l1">{titleOf(node)}{heldBadge(child?.key ?? '', note)}<span className="lead-board__chip is-ask">{chip}</span></div>
        {question(item, asking, aside && `${aside}.`)}
        {decided(node)}{extra}
        {inspectBlock(item.key, note, changes)}
      </>, node.mark)
    }
    if (node.state === 'working' || node.state === 'stalled') {
      const stall = mine?.stalled[node.ref]
      return rowOf(item, row, cls, <>
        <div className="lead-board__l1">
          {titleOf(node)}
          {stall && (
            <Menu.Root>
              <Menu.Trigger render={<button type="button" className="lead-board__chip is-ask lead-board__stall" onClick={(e) => e.stopPropagation()} />}>
                {stalledWords(stall, now)}<CaretDownIcon size={9} weight="bold" aria-hidden />
              </Menu.Trigger>
              <Menu.Popup>
                <Menu.Item onClick={() => quietStall(node.ref)}>Ignore</Menu.Item>
                <Menu.Item onClick={() => quietStall(node.ref, 15)}>Remind me in 15 min</Menu.Item>
                <Menu.Item onClick={() => quietStall(node.ref, 60)}>Remind me in 1 hour</Menu.Item>
              </Menu.Popup>
            </Menu.Root>
          )}
          {stall && <button type="button" className="lead-board__inlinebtn" onClick={(e) => { e.stopPropagation(); stopLane(child) }} title="Stop lane (s)">Stop</button>}
          {changes?.files.length ? <Changed changes={changes} /> : null}
          {!stall ? <CaretDownIcon className="lead-board__expand" style={{ rotate: opened[item.key] ? '0deg' : '-90deg' }} aria-hidden /> : null}
        </div>
        {child?.on && child.info && (
          <Doing machine={child.on} lane={child.id} call={stall?.activity ?? callOf(child)} prefix={stall ? 'in ' : undefined}
            otherwise={factsOf<Worktree>(child.info, 'worktrees')?.branch} className={`lead-board__l2${stall ? ' is-stalled' : ''}`}>
            {heldBadge(child.key, note)}
            <span className="lead-board__ago" title="Since its last step">{ago(now - (stall?.since ?? callOf(child)?.since ?? child.info.activeAt))}</span>
          </Doing>
        )}
        {laneCards(node)}
        {decided(node)}{extra}
        {inspectBlock(item.key, note, changes)}
      </>, node.mark)
    }
    if (node.state === 'failed') {
      return rowOf(item, row, cls, <>
        <div className="lead-board__l1">
          {titleOf(node)}<span className="lead-board__chip is-error">failed</span>
          <IconButton label="Archive" onClick={(e) => { e.stopPropagation(); archive(child) }}><ArchiveIcon /></IconButton>
          
        </div>
        {(child?.info?.status.msg || node.report?.answer) && <div className="lead-board__l2 superego-selectable">{firstLine(child?.info?.status.msg ?? node.report?.answer ?? '')}</div>}
        {laneCards(node)}
        {decided(node)}{extra}
      </>, node.mark)
    }
    if (node.state === 'away') {
      const there = child?.remote
      const since = there?.since ? ` since ${clock(there.since, now)}` : ''
      return rowOf(item, row, `${cls} is-away`, <>
        <div className="lead-board__l1">{titleOf(node)}{heldBadge(child?.key ?? '', note)}</div>
        <div className="lead-board__l2"><span>{there?.label ?? 'its machine'} · unreachable{since}</span></div>
        {decided(node)}{extra}
        {inspectBlock(item.key, note, changes)}
      </>, node.mark)
    }
    if (node.state === 'ready') {
      const said = child ? node.report?.answer ?? lanes[child.key]?.said ?? lanes[child.key]?.answer ?? undefined : undefined
      const proof = node.report?.proof ?? (child ? lanes[child.key]?.proof : undefined)
      // Its Proof card has Land: the row's own only without one.
      const toLand = landable(node, child) && !cardsByLane.get(node.thread ?? '')?.some((c) => c.key === proofCard(node.thread!))
      return rowOf(item, row, cls, <>
        <div className="lead-board__l1">
          {titleOf(node)}
          {toLand && (
            <button type="button" className="lead-board__inlinebtn lead-board__land" disabled={landing === item.key} title="Land its branch on main here (l)"
              onClick={(e) => { e.stopPropagation(); setCursor(item.key); land(item) }}>{landing === item.key ? 'Landing…' : 'Land'}</button>
          )}
          <IconButton label="Archive" onClick={(e) => { e.stopPropagation(); archive(child) }}><ArchiveIcon /></IconButton>
          
        </div>
        {child?.on && <Doing machine={child.on} lane={child.id} quiet className="lead-board__l2" />}
        <div className="lead-board__l2">
          <span>{toLand || node.toLand ? 'ready to land' : 'done'}{child?.info ? ` · ${ago(now - child.info.activeAt)}` : ''}{changes?.files.length ? <> · <Changed changes={changes} /></> : null}</span>
        </div>
        <ProofChips proof={proof} said={said} onClick={inspect(item)} />
        {sending(item)}
        {said && !opened[item.key] && <div className="lead-board__said superego-selectable" onClick={inspect(item)}><Markdown text={said} compact lines={1} /></div>}
        {laneCards(node)}
        {decided(node)}{extra}
        {inspectBlock(item.key, undefined, changes, said, proof ? { proof, child, lane: node.thread } : undefined)}
      </>, node.mark)
    }
    if (past) {
      const report = node.report
      const said = report?.answer ?? (child ? lanes[child.key]?.said : undefined)
      const proof = report?.proof ?? (child ? lanes[child.key]?.proof : undefined)
      const status = PAST_WORDS[node.state as keyof typeof PAST_WORDS]
      return rowOf(item, row, cls, <>
        <div className="lead-board__l1">
          {titleOf(node)}
          {(node.state === 'dropped' || node.state === 'archived') && <span className="lead-board__meta">{status}</span>}
          <ProofGap gaps={shortOf(proof)} />
          <span className="lead-board__totals">{changes?.files.length ? <DiffStat added={changes.added} removed={changes.removed} /> : null}</span>
          <span className="lead-board__age" title={status}>{report && ago(now - report.at)}</span>
        </div>
        {opened[item.key] && <>
          <div className="lead-board__l2">
            {status}{report && ` · ${ago(now - report.at)}`}
            {node.sha && <span className="lead-board__sha">{short(node.sha)}</span>}
            {changes?.files.length ? <Changed changes={changes} /> : null}
            {report && !child && <IconButton label="Dismiss" onClick={(e) => { e.stopPropagation(); dismiss(item) }}><XIcon /></IconButton>}
            {child?.info && settled(child.info) && <IconButton label="Archive" onClick={(e) => { e.stopPropagation(); archive(child) }}><ArchiveIcon /></IconButton>}
          </div>
          <ProofChips proof={proof} said={said} onClick={inspect(item)} />
        </>}
        {decided(node)}{extra}
        {inspectBlock(item.key, undefined, changes, said, proof ? { proof, child, lane: node.thread } : undefined)}
      </>, node.mark)
    }
    // Planned, queued or scheduled.
    const waiting = waitsOn(node)
    return rowOf(item, row, cls, <>
      <div className="lead-board__l1">
        {titleOf(node)}
        {node.state === 'queued' && <span className="lead-board__chip">queued</span>}
        {node.mark === 'gate' && <span className="lead-board__gate" title="Waiting on your OK"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3" /></svg>Will ask for your OK</span>}
        
      </div>
      {node.state === 'scheduled' ? (
        <div className="lead-board__l2"><ClockMark /><span>{[node.when, node.schedulesOff ? 'Schedules is off' : node.next === null ? 'paused' : node.next !== undefined ? `next check ${clock(node.next, now)}` : undefined].filter(Boolean).join(' · ')}</span></div>
      ) : waiting && opened[item.key] ? <div className="lead-board__l2"><span>{waiting}</span></div> : null}
      {decided(node)}{extra}
    </>, node.mark)
  }

  const renderItem = (item: Item): ReactNode => {
    if (item.kind === 'own') {
      return (
        <div key={item.key} data-key={item.key} className={`lead-board__row is-ask is-loose${item === at ? ' is-cursor' : ''}`} onClick={() => setCursor(item.key)}>
          <div className="lead-board__l1"><Glyph shape="question" /><span className="lead-board__about">{project} asks</span><span className="lead-board__chip is-ask">{ago(now - item.ask.at)}</span></div>
          {question(item, { kind: 'own', ask: item.ask })}
        </div>
      )
    }
    if (item.kind === 'loose') {
      const d = item.decision
      return (
        <div key={item.key} data-key={item.key} className={`lead-board__row is-ask is-loose${item === at ? ' is-cursor' : ''}`} onClick={() => setCursor(item.key)}>
          <div className="lead-board__l1"><Glyph shape="question" /><span className="lead-board__about">{d.about.length ? <>{project}, about {d.about.map((a, i) => <span key={a}>{i ? ', ' : ''}{ref(a)}</span>)}</> : `${project} asks`}</span><span className="lead-board__chip is-ask">{ago(now - d.at)}</span></div>
          {question(item, { kind: 'decision', decision: d })}
        </div>
      )
    }
    if (item.kind === 'section') {
      return (
        <div key={item.key} data-key={item.key} className={`lead-board__row lead-board__sechead${item === at ? ' is-cursor' : ''}`} onClick={() => toggle(item)}>
          <span className={`lead-board__chev${answeredOpen ? ' is-open' : ''}`}>▸</span>
          <span className="lead-board__sectitle">Answered</span>
          <span className="lead-board__meta">{answered.length}</span>
        </div>
      )
    }
    if (item.kind === 'answered') {
      const d = item.decision
      return (
        <div key={item.key} data-key={item.key} className={`lead-board__row is-answered${item === at ? ' is-cursor' : ''}`} onClick={() => setCursor(item.key)}>
          <div className="lead-board__l1"><Glyph shape="landed" className="lead-board__answered" /><span className="lead-board__title">{d.question}</span>
            <IconButton label="Dismiss" onClick={(e) => { e.stopPropagation(); act('lead.dismiss', { id: thread.id, decision: d.id }) }}><XIcon /></IconButton></div>
          <div className="lead-board__l2">→ {d.answer!.text}{d.answer!.by === 'lead' ? ` (closed in ${project})` : answeredWhere(d)} · {ago(now - d.answer!.at)}</div>
        </div>
      )
    }
    const { row } = item
    if (row.type === 'node') return renderNode(item, row)
    if (row.type === 'wave') {
      const shas = row.nodes.map((n) => n.sha).filter((s): s is string => Boolean(s))
      const open = opened[item.key]
      return rowOf(item, row, 'is-past', <>
        <div className="lead-board__l1">
          <span className="lead-board__title">{row.title ?? `Wave ${row.wave + 1}`} · {listed((['landed', 'done'] as const).flatMap((state) => {
            const n = row.nodes.filter((node) => node.state === state).length
            return n ? [`${n} ${state}`] : []
          }))}</span>
          <ProofGap gaps={row.nodes.flatMap((n) => shortOf(n.report?.proof).map((gap) => `${n.title}: ${gap}`))} />
          {shas.length > 0 && <span className="lead-board__sha">{shas.map(short).join(' ')}</span>}
          
        </div>
        {open && (
          <div className="lead-board__commits">
            {row.nodes.map((n) => (
              <div key={n.key}><Glyph shape="landed" className={`lead-board__mark--${n.state}`} />{titleOf(n)}<ProofGap gaps={shortOf(n.report?.proof)} />{n.sha && <span className="lead-board__sha">{short(n.sha)}</span>}{n.report?.changes && <Changed changes={n.report.changes} />}</div>
            ))}
          </div>
        )}
      </>, 'landed')
    }
    if (row.type === 'more') {
      return rowOf(item, row, 'is-plan', <>
        <div className="lead-board__l1">
          <span className="lead-board__title">{moreOpen ? `${row.nodes.length} more` : `+${row.nodes.length} more`}{row.wave !== undefined ? ` in wave ${row.wave + 1}` : ''}</span>
          <span className="lead-board__meta">{moreOpen ? 'space folds them' : 'space shows them'}</span>
          
        </div>
      </>, 'more')
    }
    return null
  }

  // The counts, from every node, drawn or folded away: what needs the user (asking, stalled, failed, and decisions about
  // no lane), what runs (not what waits on the user), what's left to land (work not merged), what's queued.
  const nodes = [...graph.nodes.values()]
  const placed = new Set(nodes.flatMap((n) => n.decision ? [n.decision.id] : []))
  type Need = { key: string; node?: Node; decision?: Decision }
  const needs: Need[] = [
    ...own.map((ask) => ({ key: `own:${ask.id}` })),
    ...graph.loose.filter((d) => !placed.has(d.id)).map((decision) => ({ key: `decision:${decision.id}`, decision })),
    ...nodes.filter((n) => n.mark === 'asks').map((node) => ({ key: node.key, node })),
  ]
  const stalls: Need[] = nodes.filter((n) => n.state === 'stalled' || n.state === 'failed').map((node) => ({ key: node.key, node }))
  const runningCount = nodes.filter((n) => n.state === 'working').length
  const toLand = nodes.filter((n) => n.toLand).length
  const queuedCount = nodes.filter((n) => n.state === 'queued').length
  const needing = needs.length + stalls.length
  const watches = children.map((c) => c.on && c.info && !c.remote?.away && <Watch key={c.key} machine={c.on} child={c.id} lane={c.key} onChange={onWait} />)
  const drawn = Boolean(plan || graph.rows.length > 1 || graph.loose.length || own.length || answered.length)
  if (!drawn) return <>{watches}<PaneMessage>No lanes yet.</PaneMessage></>

  /** What needs the user, in a line: each a jump to its row (opening the lanes folded past the last track for one there). */
  const needsLine = [...needs, ...stalls].map(({ key, node }) => {
    const words = !node ? `${project} asks`
      : node.mark === 'asks' ? `${node.title}${node.kind === 'gate' ? ': your OK' : ' asks'}`
      : node.state === 'failed' ? `${node.title} failed`
      : `${node.title} ${mine?.stalled[node.ref]?.activity ? 'running long' : 'stalled'}`
    const jump = () => {
      if (!items.some((i) => i.key === key)) setFolded((f) => ({ ...f, more: false }))
      setCursor(key)
      root.current?.focus()
    }
    return <button key={key} type="button" onClick={jump}><NodeMark mark={node?.mark ?? 'asks'} /><span>{words}</span></button>
  })

  const clearMenu = <>
    <Menu.Item disabled={!landedNodes.length} onClick={clearLanded} title="Remove completed lanes and their reports (x)">Clear landed</Menu.Item>
    <Menu.Item disabled={!clearable} onClick={clear} title="The plan, reports and answered decisions (X)">Clear everything</Menu.Item>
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
      <PaneHeader>
        <PaneNote>
          {mine?.paused ? <span className="lead-board__needing">Paused</span> : null}
          {mine?.paused ? ' · ' : ''}
          {needing ? <span className="lead-board__needing">{needing} need{needing === 1 ? 's' : ''} you</span> : null}
          {needing ? ' · ' : ''}{runningCount} running{toLand ? ` · ${toLand} to land` : ''}{queuedCount ? ` · ${queuedCount} queued` : ''}
        </PaneNote>
        {!following && <PaneAction label="Back to Now" onClick={() => { follow(true); root.current?.focus() }} />}
        {graph.hasHistory && <PaneAction label={hidePast ? 'Show completed' : 'Hide completed'} onClick={() => setHidePast(!hidePast)} />}
        <PaneItem label="More" icon={DotsThreeIcon} menu={clearMenu}>
          <Menu.Root>
            <Menu.Trigger render={<IconButton label="More" className="lead-board__more" />}><DotsThreeIcon size={16} weight="bold" aria-hidden /></Menu.Trigger>
            <Menu.Popup>{clearMenu}</Menu.Popup>
          </Menu.Root>
        </PaneItem>
      </PaneHeader>
      <div className="lead-board__overview">
        {trouble && <div className="lead-board__failed superego-selectable">{trouble}</div>}
        {mine?.failing && <div className="lead-board__failed superego-selectable">{mine.failing}</div>}
        {mine?.paused && pausedBanner(mine.paused)}
        {[...recovery].flatMap(lane => [recoveryNote(lane, mine?.unconfirmed?.[lane], true), recoveryNote(lane, held[lane], false)])}
        {plan && (plan.title || plan.summary) && (
          <div className="lead-board__plan">
            {plan.title && <div className="lead-board__programme">{plan.title}</div>}
            {plan.summary && <div className="lead-board__summary superego-selectable">{plan.summary}</div>}
          </div>
        )}
        {needsLine.length > 0 && <div className="lead-board__needs">{needsLine}{needs.length > 1 && <span className="lead-board__hint">n jumps to the next</span>}</div>}
      </div>
      <div className="lead-board__body" ref={body}>
        {items.filter((i) => i.kind === 'own' || i.kind === 'loose').map(renderItem)}
        <div className="lead-board__metro" data-parallel={tracks > 1 || undefined} ref={setList} style={{ '--gutter': `${col(tracks) + 20}px` } as CSSProperties}>
          <svg ref={svg} className="lead-board__wires" aria-hidden />
          {graph.rows.map((row) => {
            if (row.type === 'now') {
              return (
                <div key="now" className="lead-board__now">
                  {dot('now', nowRow.track, 'now')}
                  <span className="lead-board__chip is-now">Now</span>
                  <Doing machine={machine} lane={thread.id} call={mine?.own} className="lead-board__nowline" />
                </div>
              )
            }
            const item = items.find((i) => i.key === row.key)
            if (!item) return null
            const head = waveHeads.get(row.key)
            return head === undefined ? renderItem(item) : <Fragment key={row.key}><div className="lead-board__wavehead">{head}</div>{renderItem(item)}</Fragment>
          })}
        </div>
        {items.filter((i) => i.kind === 'section' || i.kind === 'answered').map(renderItem)}
      </div>
      {looking && <Lightbox machine={machine} thread={thread.id} images={looking.images} start={looking.start} onClose={() => setLooking(undefined)} />}
      {help && (
        <div className="lead-board__help" onClick={() => setHelp(false)}>
          <table><tbody>{KEYS.map(([keys, what]) => <tr key={keys}><td>{keys.split(' ').map((k) => <kbd key={k}>{k}</kbd>)}</td><td>{what}</td></tr>)}</tbody></table>
        </div>
      )}
    </div>
  )
}

// ── A decision in the lead's thread ─────────────────────────────────────────────────────────────────────────────────
/**
 * A question's parts as an ask's card draws them: what leads up to it, then the question itself, its last paragraph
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

/** A Markdown line as plain words: a card's title. */
const plain = (text: string) => firstLine(text).replace(/\*\*|__|`/g, '').replace(/^#+\s*/, '').trim()
/** A check as a Proof card says how it last ended. */
const checkResult = (c: Proof['checks'][number]) => !c.ok ? 'failed' : c.unknown ? 'unclear' : c.stale ? 'before its last edit' : 'passed'

/**
 * A lane's report as its Proof card shows it: what it said (Markdown), where its proof falls short, its checks and how
 * each last ended, and its screenshots (those it took here, by their whole path; others named).
 */
export function proofFace(report: Report, here: boolean): Block[] {
  const proof = report.proof
  const short = shortOf(proof)
  const shots = proof?.shots ?? []
  const shown = here ? shots.filter((path) => path.startsWith('/')) : []
  const named = shots.filter((path) => !shown.includes(path))
  const checks = [
    ...(proof?.checks ?? []).map((c) => [c.command, checkResult(c)]),
    ...(proof?.unrun ?? []).map((name) => [name, 'named in its report, never ran']),
  ]
  return [
    { type: 'markdown', text: report.answer.trim() || '_It said nothing._' },
    ...(short.length ? [{ type: 'callout', tone: 'warn', title: 'Short of proof', text: short.join('\n\n') } satisfies Block] : []),
    ...(checks.length ? [{ type: 'table', columns: ['Check', 'Result'], rows: checks } satisfies Block] : []),
    ...shown.map((path): Block => ({ type: 'image', src: path, alt: path.split('/').at(-1) ?? path })),
    ...(named.length ? [{ type: 'markdown', text: `Screenshots: ${named.map((path) => `\`${path}\``).join(', ')}` } satisfies Block] : []),
  ]
}

/**
 * What a decision is about, on its card: its screenshots side by side, then its options' (each captioned with its
 * number and label), each opening the lightbox among them all; then the link to its pane (the mockup).
 */
function lookFace(d: Decision): Block[] {
  const image = (src: string, caption?: string): Block => ({ type: 'image', src, alt: src.split('/').at(-1) ?? src, ...(caption ? { caption } : {}) })
  const looks = d.options.flatMap((o, i) => o.image ? [image(o.image, `${i + 1}. ${o.label}`)] : [])
  return [
    ...(d.images?.length ? [{ type: 'row', blocks: d.images.map((path) => image(path)) } satisfies Block] : []),
    ...(looks.length ? [{ type: 'row', blocks: looks } satisfies Block] : []),
    ...(d.open ? [{ type: 'open', label: d.open.label, kind: d.open.kind, ...(d.open.params ? { params: d.open.params } : {}) } satisfies Block] : []),
  ]
}

/**
 * The lead's cards (`superego.cards`), each worked by the lead's own actions on its machine (so from any window, the
 * phone, the project's deck):
 * - Its open decisions (board_ask): a card each at the end of its thread, `aside` (the message box stays the lead's),
 *   saying it's on the board too. The same decision the board draws: answered on either, it's gone from both, and the lead told once.
 * - About a lane, drawn on its row of the board (`LaneCard`) and on the deck, not in the thread (they don't wait):
 * - A lane's report, with work not landed: Proof, Land (`lead.land`, lane_land's path; a failure said on the card), and
 *   a reply that sends it back with the user's words (`lead.sendBack`). Its version is the report's: a new one when the
 *   lane reports again. Gone once its branch is merged, while the lane works again, or as it's archived.
 * - A lane stalled or failed: Stalled (It's fine, `lead.quietStall`) or Failed, Open, a reply to the lane.
 */
function useLeadCards({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }): Card[] | undefined {
  const board = useValue<Board>(machine, BOARD, { scope: thread.id })
  const dispatch = useDispatch()
  const machines = useMachines()
  const threads = useThreads(machine.id)
  return useMemo(() => {
    if (!board) return undefined
    const on = { machine: machine.id }
    const lead = (action: string, params: Record<string, unknown>) => dispatch(action, { id: thread.id, ...params }, on)
    /** A lane's thread here, as the window has it: none for one there, or one it doesn't list. */
    const local = (key: string) => threads?.find((t) => t.id === key)
    const open = (key: string): Card['actions'] & {} => [{
      id: 'open', label: 'Open lane',
      run: async () => {
        const { lane, there } = laneParams(key)
        const where = there ? machines.find((m) => m.machine?.id === there) : machine
        if (!where) throw new Error("Its machine isn't reached from this window")
        await dispatch('thread.select', { machine: where.id, thread: lane }, on)
      },
    }]
    const sendBack = (key: string, card: 'proof' | 'stalled' | 'failed', placeholder: string): NonNullable<Card['reply']> =>
      ({ placeholder, send: (text) => lead('lead.sendBack', { ...laneParams(key), text, card }) })

    const decisions = board.decisions.filter((d) => !d.answer).map((d): Card => {
      // On its card, `on` the thread; from elsewhere (the board, a deck), the board's.
      const decide = (text: string, from?: AnsweredFrom) => lead('lead.decide', { decision: d.id, text, on: from ? 'board' : 'thread' })
      const { context, question } = partsOf(d.question)
      return {
        key: decisionAsk(d.id), version: String(d.at), at: d.at, kind: 'Decision', tone: 'decision', waits: true, aside: true,
        title: plain(question || d.question),
        face: [
          ...(context ? [{ type: 'markdown', text: context } satisfies Block] : []),
          ...lookFace(d),
          { type: 'markdown', text: `On [the board](pane:${PANE}) too: answered on either.` },
        ],
        options: d.options,
        pick: (index, from) => decide(d.options[index]!.label, from),
        reply: { placeholder: 'Or answer in your own words…', send: (text, from) => decide(text, from) },
      }
    })

    const proofs = [...board.reports, ...board.remoteReports ?? []].filter((r) => {
      if (r.outcome !== 'done' || !r.work || r.merged) return false
      const lane = local(r.id)
      // A lane here: while it's at work again (sent back), or archived, it has nothing to land now.
      return r.id.includes('/') || (lane !== undefined && !lane.archived && (lane.status.state === 'idle' || lane.status.state === 'done'))
    }).map((r): Card => ({
      key: proofCard(r.id), version: String(r.at), at: r.at, kind: 'Proof', tone: 'proof', title: r.title,
      face: proofFace(r, !r.id.includes('/')),
      actions: [{
        id: 'land', label: 'Land', primary: true, ends: true,
        run: async () => {
          const landed = await lead('lead.land', { ...laneParams(r.id), on: 'card' }) as Landed
          // Not landed (sent back to rebase, or refused): said on the card, which stays.
          if (!landed.landed) throw new Error(landed.text)
        },
      }, ...open(r.id)],
      reply: sendBack(r.id, 'proof', 'Send it back with what to do…'),
    }))

    const now = Date.now()
    const stalls = Object.entries(board.stalled).map(([key, stall]): Card => ({
      key: stalledCard(key), version: String(stall.since), at: stall.since, kind: 'Stalled', tone: 'problem',
      title: stall.title ?? local(key)?.title ?? key,
      face: [{
        type: 'markdown',
        text: stall.activity ? `In \`${describe(stall.activity)}\` for ${ago(now - stall.since)}, with no other progress.` : `No progress for ${ago(now - stall.since)}.`,
      }],
      actions: [...open(key), { id: 'fine', label: 'It’s fine', ends: true, run: () => lead('lead.quietStall', { lane: key, on: 'card' }) }],
      reply: sendBack(key, 'stalled', 'Tell the lane…'),
    }))

    const failures = Object.entries(board.failed ?? {}).map(([key, failed]): Card => ({
      key: failedCard(key), version: String(failed.since), at: failed.since, kind: 'Failed', tone: 'problem', title: failed.title,
      face: [{ type: 'markdown', text: failed.msg?.trim() || 'Its last run failed.' }],
      actions: open(key),
      reply: sendBack(key, 'failed', 'Tell the lane what to do…'),
    }))
    return [...decisions, ...proofs, ...stalls, ...failures]
  }, [board, dispatch, machine, machines, thread.id, threads])
}

/** The decision a board_ask call put on the board, as kept: none once it's dismissed or cleared. */
function useDecisionOf(machine: MachineEntry, thread: ThreadInfo, call: string): Decision | undefined {
  return useValue<Board>(machine, BOARD, { scope: thread.id })?.decisions.find((d) => d.call === call)
}

/**
 * A board_ask call in the lead's thread, never folded away (as the agent's questions aren't): while it's open, a line
 * saying so (it's asked on the board, and on its card at the thread's end); answered, the decision as it was asked, the
 * option picked marked, and where: "Answered on the board: Hold" (the board a link), "Answered here", "Closed in
 * Ledger" (the project's name); off the board (dismissed, cleared), as it was asked.
 */
function DecisionAsked({ machine, thread, call, result }: ToolCallProps) {
  const d = useDecisionOf(machine, thread, call.id)
  const { question, options } = askedOf(call.arguments)
  const line = firstLine(partsOf(question).question || question).replace(/\*\*|__|`/g, '')
  if (!result || result.isError) return <div className="lead-ask__note"><span className="lead-ask__q">? {line}</span> {result ? firstLine(result.text) : 'asking…'}</div>
  if (d && !d.answer) return <div className="lead-ask__note"><span className="lead-ask__q">? {line}</span> open, on <BoardLink machine={machine} thread={thread} /> and its card below</div>
  const answer = d?.answer
  const picked = answer ? options.findIndex((o) => o.label === answer.text) : -1
  return (
    <section className="lead-ask">
      <AskedQuestion {...partsOf(question)} options={options} {...(picked >= 0 ? { picked } : {})}>
        <div className="lead-ask__answer">
          {!answer ? 'Off the board'
            : answer.by === 'lead' ? <>Closed in {thread.project.name}: {answer.text}</>
            : answer.on === 'thread' ? <>Answered here: {answer.text}</>
            : <>Answered on <BoardLink machine={machine} thread={thread} />: {answer.text}</>}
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
  const board = useValue<Board>(machine, BOARD, { scope: thread.id })
  const threads = useThreads(machine.id)
  if (!board) return null
  const lanes = (threads ?? []).filter((t) => t.parent === thread.id)
  const needs = board.decisions.filter((d) => !d.answer).length + lanes.filter((t) => t.status.state === 'blocked').length
  const runningIds = new Set([...lanes.filter((t) => t.status.state === 'working').map((t) => t.id), ...Object.keys(board.activity)])
  const running = runningIds.size
  const queued = board.queued.length
  const landed = board.reports.filter((r) => r.merged).length + (board.plan?.waves.flatMap((w) => w.lanes).filter((l) => Boolean(l.landed)).length ?? 0)
  const hasState = Boolean(board.plan || lanes.length || queued || board.decisions.length || board.reports.length || Object.keys(board.activity).length)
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

/** Where the board's strip goes on its project's page: under Cards (10), above Threads (50). */
const STRIP_ORDER = 30

/** Count actual lanes once, not plan entries (which can also be gates or future work). */
export function stripCounts(lanes: Map<string, ThreadInfo>, board: Board) {
  const counts = { failed: 0, stalled: 0, asking: 0, working: 0, queued: board.queued.length, idle: 0 }
  for (const [key, { status }] of lanes) {
    if (board.failed?.[key] || status.state === 'error') counts.failed++
    else if (board.stalled[key]) counts.stalled++
    else if (status.state === 'blocked') counts.asking++
    else if (status.state === 'working') counts.working++
    else counts.idle++
  }
  return counts
}

/** Plan, lane counts and outstanding decisions. Threads below owns the individual lane links. */
function BoardStrip({ conversation }: ProjectSlotProps) {
  return conversation ? <Strip machine={conversation.machine} thread={conversation.thread} /> : null
}

function Strip({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const board = useValue<Board>(machine, BOARD, { scope: thread.id }) ?? undefined
  const plan = useMemo(() => storedPlan(board?.plan).plan, [board?.plan])
  const { local, seen } = useBoardThreads(machine, thread)
  const { select } = useSelection()
  const { show, failed } = useShowBoard(machine, thread)
  if (!board || !plan) return null
  const lanes = new Map(local.map((t) => [t.id, t]))
  for (const { key, info } of seen) lanes.set(key, info)
  const counts = stripCounts(lanes, board)
  const decisions = board.decisions.filter((d) => !d.answer)
  const needs = decisions.length + counts.asking + counts.stalled + counts.failed
  const open = () => { select({ machine: machine.id, thread: thread.id }); void show() }
  const summary = plan.summary ? plain(plan.summary) : ''
  return (
    <section className="project-section lead-strip" aria-label="Board" data-lead={thread.id}>
      <h2 className="project-section__title">
        <span>Board</span>
        {needs > 0 && <span className="project-section__count lead-strip__needs">{needs} need{needs === 1 ? 's' : ''} you</span>}
        <button type="button" className="project-section__action" onClick={open}>Open the board</button>
      </h2>
      <div className="lead-strip__plan">
        {plan.title && <span className="lead-strip__title superego-selectable">{plan.title}</span>}
        {summary && <span className="lead-strip__summary superego-selectable">{summary}</span>}
      </div>
      {(lanes.size > 0 || counts.queued > 0) && (
        <div className="lead-strip__progress">
          Lanes
          {Object.entries(counts).map(([state, count]) => count > 0 && (
            <span key={state} data-state={state}>{count} {state}</span>
          ))}
        </div>
      )}
      {decisions.length > 0 && (
        <ul className="project-section__rows">
          {decisions.map((d) => (
            <ProjectSectionRow key={d.id} data-decision={d.id} glyph={<NodeMark mark="asks" />} title={plain(partsOf(d.question).question || d.question)}
              detail="Decision" onClick={open} />
          ))}
        </ul>
      )}
      {failed && <div className="lead-board__failed superego-selectable">{failed}</div>}
    </section>
  )
}

export function leadBoard(options: BoardOptions = {}) {
  const pane = (props: PaneProps) => <BoardPane {...props} later={options.later ?? later} />
  return defineUiExtension({
    ...about,
    setup(superego) {
      superego.pane(PANE, { title: 'Board', icon: TreeStructureIcon, component: pane, menu: true })
      superego.slot('details.section', BoardDetails)
      // Its board in brief on its project's page, the project's conversation being this lead.
      superego.slot('project.section', BoardStrip, { order: STRIP_ORDER })
      // Its open decisions, its lanes' proofs to land, their stalls and failures: a card each, at the end of its thread
      // (beside the conversation) and on the project's deck; the decisions the same ones the board draws.
      superego.cards(useLeadCards)
      // Land, in a lane's own thread: above its composer, while it's done with work to land.
      superego.slot('composer.above', LandOffer, { children: true })

      // What the board asks, offered by @ in the lead's message box (the board's Mention puts one there): a decision, or a
      // lane's question, which links to the lane.
      const questions = async ({ machine, thread }: { machine: MachineEntry; thread?: ThreadInfo }, kind: Question['kind']) =>
        thread && has(machine, 'ext:lead')
          ? (await call<Question[]>(machine.id, QUESTIONS, { id: thread.id })).filter((q) => q.kind === kind).map(({ id, label, detail }) => ({ id, label, ...(detail ? { detail } : {}) }))
          : []
      superego.composer.mention({ kind: MENTION.decision, title: 'Decisions on the board', list: (where) => questions(where, MENTION.decision), href: false })
      superego.composer.mention({ kind: MENTION.laneAsk, title: "Lanes' questions", list: (where) => questions(where, MENTION.laneAsk), href: (id) => `thread:${id}` })

      const threadArg = (args: Record<string, unknown>) => typeof args.thread === 'string' ? args.thread : undefined
      const titleArg = (args: Record<string, unknown>) => typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined
      const refSubject = (call: Parameters<NonNullable<ToolRow['subject']>>[0]) => {
        const id = threadArg(call.call.arguments)
        return id ? <ThreadRef machine={call.machine.id} id={id} /> : undefined
      }

      // A decision asked, where the lead asked it: open, or answered and where. Never folded away.
      superego.tool('board_ask', DecisionAsked, { fold: false })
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
        subject: refSubject,
        phrase: (n) => `archived ${n} ${n === 1 ? 'lane' : 'lanes'}`,
        weight: 1,
      })

      const css = `
        .lead-board { flex: 1; min-height: 0; display: flex; flex-direction: column; position: relative; outline: none; --ask-wash: light-dark(#e4780012, #ff923014); }
        .lead-board__overview { max-height: 35%; overflow: auto; overflow-wrap: anywhere; padding: 22px 20px 0; font-size: 14px; line-height: 1.4; }
        .lead-board__overview:empty { display: none; }
        .lead-board__body { flex: 1; min-height: 0; overflow: auto; overflow-anchor: none; padding: 0 10px 22px; font-size: 14px; line-height: 1.4; container-type: inline-size; }
        .lead-board kbd { font: 11px var(--superego-mono); min-width: 16px; height: 16px; display: inline-grid; place-items: center; padding: 0 3px; border-radius: 4px; background: var(--superego-code-chip); color: var(--superego-muted); }
        .lead-board__needing { color: var(--superego-status-blocked-text); }
        .lead-board__plan { margin-bottom: 2px; }
        .lead-board__programme { font-weight: 600; font-size: 17px; letter-spacing: -.02em; }
        .lead-board__summary { color: var(--superego-muted); margin-top: 6px; line-height: 1.5; }
        .lead-strip__plan { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
        .lead-strip__title { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
        .lead-strip__summary { flex: 1; min-width: 0; color: var(--superego-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .lead-strip__progress { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: var(--superego-text-sm); color: var(--superego-muted); }
        .lead-strip__progress [data-state="failed"] { color: var(--superego-status-error-text); }
        .lead-strip__needs, .lead-strip__progress :is([data-state="asking"], [data-state="stalled"]) { color: var(--superego-status-blocked-text); }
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
        .lead-board__card { margin-top: 3px; }
        .lead-board__cardline { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .lead-board__inlinebtn.is-primary { color: var(--superego-accent); font-weight: 600; }
        .lead-board__inlinebtn:disabled { opacity: .6; cursor: default; }
        /* A lane card's kind is a label (its tone's colour, no box); its actions are buttons. */
        .lead-board__cardkind { flex: none; font-size: 10.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--superego-muted); }
        .lead-board__cardkind[data-tone="proof"] { color: var(--superego-status-success); }
        .lead-board__cardkind[data-tone="problem"] { color: var(--superego-status-error-text, var(--superego-status-error)); }
        .lead-board__cardbtn { all: unset; flex: none; font-size: 11.5px; line-height: 18px; padding: 0 8px; border-radius: 5px; background: var(--superego-raised); box-shadow: inset 0 0 0 1px var(--superego-line), 0 1px 1px rgb(0 0 0 / .04); color: var(--superego-text); cursor: pointer; white-space: nowrap; }
        .lead-board__cardbtn:hover { background: var(--superego-hover); }
        .lead-board__cardbtn:focus-visible { outline: 2px solid var(--superego-accent); outline-offset: 1px; }
        .lead-board__cardbtn.is-primary { background: var(--superego-accent); color: var(--superego-accent-text); box-shadow: none; font-weight: 600; }
        .lead-board__cardbtn.is-primary:hover { background: color-mix(in srgb, var(--superego-accent), black 8%); }
        .lead-board__cardbtn:disabled { opacity: .6; cursor: default; }
        .lead-board__card .lead-board__reply { margin-top: 4px; }
        .lead-board__inlinebtn.lead-board__land:disabled { opacity: .6; cursor: default; }
        .lead-board__row.is-past { font-size: 13.5px; }
        .lead-board__row.is-past .lead-board__title { color: var(--superego-muted); }
        .lead-board__row.is-past .lead-board__l1 { gap: 12px; }
        .lead-board__row.is-plan { min-height: 42px; }
        .lead-board__row[data-main] { padding-left: 38px; }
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
        .lead-board__row.is-live .lead-board__title { font-size: 15px; color: var(--superego-link); }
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
        .lead-board__row.is-live .lead-board__title, .lead-board__row.is-ask .lead-board__title { font-weight: 500; }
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
        .lead-board__shots.is-decision { margin: 6px 0 2px; align-items: center; }
        .lead-board__shots.is-decision .lead-board__shot { width: 120px; height: 76px; }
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
        .lead-board__help { position: absolute; inset: 0; z-index: 4; background: color-mix(in oklab, var(--superego-bg) 92%, transparent); backdrop-filter: blur(6px); padding: var(--superego-space-6); }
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
        /* A decision in the lead's thread: its card's line about the board, and its row opened. */
        .lead-ask__also { color: var(--superego-muted); font-size: var(--superego-text-sm); }
        .lead-ask__board { color: var(--superego-link); text-decoration: none; cursor: pointer; }
        .lead-ask__board:hover { text-decoration: underline; }
        .lead-ask__failed { color: var(--superego-status-error-text); }
        .lead-ask { margin: var(--superego-space-2) 0; }
        .lead-ask__answer { color: var(--superego-muted); margin-top: var(--superego-space-1); }
        .lead-ask__note { color: var(--superego-muted); margin: var(--superego-space-2) 0; }
        .lead-ask__q { color: var(--superego-text); }
      `)
    },
  })
}

export default leadBoard()
