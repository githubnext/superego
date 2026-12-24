// What the user sent (a message, a thread to start) until it's known what became of it: each an attempt on record of its
// own, with its id (`requestId`), its words and files, and the very call it was made with. Answered, it's gone. Refused, it
// didn't arrive: its words go back to the box, as they always have. Never answered (the link dropped, the window closed),
// nobody knows: it stays, listed where it was sent from (unsent.tsx), to be sent again as it is (the same call and id, so
// what took it the first time answers for that), taken back to the box, or dismissed. Nothing about one says anything of
// another, nor of what's in the box.
import { useEffect, useSyncExternalStore } from 'react'
import type { Attachment, Json, ThreadPlace } from '@superegotools/protocol'
import type { Dispatch } from './actions.tsx'
import { errorWords } from './each-thread.ts'
import { newId } from './new-id.ts'
import { pagesGone, resetPage, thisPage } from './page.ts'
import { fits } from './prompt-state.ts'
import { records, since } from './records.ts'
import { arrived, bind, letGo } from './taking.ts'

/** The call as it was made, but for its files and id. */
export type Call = { machine: string; method: 'thread.send' | 'thread.start'; params: Record<string, Json> }
export type Attempt = {
  id: string
  /** Where it was sent from: a thread's composer (`sentFrom`), a draft, New thread. */
  key: string
  since: number
  /** The page it's on its way from, or was last. */
  page: string
  /** `unknown`: no answer came. `refused`: it wasn't taken, and the box it's from isn't there to take it back. `why`, either way. */
  state: 'going' | 'unknown' | 'refused'
  why?: string
  call: Call
  files: Attachment[]
  /** Its files are gone with the page: too large to keep, by name. It can't be sent again as it was. */
  lost?: string[]
  /** What whoever sent it needs once it's there. */
  note?: Json
}

const stored = records<Attempt>('attempt')
/** This page's, whole however large; `kept`: the storage has it too, so gone from there it's settled in another window. */
const mine = new Map<string, { attempt: Attempt; kept: boolean }>()

function all(): Attempt[] {
  const there = stored.all()
  for (const [id, { kept, attempt }] of mine) if (kept && attempt.state !== 'going' && !there.some((a) => a.id === id)) mine.delete(id)
  // As this page has it, whole; unless another window has asked for it again since.
  return [...there.map((a) => { const own = mine.get(a.id)?.attempt; return own?.page === a.page ? own : a }),
    ...[...mine.values()].flatMap(({ attempt }) => there.some((a) => a.id === attempt.id) ? [] : [attempt])].sort((a, b) => a.since - b.since)
}
const find = (id: string) => all().find((a) => a.id === id)

function put(attempt: Attempt) {
  const without = { ...attempt, files: [], ...(attempt.files.length ? { lost: attempt.files.map((file) => file.name) } : {}) }
  // Without its files rather than not at all: its words, and which it had.
  const kept = (fits(attempt.files) && stored.put(attempt)) || stored.put(without)
  if (attempt.page === thisPage()) mine.set(attempt.id, { attempt, kept })
  changed()
}
function drop(id: string) { mine.delete(id); stored.drop(id); changed() }

/** Errors that say nothing of whether it was done: the link went under it, or what took it failed on the way. Any other refused it. */
const UNKNOWN = new Set(['undecided', 'closed', 'timeout', 'internal', 'error'])
export function isUnknown(error: unknown): boolean {
  const { kind, data } = (error ?? {}) as { kind?: string; data?: { threadNotCreated?: boolean } }
  return kind !== undefined && UNKNOWN.has(kind) && !data?.threadNotCreated
}

/** On record from here: what it carries of `box` (its files' key) that's still held for the user goes with it (taking.ts). */
export function begin(key: string, call: Call, files: Attachment[], { box, note }: { box?: string; note?: Json } = {}): string {
  const id = newId()
  put({ id, key, since: since(), page: thisPage(), state: 'going', call, files, ...(note !== undefined ? { note } : {}) })
  if (box) bind(box, id)
  return id
}

/**
 * Make its call. Answers with what it answered; nothing, when nobody knows: it's listed. Rejects when it was refused, its
 * words the caller's to put back; `gone`, the caller isn't there to: it's listed then too. `again`: it was asked before, so a
 * refusal now doesn't say it didn't arrive then: it stays, with why.
 */
export async function ask<R>(dispatch: Dispatch, id: string, source: string, { gone, again = false }: { gone?: () => boolean; again?: boolean } = {}): Promise<{ answer: R } | undefined> {
  const was = find(id)
  // Settled in another window meanwhile.
  if (!was) return undefined
  const { why: _why, ...attempt } = was
  put({ ...attempt, state: 'going', page: thisPage() })
  const { machine, method, params } = attempt.call
  try {
    const answer = await dispatch(method, { ...params, ...(attempt.files.length ? { attachments: attempt.files } : {}), requestId: id }, { machine, source }) as R
    drop(id)
    arrived(id, dispatch)
    return { answer }
  } catch (error) {
    const unknown = again || isUnknown(error)
    // As it is now: its thread may be somewhere else since.
    const now = find(id)
    if (!unknown && !gone?.()) { drop(id); letGo(id); throw error }
    console.error(`${method} on ${machine}: ${unknown ? 'not known to have been done' : 'refused'}`, error)
    if (now) put({ ...now, state: unknown ? 'unknown' : 'refused', why: errorWords(error) })
    return undefined
  }
}

/** The user has its words and files again, or wants no more of it. */
export function takeOff(id: string): Attempt | undefined { const attempt = find(id); drop(id); letGo(id); return attempt }
export function dismiss(id: string, dispatch: Dispatch) { drop(id); arrived(id, dispatch) }

/** What was sent from `from` is `to`'s now: as a draft moves, or (given where) a start becomes a thread. */
export function moveAttempts(from: string, to: string, at?: ThreadPlace) {
  for (const attempt of all()) {
    if (attempt.key !== from) continue
    const { call } = attempt
    put({ ...attempt, key: to, ...(at ? { call: { ...call, machine: at.machine, params: { ...call.params, thread: at.thread } } } : {}) })
  }
}

// ── As it's drawn ─────────────────────────────────────────────────────────────────────────────────────────────────
const listeners = new Set<() => void>()
let shown: Attempt[] | undefined
function changed() { shown = undefined; for (const listener of listeners) listener() }
const elsewhere = (event: StorageEvent) => { if (stored.is(event)) changed() }
function subscribe(listener: () => void) {
  if (!listeners.size) { shown = undefined; addEventListener('storage', elsewhere) }
  listeners.add(listener)
  return () => { listeners.delete(listener); if (!listeners.size) removeEventListener('storage', elsewhere) }
}

/** Those sent from `key` that aren't settled, oldest first; one whose page went while it was on its way is unknown from then. */
export function useAttempts(key: string): Attempt[] {
  const every = useSyncExternalStore(subscribe, () => shown ??= all())
  const here = every.filter((a) => a.key === key)
  const left = here.filter((a) => a.state === 'going' && a.page !== thisPage())
  useEffect(() => {
    if (!left.length) return
    void pagesGone(left).then((gone) => {
      for (const { id } of left) {
        const now = find(id)
        if (now?.state === 'going' && gone.has(now.page)) put({ ...now, state: 'unknown', why: 'The window closed before it was answered' })
      }
    })
  }, [left.map((a) => a.id).join()])
  return here
}

/** Forget what this page holds, as a reload does (tests). */
export function resetAttempts() { mine.clear(); resetPage(); changed() }
