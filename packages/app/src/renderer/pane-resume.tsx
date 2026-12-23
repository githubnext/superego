// A pane comes back where the user left it, on any device (protocol/pane-resume.ts). Its kind's component says where it
// is (`capture`: a semantic anchor, `{ v, … }`: an editor's file and line, a diff's file and hunk, a thread's message,
// never a pixel offset) and how to go back there (`restore`), and `usePaneResume` does the rest:
// - Seeded once. The first time this window draws the pane it goes back to the machine's checkpoint (`pane.resume`); its
//   own place from before a reload, if that never reached the machine and nothing newer did; an older window's pixel
//   scroll, once, where there's neither (the migration from `pane.scroll`). Drawn again in this window's life (another
//   thread and back), it's where this window had it. Never another device's after that: a live window doesn't jump.
// - Written as the user's place settles: their own scrolling, settled; leaving the pane (another thread, the pane
//   closing); the window hidden or closing. Not the agent's reveals, nor scrolling the window did itself. A place made
//   while the machine was away goes when it's back, over the version it knew only (`base`): newer work stands.
// - Said where it couldn't come back as it was: the content moved (near it), or what it was at is gone; a note in the
//   pane, until dismissed or the pane's used.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Json, PaneCheckpoint, PaneCheckpointResult } from '@superegotools/protocol'
import { isLive } from './machine-state.ts'
import { call, has } from './client.ts'
import { readLocalState, setLocalState } from './local-state.ts'
import { useMachinesIfAny } from './state.tsx'
import { WebViewPane } from './web-view.tsx'
import { getPaneScroll, setPaneScroll } from './pane-scroll.ts'
import { agentActedAt, PaneMoved } from './pane-acts.tsx'

/** The params of the pane drawn (set by the window for each): what it shows, said with each place kept of it. */
export const PaneParams = createContext<Json | undefined>(undefined)

/** What came of going back: there, near it (the content moved: why), or not (what it was at is gone: why). */
export type ResumeOutcome = { ok: true } | { moved: string } | { gone: string }

/** A pane kind's own say over where it is and how to go back there (`usePaneResume`). */
export type PaneResumeOwner<A extends Record<string, Json>> = {
  /** The anchor's version (its `v`): one of another isn't gone back to. */
  version: number
  /** Whether what it shows is drawn, to go back into: it goes back once it is. */
  ready: boolean
  /** Where it is now, as an anchor (without `v`); none: nowhere to keep yet. */
  capture(): A | undefined
  /**
   * Go back to `anchor`, as well as it can; what came of it. `top`: how far this window had it scrolled, when it's this
   * window's own place (drawn again in its life): to put it back exactly, where what it shows is as it was.
   */
  restore(anchor: A, here: { top?: number }): ResumeOutcome | Promise<ResumeOutcome>
  /** What the user scrolls, to hear their scrolling by (a scroll with no input of theirs before it isn't theirs). */
  scroller(): HTMLElement | null
  /** It opened at a place asked for (an editor's `line`): that, not where it was left. */
  skip?: boolean
  /** The key its pixel scroll was kept under, in the window, before (`usePaneScroll`'s `sub`): read once, then dropped. */
  legacy?: string
}

type Where = { machine: string; thread: string; pane: string }
const keyOf = ({ machine, thread, pane }: Where) => `${machine}/${thread}/${pane}`

/** This page's own id, and its writes counted: the machine orders a window's writes by them. */
const newView = () => typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `v${Math.random().toString(36).slice(2)}`
let view = newView()
let seq = 0

/** Where this window had each pane, as it lives (by machine, thread and pane), and how far scrolled: drawn again, it's back there. */
const here = new Map<string, { anchor: Json; top?: number }>()
/** The version of each pane's checkpoint this window knows: what a place made while away is written over. */
const versions = new Map<string, number>()

