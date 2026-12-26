// One decision as a row, the same wherever it turns up: a mark, what was chosen, its number, and what it was instead of.
// Opened, why, who and when, and what the user can do about it. Pressing the number points at it: a chip in the message
// box of the conversation at hand.
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  addToComposer, Button, TextField, ThreadRef, useAppSetting, useDispatch, useMachines, useMethod, useNarrow, useSelection, useThreads, useValue,
  type MachineEntry, type ThreadInfo,
} from '@superegotools/app/ui'
import { decisionName, type Decision, type DecisionThread } from '@superegotools/protocol'
import { ACTIONS, aside, INSTEAD, isNew, isShown, RECORDS, refOf, SHOW, type Show } from './shared.ts'

/** Where a row is drawn: a thread, whose project's decisions it's one of. */
export type Where = { machine: MachineEntry; thread: ThreadInfo }

export const useShow = (): Show => useAppSetting<Show>(SHOW)[0] ?? 'balanced'

/**
 * The decisions of a thread's project (outside one, of its conversation), from its own machine while that's at hand. None
 * for one read from a copy, its machine asleep or gone: what its transcript names isn't a record here, whatever its id.
 */
export function useDecisions({ machine, thread }: Where): { scope: string | undefined; all: readonly Decision[] | undefined } {
  const atHand = machine.state === 'connected' && !thread.copy
  const { data } = useMethod<string>(machine.id, 'decisions.scope', { thread: thread.id }, { enabled: atHand && !thread.project.id })
  const scope = atHand ? thread.project.id ?? data ?? undefined : undefined
  const all = useValue<Decision[]>(scope === undefined ? undefined : machine, RECORDS, { scope: scope ?? '' }) ?? undefined
  return { scope, all }
}

/** Put a decision in the message box of the conversation at hand; `change`, to say what to do instead. */
export function usePoint(where: Where) {
  const { selection, thread } = useSelection()
  const dispatch = useDispatch()
  const narrow = useNarrow()
  return (d: Decision, change = false) => {
    // The conversation shown, where it's one of the same project (a lane's thread read beside it has no box of its own).
    const at = selection && thread && selection.machine === where.machine.id && thread.project.id !== undefined && thread.project.id === where.thread.project.id ? selection : { machine: where.machine.id, thread: where.thread.id }
    addToComposer(at, { label: `${decisionName(d) ? `${decisionName(d)} · ` : ''}${d.choice}`, icon: <Mark />, words: refOf(d), files: [] }, change ? { start: INSTEAD } : {})
    // On a phone the pane covers the conversation: back to it.
    if (narrow) void dispatch('focus.thread', {}).catch((error: unknown) => console.error('decisions: going back to the conversation failed:', error))
  }
}

/** Two ways, one taken. */
export function Mark() {
  return <svg className="decision__mark" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="M8 14.2V10C8 7.6 11.8 7.6 11.8 4.6" /><path d="M8 10C8 7.6 4.2 7.6 4.2 5.4" strokeDasharray="1.6 2.2" /><circle cx="11.8" cy="3" r="1.7" fill="currentColor" /></svg>
}

