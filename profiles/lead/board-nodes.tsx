// A lane's row on Lead's board, in parts: what the board knows of each lane (`Child`) and each row (`Item`), what a row
// asks the user (`Asking`), and what a node's row draws with: its machine's chip, its live line (`Doing`), what its
// branch changed, its proof, its held note, its flags and its mark on the rail; then each node's row as its state
// draws it (`nodeRows`).
import { useEffect, useMemo, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import {
  ArchiveIcon, CaretDownIcon, DiffStat, factsOf, Glyph, IconButton, keyLabel, Lightbox, Markdown, Menu, TextField, Tooltip, useImageSource, useValue, XIcon,
  type AnsweredFrom, type ImageItem, type MachineEntry, type ThreadAsk, type ThreadInfo,
} from 'superego/ui'
import type { Worktree, WorktreeChanges } from 'superego'
import { describe, proofFlag, type Board, type DrawnAsk, type HeldNote, type Lane, type LaneActivity, type LaneReview, type Proof } from './shared.ts'
import { shortOf } from './proof.ts'
import { reviewName, reviewPane, reviewTone, reviewWords, waitsOnReview } from './review.ts'
import { INTENT_LABEL, laneIntent, type LaneIntent, type ProcessLike } from './intent.ts'
import type { LiveState, Mark, Node, Row } from './graph.ts'
import { RING } from './metro.ts'

/** A stall in a word and how long: one tool call running all along (a long test or build, or one hung), or no progress at all. */
const stalledWords = (stall: Board['stalled'][string], now: number) => `${stall.activity ? 'running' : 'stalled'} ${ago(now - stall.since)}`
export const ago = (ms: number) => ms < 60_000 ? 'now' : ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h ${Math.floor((ms % 3_600_000) / 60_000)}m`
export const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
export const firstLine = (text: string) => text.split('\n').find((l) => l.trim())?.trim() ?? ''
export const working = (t: ThreadInfo) => t.status.state === 'working' || t.status.state === 'blocked'
export const settled = (t: ThreadInfo) => t.status.state === 'idle' || t.status.state === 'done' || t.status.state === 'error'
export const short = (sha: string) => sha.slice(0, 8)
/** When a scheduled lane is next checked: a time today, else a day and time. */
const clock = (at: number, now: number) => {
  const d = new Date(at)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return new Date(now).toDateString() === d.toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`
}
/** What a lane gone from the lanes is, in words. */
const PAST_WORDS = { landed: 'landed', done: 'done', dropped: 'archived, not merged', archived: 'archived' } as const
/** A list in words: "a, b and c". */
export const listed = (names: string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

/**
 * A lane of the lead's, by its key (a thread here by its id; one on another machine by `remoteKey`): its thread's id
 * and title; `on`, its machine as this window has it, and `info`, its thread as the window sees it (neither, for a
 * machine this window doesn't reach or hasn't heard from); `remote`, where it runs when that's another machine.
 */
export type Child = { key: string; id: string; title: string; on?: MachineEntry; info?: ThreadInfo; remote?: There }
/** How a lane stands on the board, the first that holds: out of reach (or not seen), asking, stalled, failed, at work, else ready. */
export function liveState(c: Child, asks: boolean, stalled: boolean): LiveState {
  if (c.remote?.away || !c.info) return 'away'
  if (asks) return 'asks'
  if (stalled) return 'stalled'
  if (c.info.status.state === 'error') return 'failed'
  return working(c.info) ? 'working' : 'ready'
}
/**
 * Another machine a lane runs on: its daemon id, its name and colour, and whether it's out of reach (`away`: from here
 * or from the lead's machine), since when the lead's machine found so (`since`).
 */
type There = { daemon: string; label: string; colour?: number; away: boolean; since?: number; asleep?: true; archived?: true }

/**
 * What a row asks the user, if it does: a question of the board's (board_ask), a lane's own question, or the lead's own
 * (an ask of its thread that isn't the board's: its ask_user).
 */
export type Asking = { kind: 'board'; asked: DrawnAsk } | { kind: 'question'; child: Child; ask: Waiting } | { kind: 'own'; ask: Waiting }

/** Which question it is, wherever it's drawn: a row keeps its key as another takes its place there. */
export const askIdOf = (asking: Asking) => asking.kind === 'board' ? `board ${asking.asked.id}` : asking.kind === 'own' ? `own ${asking.ask.id}` : `lane ${asking.child.key} ${asking.ask.id}`

/** One row the cursor stops at, in the order drawn. */
export type Item =
  | { key: string; kind: 'loose'; asked: DrawnAsk }
  | { key: string; kind: 'own'; ask: Waiting }
  | { key: string; kind: 'row'; row: Row }
  | { key: 'section:answered'; kind: 'section' }
  | { key: string; kind: 'answered'; asked: DrawnAsk }

/** Where the user answered a question of the board's, after its answer: in the lead's thread (the board's, said by nothing). */
export const answeredWhere = (d: DrawnAsk) => d.answer?.by === 'user' && d.answer.on === 'thread' ? ' in the thread' : ''

/** What a lane waits on the user for, in a line: its ask's title, else its question's first line. */
export const lineOf = (ask: Waiting) => ask.line || firstLine(ask.question) || 'Waiting for your answer'

/** An answer picked and waiting to be sent: what it answers, in what words, when it goes. */
/** An answer picked, before it's sent: `key`, its question's (`askIdOf`). */
export type Pending = { key: string; text: string; option?: number; until: number; send(): Promise<unknown> }

/**
 * An ask, as the board answers it: its title the question with its face's words before it, its options and how they're
 * answered. One without a reply refuses words, saying so.
 */
export type Waiting = Pick<ThreadAsk, 'options' | 'pick'> & {
  id: string; at: number; line: string; question: string
  reply: { placeholder: string; send(text: string, from?: AnsweredFrom): Promise<unknown> }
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
export function Doing({ machine, lane, call, otherwise, prefix, className = '', quiet, children }: {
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
export const Changed = ({ changes }: { changes: WorktreeChanges }) => {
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

export function ProofGap({ gaps }: { gaps: string[] }) {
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
 * A screenshot's thumbnail: a lane's proof shot, or what a question is about. Read for `thread` (the lane's, the lead's)
 * from its machine (the window's images, the lightbox's too); a click opens the set it's in at it. One that can't be
 * read says so, and why on hover.
 */
export function Shot({ machine, thread, image, open, className = '' }: { machine: MachineEntry; thread: string; image: ImageItem; open(): void; className?: string }) {
  const { src, problem } = useImageSource(machine, thread, image, true)
  useEffect(() => { if (problem) console.error(`lead board: reading the shot ${image.name} failed: ${problem}`) }, [image.name, problem])
  return (
    <button type="button" className={`lead-board__shot${problem ? ' is-broken' : ''} ${className}`} title={problem ? `${image.name}: ${problem}` : image.name} aria-label={`Open ${image.alt}`}
      onClick={(e) => { e.stopPropagation(); open() }}>
      {src ? <img src={src} alt={image.alt} /> : <span>{problem ? `Can't be read: ${problem}` : image.alt}</span>}
    </button>
  )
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

/** A scheduled lane's mark: a clock (Glyph has none). */
const ClockMark = () => (
  <span className="superego-status lead-board__clock" aria-hidden>
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"><circle cx="8" cy="8" r="5.4" /><path d="M8 5.2V8l1.9 1.3" /></svg>
  </span>
)

/** A node's mark on its rail. */
export function NodeMark({ mark, busy = false }: { mark: Mark | 'now' | 'more'; busy?: boolean }) {
  if (mark === 'scheduled') return <ClockMark />
  const shape = mark === 'now' ? (busy ? 'working' : 'done') : mark === 'asks' || mark === 'gate' ? 'question' : mark === 'ready' ? 'done'
    : mark === 'failed' ? 'error' : mark === 'dropped' || mark === 'archived' || mark === 'away' ? 'idle'
    : mark === 'done' || mark === 'decided' ? 'landed'
    : mark === 'planned' || mark === 'queued' || mark === 'more' ? 'queued' : mark
  return <Glyph shape={shape} className={`lead-board__mark--${mark}`} />
}

/**
 * What the lead flags about a lane (`useLaneFlags`: Proof, Stalled, Failed), on the lane's row: its kind, its actions and
 * its reply, in a field of its own (⏎ sends, esc lets it go). What it's about is the row's already (the report, its
 * proof; the stall). A failure is said under it, and logged.
 */
function LaneFlagView({ flag }: { flag: LaneFlag }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [replying, setReplying] = useState(false)
  const run = (work: () => Promise<unknown>) => {
    setBusy(true)
    return work().then(() => { setProblem(undefined); return true }, (error: Error) => {
      console.error(`lead: ${flag.kind} of ${flag.title}:`, error)
      setProblem(error.message)
      return false
    }).finally(() => setBusy(false))
  }
  const { reply } = flag
  return (
    <div className="lead-board__flag" data-flag={flag.key} data-kind={flag.kind} onClick={(e) => e.stopPropagation()}>
      <div className="lead-board__flagline">
        <span className="lead-board__flagkind" data-tone={flag.tone}>{flag.kind}</span>
        {flag.actions.map((a) => (
          <button key={a.id} type="button" className={`lead-board__flagbtn${a.primary ? ' is-primary' : ''}`} data-action={a.id} disabled={busy}
            onClick={() => void run(a.run)}>{a.label}</button>
        ))}
        <button type="button" className="lead-board__flagbtn" data-action="reply" disabled={busy} title={reply.placeholder}
          onClick={() => setReplying((r) => !r)}>{flag.kind === 'Proof' ? 'Send back…' : 'Tell it…'}</button>
      </div>
      {replying && (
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

function TakenBar({ onGiveBack }: { onGiveBack(): Promise<unknown> }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const run = (e: MouseEvent) => {
    e.stopPropagation()
    if (busy) return
    setBusy(true); setProblem(undefined)
    onGiveBack().catch((error: Error) => { console.error('lead: giving lane back failed:', error); setProblem(error.message) })
      .finally(() => setBusy(false))
  }
  return <>
    <div className="lead-board__taken" onClick={(e) => e.stopPropagation()}>
      <span>You took over this lane</span>
      <button type="button" className="lead-board__inlinebtn lead-board__giveback is-primary" disabled={busy} onClick={run}>
        {busy ? 'Giving back…' : 'Give back to lead'}
      </button>
    </div>
    {problem && <div className="lead-board__failed superego-selectable">{problem}</div>}
  </>
}

function HeldBadge({ note, onDrop }: { note: HeldNote; onDrop(): void }) {
  return (
    <span className="lead-board__held" title={note.text}>
      {note.count === 1 ? '1 note held' : `${note.count} notes held`}
      <button type="button" className="lead-board__inlinebtn" onClick={(e) => { e.stopPropagation(); onDrop() }} title="Drop held note (c)">Drop</button>
    </span>
  )
}

function InspectBlock({ machine, note, changes, said, proven }: {
  machine: MachineEntry; note?: HeldNote; changes?: WorktreeChanges; said?: string
  proven?: { proof: Proof; child: Child | undefined; lane: string | undefined }
}) {
  if (!note && !changes?.files.length && !said && !proven) return null
  return (
    <div className="lead-board__inspect superego-selectable">
      {said && <Markdown text={said} compact />}
      {proven && (
        <ProofBlock proof={proven.proof} machine={proven.child ? proven.child.on : machine} lane={proven.child?.id ?? proven.lane ?? ''} />
      )}
      {note && (
        <div>
          <div className="lead-board__heldhead">{note.count === 1 ? 'Held note' : `${note.count} held notes`}</div>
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
}

function nodeRowClass(state: Node['state'], asking: boolean, past: boolean, quiet: boolean): string {
  if (asking) return 'is-ask'
  if (state === 'working') return 'is-live'
  if (past) return 'is-past'
  if (quiet) return 'is-plan'
  return ''
}

export function SendingStatus({ itemKey, pending, failed }: { itemKey: string; pending: Pending | undefined; failed: string | undefined }) {
  if (pending?.key === itemKey) {
    return <div className="lead-board__sending">Sending “{pending.text}” in {Math.max(1, Math.ceil((pending.until - Date.now()) / 1000))}… <kbd>z</kbd> takes it back</div>
  }
  return failed ? <div className="lead-board__failed superego-selectable">{failed}</div> : null
}

/** What the lead flags about a lane, on its row of the board: Proof, Stalled or Failed, with what can be done there. */
export type LaneFlag = {
  key: string; kind: 'Proof' | 'Stalled' | 'Failed'; tone: 'proof' | 'problem'; title: string
  actions: { id: string; label: string; primary?: boolean; run(): Promise<unknown> }[]
  reply: { placeholder: string; send(text: string): Promise<unknown> }
}

/** A node's row as each state draws it: what it's built from (`renderNode`'s), shared by every one. */
type NodeContext = {
  item: Item; row: Extract<Row, { type: 'node' }>; node: Node; child: Child | undefined
  note: HeldNote | undefined; changes: WorktreeChanges | undefined; cls: string; extra: ReactNode
  /** Its review's line, where it has one: under its own line on a row at rest, else with what's under it. */
  review: ReactNode
}

/** Whether a lane is on another machine, done, with work there to land: Land lands it (lane_land's path). */
export const landable = (node: Node | undefined, child: Child | undefined) =>
  Boolean(node?.toLand && child?.remote && !child.remote.away && child.info && settled(child.info))

/**
 * What the board's node rows are drawn from: what it reads (its board, lanes and layout), what it holds (the cursor,
 * what's open, an answer pending, a lane landing) and what a row does (its actions, the board's).
 */
type NodeView = {
  machine: MachineEntry; labels: readonly string[]; now: number
  board: Board | undefined; lanes: Record<string, Lane>; nodes: ReadonlyMap<string, Node>
  held: Record<string, HeldNote>; recovery: ReadonlySet<string>; flags: ReadonlyMap<string, LaneFlag[]>
  cursor: Item | undefined; opened: Record<string, boolean>; pending: Pending | undefined; failed: Record<string, string>; landing: string | undefined
  /** The rail's layout: each track's x, whether Now is busy and the row before the last merge. */
  col(track: number): number; nowBusy: boolean; beforeMerge: Row | undefined
  childFor(node: Node | undefined): Child | undefined
  askingOf(item: Item): Asking | undefined
  folds(item: Item): boolean
  question(item: Item, asking: Asking, aside?: ReactNode): ReactNode
  setCursor(key: string): void; toggle(item: Item): void; open(key: string, beside?: boolean): void
  dropNote(lane: string): void; quietStall(key: string, minutes?: number): void; stopLane(child: Child | undefined): void
  archive(child: Child | undefined): void; dismiss(item: Item): void; land(item: Item): void; giveBack(key: string): Promise<unknown>
  /** Open a pane beside the lead's thread: a lane's review, in its forge's pane. */
  openPane(kind: string, params: Record<string, string | number>): void
}

/**
 * A lane's review in a line on its row: its name (a link opening it in its forge's pane), how it stands, its checks and
 * verdict; landed, merged elsewhere, closed or unknown said so.
 */
function ReviewLine({ review, openPane }: { review: LaneReview; openPane: NodeView['openPane'] }) {
  const pane = reviewPane(review)
  const name = reviewName(review)
  const title = `${review.title ? `${review.title} · ` : ''}${review.repo || review.key}${review.bound === 'lead' ? ' · named in the plan' : ''}`
  return (
    <div className={`lead-board__l2 lead-board__review is-${reviewTone(review)}`} data-review={review.key}>
      {pane
        ? <a href={review.url || '#'} className="lead-board__reviewname" title={`${title} (open beside)`}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); openPane(pane.kind, pane.params) }}>{name}</a>
        : <span className="lead-board__reviewname" title={title}>{name}</span>}
      <span>{reviewWords(review).join(' · ')}</span>
    </div>
  )
}

/**
 * The board's node rows: a row (`rowOf`) with its mark on the rail (`dot`), a node's title (`titleOf`), and each node
 * drawn as its state has it (`renderNode`): asking, working or stalled, failed, away, ready, past, or planned.
 */
export function nodeRows({
  machine, labels, now, board: mine, lanes, nodes, held, recovery, flags: flagsByLane,
  cursor: at, opened, pending, failed, landing, col, nowBusy, beforeMerge,
  childFor, askingOf, folds, question, setCursor, toggle, open, dropNote, quietStall, stopLane, archive, dismiss, land, giveBack, openPane,
}: NodeView) {
  /** A lane's flags on its row: none for a node that isn't a lane's. */
  const laneFlags = (node: Node) => {
    const flags = node.thread ? flagsByLane.get(node.thread) : undefined
    return flags?.length ? flags.map((flag) => <LaneFlagView key={flag.key} flag={flag} />) : null
  }

  /** What a lane is doing (its tool call), and what its branch changed: the lead's tick's for a lane here, read there for one there. */
  const callOf = (c: Child) => c.remote ? lanes[c.key]?.remote?.activity : mine?.activity[c.key]
  const changesOf = (c: Child) => c.remote ? lanes[c.key]?.remote?.changes : mine?.changes[c.key]

  /** A click that opens (or closes) a lane's report and proof, as space does. */
  const inspect = (item: Item) => (e: MouseEvent) => { e.stopPropagation(); toggle(item) }

  const sending = (item: Item) => <SendingStatus itemKey={item.key} pending={pending} failed={failed[item.key]} />

  const heldBadge = (lane: string, note: HeldNote | undefined) => note ? <HeldBadge note={note} onDrop={() => dropNote(lane)} /> : null
  const inspectBlock = (itemKey: string, note: HeldNote | undefined, changes: WorktreeChanges | undefined, said?: string, proven?: { proof: Proof; child: Child | undefined; lane: string | undefined }) =>
    opened[itemKey] ? <InspectBlock machine={machine} note={note} changes={changes} said={said} proven={proven} /> : null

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
  /** The last answered question about a lane, in a line under it: what became of it, where it was kept as a decision. */
  const decided = (node: Node) => node.answered?.answer && (
    <div className="lead-board__l2 lead-board__decided">
      {node.answered.now
        ? <span>✓ Now {node.answered.now.name && `${node.answered.now.name}: `}<b>{node.answered.now.choice}</b></span>
        : <span>✓ {node.answered.answer.by === 'user' ? 'You answered' : 'Settled'} <b>{node.answered.answer.text}</b>{node.answered.name && ` (${node.answered.name})`}{answeredWhere(node.answered)} · {ago(now - node.answered.answer.at)}</span>}
    </div>
  )
  /** What a planned lane still waits on, by name. */
  const waitsOn = (node: Node) => {
    const names = node.after.map((k) => nodes.get(k)).filter((n): n is Node => n !== undefined && n.state !== 'landed' && n.state !== 'done').map((n) => n.title)
    return names.length ? `waits on ${listed(names.length > 3 ? [...names.slice(0, 3), `${names.length - 3} more`] : names)}` : undefined
  }

  const rowOf = (item: Item, row: Row, className: string, inner: ReactNode, mark?: Mark | 'more') => (
    <div key={item.key} data-key={item.key} data-before-merge={row === beforeMerge || undefined} data-open={opened[item.key] || undefined}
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

  const renderAskingNode = ({ item, row, node, child, note, changes, cls, extra, review }: NodeContext, asking: Asking) => {
    const chip = asking.kind !== 'board' ? `asks · ${ago(now - asking.ask.at)}` : node.kind === 'gate' ? 'your OK' : `asks · ${ago(now - asking.asked.at)}`
    const aside = node.kind === 'gate' ? waitsOn(node)?.replace(/^waits on/, 'Goes after') : undefined
    return rowOf(item, row, cls, <>
      <div className="lead-board__l1">{titleOf(node)}{heldBadge(child?.key ?? '', note)}<span className="lead-board__chip is-ask">{chip}</span></div>
      {question(item, asking, aside && `${aside}.`)}
      {review}{decided(node)}{extra}
      {inspectBlock(item.key, note, changes)}
    </>, node.mark)
  }

  const renderWorkingNode = ({ item, row, node, child, note, changes, cls, extra, review }: NodeContext) => {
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
      {review}
      {laneFlags(node)}
      {decided(node)}{extra}
      {inspectBlock(item.key, note, changes)}
    </>, node.mark)
  }

  /** Archive, for a lane at rest: one whose review is still to merge says it still lands as that merges. */
  const archiveButton = (node: Node, child: Child | undefined) => {
    const waiting = node.review && waitsOnReview(node.review)
    return (
      <IconButton label={waiting ? `Archive (lands when ${reviewName(node.review!)} merges)` : 'Archive'} side={waiting ? 'left' : 'bottom'} onClick={(e) => { e.stopPropagation(); archive(child) }}>
        <ArchiveIcon />
      </IconButton>
    )
  }

  const renderFailedNode = ({ item, row, node, child, cls, extra, review }: NodeContext) => rowOf(item, row, cls, <>
    <div className="lead-board__l1">
      {titleOf(node)}<span className="lead-board__chip is-error">failed</span>
      {archiveButton(node, child)}
    </div>
    {(child?.info?.status.msg || node.report?.answer) && <div className="lead-board__l2 superego-selectable">{firstLine(child?.info?.status.msg ?? node.report?.answer ?? '')}</div>}
    {laneFlags(node)}
    {review}{decided(node)}{extra}
  </>, node.mark)

  const renderAwayNode = ({ item, row, node, child, note, changes, cls, extra, review }: NodeContext) => {
    const there = child?.remote
    const since = there?.since ? ` since ${clock(there.since, now)}` : ''
    return rowOf(item, row, `${cls} is-away`, <>
      <div className="lead-board__l1">{titleOf(node)}{heldBadge(child?.key ?? '', note)}</div>
      <div className="lead-board__l2"><span>{there?.label ?? 'its machine'} · {there?.asleep ? 'asleep' : <>unreachable{since}</>}</span></div>
      {review}{decided(node)}{extra}
      {inspectBlock(item.key, note, changes)}
    </>, node.mark)
  }

  const renderReadyNode = ({ item, row, node, child, changes, cls, extra, review }: NodeContext) => {
    const said = child ? node.report?.answer ?? lanes[child.key]?.said ?? lanes[child.key]?.answer ?? undefined : undefined
    const proof = node.report?.proof ?? (child ? lanes[child.key]?.proof : undefined)
    // Its Proof flag has Land: the row's own only without one.
    const toLand = landable(node, child) && !flagsByLane.get(node.thread ?? '')?.some((f) => f.key === proofFlag(node.thread!))
    return rowOf(item, row, cls, <>
      <div className="lead-board__l1">
        {titleOf(node)}
        {toLand && (
          <button type="button" className="lead-board__inlinebtn lead-board__land" disabled={landing === item.key} title="Land its branch on main here (l)"
            onClick={(e) => { e.stopPropagation(); setCursor(item.key); land(item) }}>{landing === item.key ? 'Landing…' : 'Land'}</button>
        )}
        {archiveButton(node, child)}
      </div>
      {child?.on && <Doing machine={child.on} lane={child.id} quiet className="lead-board__l2" />}
      <div className="lead-board__l2">
        <span>{toLand || node.toLand ? 'ready to land' : 'done'}{child?.info ? ` · ${ago(now - child.info.activeAt)}` : ''}{changes?.files.length ? <> · <Changed changes={changes} /></> : null}</span>
      </div>
      {review}
      <ProofChips proof={proof} said={said} onClick={inspect(item)} />
      {sending(item)}
      {said && !opened[item.key] && <div className="lead-board__said superego-selectable" onClick={inspect(item)}><Markdown text={said} compact lines={1} /></div>}
      {laneFlags(node)}
      {decided(node)}{extra}
      {inspectBlock(item.key, undefined, changes, said, proof ? { proof, child, lane: node.thread } : undefined)}
    </>, node.mark)
  }

  const renderPastNode = ({ item, row, node, child, changes, cls, extra, review }: NodeContext) => {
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
      {review}
      {opened[item.key] && <>
        <div className="lead-board__l2">
          {status}{report && ` · ${ago(now - report.at)}`}
          {node.sha && <span className="lead-board__sha">{short(node.sha)}</span>}
          {changes?.files.length ? <Changed changes={changes} /> : null}
          {report && !child && <IconButton label="Dismiss" onClick={(e) => { e.stopPropagation(); dismiss(item) }}><XIcon /></IconButton>}
          {child?.info && settled(child.info) && archiveButton(node, child)}
        </div>
        <ProofChips proof={proof} said={said} onClick={inspect(item)} />
      </>}
      {decided(node)}{extra}
      {inspectBlock(item.key, undefined, changes, said, proof ? { proof, child, lane: node.thread } : undefined)}
    </>, node.mark)
  }

  const renderPlannedNode = ({ item, row, node, cls, extra, review }: NodeContext) => {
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
      {review}{decided(node)}{extra}
    </>, node.mark)
  }

  const renderNode = (item: Item, row: Extract<Row, { type: 'node' }>): ReactNode => {
    const { node } = row
    const child = childFor(node)
    const asking = askingOf(item)
    const note = child && !recovery.has(child.key) ? held[child.key] : undefined
    const changes = (child ? changesOf(child) : undefined) ?? node.report?.changes
    const problem = mine?.problems[node.ref] ?? (child?.remote ? lanes[child.key]?.remote?.problem : undefined)
    const taken = Boolean(child && !child.remote?.archived && mine?.taken?.includes(child.key))
    const past = node.state === 'landed' || node.state === 'done' || node.state === 'dropped' || node.state === 'archived'
    const quiet = node.state === 'planned' || node.state === 'queued' || node.state === 'scheduled' || (past && node.state !== 'landed')
    const ctx: NodeContext = {
      item, row, node, child, note, changes,
      cls: nodeRowClass(node.state, Boolean(asking), past, quiet),
      extra: (taken || problem) && <>
        {taken && child && <TakenBar onGiveBack={() => { setCursor(item.key); return giveBack(child.key) }} />}
        {problem && <div className="lead-board__failed superego-selectable">{problem}</div>}
      </>,
      review: node.review && <ReviewLine review={node.review} openPane={openPane} />,
    }
    if (asking) return renderAskingNode(ctx, asking)
    if (node.state === 'working' || node.state === 'stalled') return renderWorkingNode(ctx)
    if (node.state === 'failed') return renderFailedNode(ctx)
    if (node.state === 'away') return renderAwayNode(ctx)
    if (node.state === 'ready') return renderReadyNode(ctx)
    if (past) return renderPastNode(ctx)
    return renderPlannedNode(ctx)
  }

  return { rowOf, dot, titleOf, renderNode }
}