/** A place not yet taken by the machine (made while it was away, or the window closing), kept across a reload. */
type Pending = { anchor: Json; base?: number; shows?: Json }
const PENDING = 'pane.resume.pending'
const PENDING_KEPT = 100
const pendingAll = () => readLocalState<Record<string, Pending>>(PENDING, {})
function setPending(key: string, pending: Pending | undefined) {
  const { [key]: _was, ...rest } = pendingAll()
  const next = pending ? Object.fromEntries([...Object.entries(rest), [key, pending]].slice(-PENDING_KEPT)) : rest
  setLocalState(PENDING, next, {})
}

/** A thread's checkpoints, asked once for the panes drawn together (a thread shown with three). */
const asking = new Map<string, Promise<Record<string, PaneCheckpoint>>>()
function checkpointsOf(machine: string, thread: string) {
  const key = `${machine}/${thread}`
  let asked = asking.get(key)
  if (!asked) {
    asked = call<Record<string, PaneCheckpoint>>(machine, 'pane.resume', { thread })
    asking.set(key, asked)
    const forget = () => { setTimeout(() => { if (asking.get(key) === asked) asking.delete(key) }, 1_000) }
    asked.then(forget, forget)
  }
  return asked
}

/** How long after the user's own input a scroll is theirs (a wheel's or a finger's glide goes on after it). */
const INPUT_HOLDS = 3_000
/** How long a scroll of theirs is let settle before it's kept. */
const SETTLE = 1_200

/** The live panes' writes, for the window going away: each writes where it is, if the user moved it since. */
const live = new Set<() => void>()
function leaving() { for (const write of live) write() }
if (typeof addEventListener === 'function') {
  addEventListener('pagehide', leaving)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') leaving() })
}

/**
 * Send a place to the machine; what came of it. Not taken (gone, refused): kept to send again, over the version known.
 * `shows`: the pane's params as it was made (where the machine says `pane-claim`): not kept where it shows another since.
 */
async function send(where: Where, anchor: Json, base: number | undefined, shows: Json | undefined): Promise<void> {
  const key = keyOf(where)
  let result: PaneCheckpointResult
  try {
    result = await call<PaneCheckpointResult>(where.machine, 'pane.checkpoint', { thread: where.thread, pane: where.pane, anchor, view, seq: ++seq, ...(base !== undefined ? { base } : {}), ...(shows !== undefined ? { shows } : {}) })
  } catch (error) {
    console.warn(`Keeping where pane ${where.pane} was left, for when ${where.machine} is back:`, (error as Error).message)
    setPending(key, { anchor, ...(versions.has(key) ? { base: versions.get(key)! } : {}), ...(shows !== undefined ? { shows } : {}) })
    return
  }
  setPending(key, undefined)
  if (result.taken) versions.set(key, result.version)
  // Another's since: known now, not gone to (this window stays where it is).
  else if (result.why === 'newer') versions.set(key, result.current.version)
}

/**
 * Keep and come back to where the user left a pane (see the top of this file). In a pane only; elsewhere, nothing.
 * Returns what to draw over the pane when it couldn't come back as it was (`note`), and `navigated`, for a move of the
 * user's that isn't a scroll (a file folded, a tab picked): kept once it settles.
 */