const MINUTE = 60_000
/** "now", "20 min ago", "3 h ago", "yesterday", "12 Mar". */
export function ago(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / MINUTE)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes} min ago`
  const midnight = new Date(now).setHours(0, 0, 0, 0)
  if (at >= midnight) return `${Math.floor(minutes / 60)} h ago`
  if (at >= midnight - 24 * 60 * MINUTE) return 'yesterday'
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** How long one is on screen, in a window in front, before the user has seen it. */
const SEEN_MS = 1_000
/** How much of its line is on screen for it to be. */
const IN_VIEW = 0.6
const seeing = new Map<string, { machine: string; scope: string; seen: Map<string, number> }>()
let sending: ReturnType<typeof setTimeout> | undefined

/** Say a new one was seen, as it's worded now, once that's been on screen for a moment in a window in front. */
function useSeen(box: RefObject<HTMLElement | null>, machine: string, scope: string | undefined, d: Decision) {
  const dispatch = useDispatch()
  const fresh = isNew(d)
  useEffect(() => {
    const el = box.current
    if (!fresh || !el || !scope) return
    let inView = typeof IntersectionObserver === 'undefined'
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = () => {
      clearTimeout(timer)
      if (!inView || document.visibilityState === 'hidden' || !document.hasFocus()) return
      timer = setTimeout(() => {
        const at = `${machine}\n${scope}`
        const mine = seeing.get(at) ?? { machine, scope, seen: new Map<string, number>() }
        mine.seen.set(d.id, d.words)
        seeing.set(at, mine)
        // All that came into view together, at once.
        sending ??= setTimeout(() => {
          sending = undefined
          for (const { machine: on, scope: of, seen } of seeing.values()) void dispatch(ACTIONS.seen, { scope: of, seen: [...seen].map(([id, words]) => ({ id, words })) }, { machine: on }).catch((error: unknown) => console.error('decisions: saying what was seen failed:', error))
          seeing.clear()
        }, 50)
      }, SEEN_MS)
    }
    const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(([entry]) => { inView = Boolean(entry && entry.intersectionRatio >= IN_VIEW); look() }, { threshold: IN_VIEW })
    observer?.observe(el)
    look()
    window.addEventListener('focus', look)
    window.addEventListener('blur', look)
    document.addEventListener('visibilitychange', look)
    return () => {
      clearTimeout(timer)
      observer?.disconnect()
      window.removeEventListener('focus', look)
      window.removeEventListener('blur', look)
      document.removeEventListener('visibilitychange', look)
    }
  }, [box, fresh, d.id, d.words, machine, scope])
}

/** Who made it: a link to that thread where this window reaches it. */
function By({ thread }: { thread: DecisionThread }) {
  const on = useMachines().find((m) => m.machine?.id === thread.machine)
  const listed = useThreads(on?.id ?? '')?.some((t) => t.id === thread.id)
  return on && listed ? <ThreadRef machine={on.id} id={thread.id} glyph={false} /> : <>{thread.title}</>
}

export type RowProps = Where & {
  d: Decision; all: readonly Decision[]
  /** Where they are (`useDecisions`). */
  scope: string | undefined
  /** Kept looking new while the user reads the pane it was new in. */
  fresh?: boolean
  /** In a line, quieter: one the dial folds, where it was made. */
  quiet?: boolean
  /** Shown to the user from elsewhere (a link, the pane opened at it): open, and lit a moment. */
  shown?: boolean | number
}

export function DecisionRow({ machine, thread, scope, d, all, fresh, quiet, shown }: RowProps) {
  const box = useRef<HTMLDetailsElement>(null)
  const dispatch = useDispatch()
  const point = usePoint({ machine, thread })
  const [open, setOpen] = useState(Boolean(shown))
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  /** What the user is writing here: what to do instead. */
  const [saying, setSaying] = useState<string>()
  const { thread: atHand } = useSelection()
  useSeen(box, machine.id, scope, d)
  useEffect(() => {
    if (!shown) return
    setOpen(true)
    box.current?.scrollIntoView?.({ block: 'center' })
  }, [shown])
  const name = decisionName(d)
  const says = aside(d, all)
  const news = fresh ?? isNew(d)
  const tone = d.state === 'changed' ? 'is-changed' : news ? 'is-new' : d.by === 'user' ? 'is-yours' : ''
  const run = async (act: () => Promise<unknown>) => {
    setBusy(true)
    setProblem(undefined)
    try { await act(); return true } catch (error) {
      console.error('decisions:', error)
      setProblem((error as Error).message)
      return false
    } finally { setBusy(false) }
  }
  const toggled = (now: boolean) => {
    setOpen(now)
    if (now && !d.opened) void dispatch(ACTIONS.opened, { id: d.id, ...(scope ? { scope } : {}) }, { machine: machine.id }).catch((error: unknown) => console.error('decisions: saying one was opened failed:', error))
  }
  // What's written stays until it's kept.
  const say = async (text: string) => {
    if (!text.trim()) return
    if (await run(() => dispatch(ACTIONS.change, { id: d.id, text, ...(scope ? { scope } : {}) }, { machine: machine.id }))) setSaying(undefined)
  }
  // Changed with a message, unless the box is answering a question.
  const change = () => { if (atHand?.status.state === 'blocked' || thread.status.state === 'blocked') setSaying(''); else point(d, true) }
  const state = d.state === 'changed' ? 'Changed' : news ? 'New' : d.by === 'user' ? 'You decided' : undefined
  return (
    // Not the row it's in, too (a lane's on the board).
    <details ref={box} className={`decision ${tone} ${quiet ? 'is-quiet' : ''} ${shown ? 'is-lit' : ''}`} data-decision={d.id} open={open}
      onToggle={(e) => { if (e.currentTarget.open !== open) toggled(e.currentTarget.open) }} onClick={(e) => e.stopPropagation()}>
      <summary>
        <Mark />
        <span className="decision__choice">{d.choice}</span>
        {name && <button type="button" className="decision__name" title={`Point at ${name} in your message`} aria-label={`Point at ${name} in your message`}
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); point(d) }}>{name}</button>}
        {says && <span className="decision__aside">{says}</span>}
      </summary>
      {open && (
        <div className="decision__more">
          <div className="superego-selectable">
            {d.why && <p>{d.why}</p>}
            {d.taken && d.why !== d.taken && <p>{d.taken}</p>}
          </div>
          <div className="decision__by">
            {state}{d.by === 'user' && d.state === 'decided' && !d.question ? null : d.thread && <>{state && ' · '}<By thread={d.thread} /></>} · {ago(d.answer?.at ?? d.at)}
          </div>
          {d.state !== 'changed' && (
            <div className="decision__acts">
              <Button disabled={busy} onClick={change}>Change…</Button>
              <Button disabled={busy} onClick={() => point(d)}>Ask about it</Button>
            </div>
          )}
          {saying !== undefined && d.state !== 'changed' && (
            <form className="decision__say" onSubmit={(e) => { e.preventDefault(); void say(saying) }}>
              <TextField autoFocus aria-label="What to do instead" placeholder="Do this instead…" value={saying} disabled={busy}
                onChange={(e) => setSaying(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setSaying(undefined) } }} />
              <Button type="submit" variant="primary" disabled={busy || !saying.trim()}>Change</Button>
            </form>
          )}
          {problem && <div className="decision__problem superego-selectable" role="alert">{problem}</div>}
        </div>
      )}
    </details>
  )
}

/** Several, those the dial leaves out folded behind a line. */
export function Rows({ list, all, scope, ...where }: Where & { list: readonly Decision[]; all: readonly Decision[]; scope: string | undefined; fresh?: ReadonlySet<string>; shown?: string; at?: number | undefined }) {
  const show = useShow()
  const { fresh, shown, at: when, ...at } = where
  const [more, setMore] = useState(false)
  const folded = useMemo(() => new Set(list.filter((d) => d.id !== shown && !isShown(d, show))), [list, show, shown])
  const row = (d: Decision) => <DecisionRow key={d.id} {...at} scope={scope} d={d} all={all} {...(fresh?.has(d.id) ? { fresh: true } : {})} {...(shown === d.id ? { shown: when ?? true } : {})} />
  return (
    <div className="decisions-rows">
      {list.filter((d) => !folded.has(d)).map(row)}
      {folded.size > 0 && <button type="button" className="decisions-rows__more" aria-expanded={more} onClick={(e) => { e.stopPropagation(); setMore(!more) }}>{more ? 'Fewer' : folded.size < list.length ? `${folded.size} more` : `Show ${folded.size}`}</button>}
      {more && [...folded].map(row)}
    </div>
  )
}