export function usePaneResume<A extends Record<string, Json>>(owner: PaneResumeOwner<A>): { note: ReactNode; navigated(): void } {
  const where = useContext(WebViewPane)
  const machines = useMachinesIfAny()
  const machine = where && machines.find((m) => m.id === where.machine)
  const resumes = has(machine, 'pane-resume')
  const connected = isLive(machine)
  // What it shows, said with each place (none to a machine that doesn't check it): {} for a pane of no params.
  const params = useContext(PaneParams)
  const shows = has(machine, 'pane-claim') ? params ?? {} : undefined
  const showsNow = useRef(shows)
  showsNow.current = shows
  const latest = useRef(owner)
  latest.current = owner
  const key = where ? keyOf(where) : ''
  const state = useRef({ seeded: false, written: '', moved: false, input: 0, timer: undefined as ReturnType<typeof setTimeout> | undefined })
  const [note, setNote] = useState<{ text: string; gone: boolean }>()
  const online = useRef(resumes && connected)
  online.current = resumes && connected

  /** Where it is now, as an anchor with its version; none when it can't say. */
  const capture = (): Json | undefined => {
    try {
      const at = latest.current.capture()
      return at && { v: latest.current.version, ...at }
    } catch (error) {
      console.error(`pane ${where?.pane}: where it is couldn't be said:`, error)
      return undefined
    }
  }
  /** Keep where it is: in this window, and (moved by the user since it was last kept) with the machine. */
  const keep = (always = false) => {
    const s = state.current
    clearTimeout(s.timer)
    s.timer = undefined
    if (!where || !s.seeded) return
    const anchor = capture()
    if (!anchor) return
    const el = latest.current.scroller()
    here.set(key, { anchor, ...(el ? { top: el.scrollTop } : {}) })
    const json = JSON.stringify(anchor)
    // Moved by the agent since the user's last input there (its reveal): where it is now isn't theirs.
    if (s.moved && (agentActedAt(where) ?? 0) > s.input) s.moved = false
    if ((!s.moved && !always) || json === s.written) return
    s.moved = false
    s.written = json
    const shows = showsNow.current
    if (online.current) void send(where, anchor, undefined, shows)
    else setPending(key, { anchor, ...(versions.has(key) ? { base: versions.get(key)! } : {}), ...(shows !== undefined ? { shows } : {}) })
  }
  const keepRef = useRef(keep)
  keepRef.current = keep
  const settle = () => {
    const s = state.current
    s.moved = true
    clearTimeout(s.timer)
    s.timer = setTimeout(() => keepRef.current(), SETTLE)
  }

  // Back where it was, once it's drawn: this window's place, else the machine's, else what's left of before.
  useEffect(() => {
    const s = state.current
    if (!where || s.seeded || !owner.ready) return
    s.seeded = true
    let alive = true
    const go = async () => {
      const mine = here.get(key)
      let anchor: Json | undefined = mine?.anchor
      if (anchor === undefined && !latest.current.skip) {
        const pending = pendingAll()[key]
        if (online.current) {
          const kept = await checkpointsOf(where.machine, where.thread).then((all) => all[where.pane], (error: Error) => {
            console.warn(`Where pane ${where.pane} was left couldn't be read:`, error.message)
            return undefined
          })
          if (kept) versions.set(key, kept.version)
          // This window's own place from before, unless another was kept since: then that, and this one dropped.
          if (pending && (kept ? pending.base === kept.version : true)) {
            anchor = pending.anchor
            void send(where, pending.anchor, kept?.version, pending.shows)
          } else {
            if (pending) setPending(key, undefined)
            anchor = kept?.anchor
          }
        } else anchor = pending?.anchor
      }
      if (!alive) return
      if (anchor === undefined || latest.current.skip) {
        // Kept by this window as pixels before (pane.scroll): once, then gone.
        const legacy = latest.current.legacy === undefined ? undefined : `${key}/${latest.current.legacy}`
        const px = legacy === undefined ? undefined : getPaneScroll(legacy)
        if (legacy !== undefined && px !== undefined) {
          setPaneScroll(legacy, 0)
          const el = latest.current.skip ? null : latest.current.scroller()
          // Again as what's in it is laid out (an editor measures itself a frame or two on).
          const apply = () => { if (el && alive) el.scrollTop = px }
          apply()
          requestAnimationFrame(() => { apply(); requestAnimationFrame(apply) })
        }
        return
      }
      const given = anchor as Record<string, Json>
      if (given.v !== latest.current.version) return
      const { v: _v, ...at } = given
      const outcome = await latest.current.restore(at as A, mine?.top !== undefined ? { top: mine.top } : {})
      if (!alive || 'ok' in outcome) return
      // Said only for another device's place, or one from before a reload: this window's own came back as it left it.
      if (mine === undefined) setNote('moved' in outcome ? { text: outcome.moved, gone: false } : { text: outcome.gone, gone: true })
    }
    go().catch((error) => console.error(`pane ${where.pane}: going back where it was left failed:`, error))
    return () => { alive = false }
  }, [owner.ready, key])

  // The user's own scrolling heard: input of theirs, then a scroll. Kept as it settles. (Once its children have drawn
  // what scrolls: their effects run before this one's.)
  useEffect(() => {
    if (!where) return
    const s = state.current
    const el = latest.current.scroller()
    const input = () => { s.input = Date.now(); setNote(undefined) }
    // Theirs: after input of theirs, and not after the agent moved it since (its reveal, scrolling as a wheel's glide ends).
    const scrolled = () => { if (Date.now() - s.input < INPUT_HOLDS && (agentActedAt(where) ?? 0) <= s.input) settle() }
    const write = () => keepRef.current()
    live.add(write)
    el?.addEventListener('wheel', input, { passive: true })
    el?.addEventListener('touchstart', input, { passive: true })
    el?.addEventListener('pointerdown', input, { passive: true })
    el?.addEventListener('keydown', input)
    el?.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      live.delete(write)
      el?.removeEventListener('wheel', input)
      el?.removeEventListener('touchstart', input)
      el?.removeEventListener('pointerdown', input)
      el?.removeEventListener('keydown', input)
      el?.removeEventListener('scroll', scrolled)
    }
  }, [key, owner.ready])
  // Leaving: where it is, as the pane still shows it (before what it's drawn in goes).
  useLayoutEffect(() => () => keepRef.current(), [key])

  // Back online: a place kept while it was away goes, over the version it knew.
  useEffect(() => {
    if (!where || !resumes || !connected) return
    const pending = pendingAll()[key]
    if (pending && state.current.seeded) void send(where, pending.anchor, pending.base, pending.shows)
  }, [resumes, connected, key])

  const shown = note && (
    <PaneMoved onDone={() => setNote(undefined)} {...(note.gone ? { error: true } : {})}>{note.text}</PaneMoved>
  )
  return { note: shown, navigated: settle }
}

/**
 * Hold `el` scrolled to `top` (or as `top` scrolls it) as what's in it is laid out (an editor measures itself, a list
 * draws its rows): each frame until it holds for a few, `frames` have gone (a second), or the user takes it over. Holds:
 * it stays put; with `there`, it's there (a list that can't place a line until it has its rows: tried until it can).
 * Whether it got there.
 */
export function holdScroll(el: HTMLElement, top: number | (() => void), { there, frames: most = 60 }: { there?: () => boolean; frames?: number } = {}): Promise<boolean> {
  return new Promise((done) => {
    let frames = 0
    let held = 0
    let last = Number.NaN
    let taken = false
    const take = () => { taken = true }
    const events = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const
    for (const type of events) el.addEventListener(type, take, { passive: true, once: true })
    const end = (got: boolean) => { for (const type of events) el.removeEventListener(type, take); done(got) }
    const step = () => {
      if (taken || !el.isConnected) return end(held > 0)
      // Placed again only while it isn't there: a list that can't place it yet says so, each time it's asked.
      if (!there || !there()) {
        if (typeof top === 'number') el.scrollTop = top
        else top()
      }
      const holds = there ? there() : Math.abs(el.scrollTop - last) < 1
      held = holds ? held + 1 : 0
      last = el.scrollTop
      if (held >= 3) return end(true)
      if (++frames < most) requestAnimationFrame(step)
      else end(held > 0)
    }
    step()
  })
}

/** Forget what this window kept in memory, as a new page would; not what it keeps in its storage (tests). */
export function resetPaneResume() {
  view = newView()
  here.clear()
  versions.clear()
  asking.clear()
  live.clear()
  seq = 0
}
