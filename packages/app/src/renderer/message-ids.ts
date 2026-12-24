// What the user sent and isn't known to have arrived: each message, and each thread asked for, an attempt of its own by
// the id it was first sent with (`requestId`), under what it was sent from (`key`: a thread's composer, a draft). It's
// kept in the window's storage until its own answer comes, so several may be on their way at once, from one box or from
// two windows. One that came back, or whose window went with it on its way, is in the box again: sent again unchanged,
// it's the same one, asked for exactly as it was the first time, and a machine that took it then answers for that.
// Anything else sent from there is another, and lets go of the ones that came back.
import { newId } from './new-id.ts'
import type { Attachment, ThreadPlace } from '@superegotools/protocol'
import { readLocalState, setLocalState } from './local-state.ts'

/** The words and files that went, to put back in the box if the window goes before there's an answer. `lost`: files too large to keep, by name. */
export type Draft = { text: string; files: Attachment[]; lost?: string[] }
/**
 * `of`: what it was, in brief. `ask`: how it was asked for, all but its files. `page`: the page it's on its way from.
 * `back`: it's in the box again (nothing of it is kept but this, the box has the rest).
 */
export type Attempt<Ask = unknown> = { id: string; of: string; at: number; page: string; ask: Ask; draft?: Draft; back?: true }

const shared = { shared: true }
const kept = (key: string) => `sent.${key}`

/** The most characters of files kept in the window's storage with one draft: it holds some 5 million in all, for everything. */
export const FILES_KEPT = 1_500_000
export const fits = (files: readonly Attachment[]) => files.reduce((sum, file) => sum + file.data.length, 0) <= FILES_KEPT

/** A string's print, 53 bits of it (cyrb53): enough to tell one edit of a message from another. */
function print(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return `${text.length}.${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}`
}

// ── The page ──────────────────────────────────────────────────────────────────────────────────────────────────────
// Whether the page something was sent from is still there, waiting for its answer: each holds a lock by its name for as
// long as it lives. Where there are none (a page served over plain http), the page this one came in the place of is gone
// (the tab's own storage says which), and any other is taken for gone after a minute.
const GONE_AFTER = 60_000
const lockOf = (page: string) => `superego.page.${page}`
const replaced = new Set<string>()
let page = '', leave = () => {}
function arrive() {
  page = newId()
  try {
    const before = sessionStorage.getItem('superego.page')
    if (before) replaced.add(before)
    sessionStorage.setItem('superego.page', page)
  } catch { /* No storage for the tab: a minute then, as for any other's. */ }
  const gone = new Promise<void>((resolve) => { leave = resolve })
  globalThis.navigator?.locks?.request(lockOf(page), () => gone).catch((error: unknown) => console.warn('This page couldn’t say it’s here', error))
}
arrive()
export const thisPage = () => page
/** Which of these pages are gone, given when something was last heard of each. */
export async function pagesGone(pages: readonly { page: string; at: number }[]): Promise<Set<string>> {
  const others = pages.filter((p) => p.page !== page)
  if (!others.length) return new Set()
  const locks = globalThis.navigator?.locks
  const held = locks && new Set((await locks.query()).held?.map((lock) => lock.name))
  return new Set(others.filter((p) => held ? !held.has(lockOf(p.page)) : replaced.has(p.page) || p.at + GONE_AFTER < Date.now()).map((p) => p.page))
}

// ── Attempts ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** This page's on their way: under which key, and their words and files whole, however large. */
const mine = new Map<string, { key: string; draft?: Draft | undefined }>()
/** Where a key's attempts went as its thread did (`moveAttempts`). */
const went = new Map<string, { key: string; to: ThreadPlace }>()

/** Read each time: another window writes it too. */
const list = (key: string): Attempt[] => { const all = readLocalState<unknown>(kept(key), [], shared); return Array.isArray(all) ? all as Attempt[] : [] }
const save = (key: string, all: Attempt[]) => { setLocalState<Attempt[]>(kept(key), all, [], shared) }

/**
 * Send something from `key`: `what`, all that makes it this one (JSON), and how it's asked for (`ask`; its first way,
 * for one that's sent again). `again`: which of those before it may be the same: one that came `back` to the box, or,
 * where a box is only emptied by an answer, `any`.
 */
export function begin<Ask>(key: string, what: unknown, { ask, draft, again }: { ask: Ask; draft: Draft; again: 'back' | 'any' }): { id: string; ask: Ask; repeated: boolean } {
  const of = print(JSON.stringify(what))
  const all = list(key)
  const before = all.find((a) => a.of === of && (again === 'any' || a.back)) as Attempt<Ask> | undefined
  const attempt: Attempt<Ask> = { id: before?.id ?? newId(), of, at: Date.now(), page, ask: before?.ask ?? ask }
  mine.set(attempt.id, { key, draft })
  const small = fits(draft.files) ? draft : { text: draft.text, files: [], lost: draft.files.map((file) => file.name) }
  save(key, [...all.filter((a) => a.id !== attempt.id && !a.back && again === 'back'), { ...attempt, draft: small }])
  return { id: attempt.id, ask: attempt.ask, repeated: before !== undefined }
}

const keyNow = (id: string) => mine.get(id)?.key
/** Its answer came: that it arrived, or that it surely didn't. The others from there stand as they are. */
export function settle(id: string) {
  const key = keyNow(id)
  mine.delete(id)
  if (key !== undefined) save(key, list(key).filter((a) => a.id !== id))
}

/** No answer came, and it's in the box again: the same one if it's sent again as it is. */
export function cameBack(id: string) {
  const key = keyNow(id)
  mine.delete(id)
  if (key !== undefined) save(key, list(key).map((a) => { if (a.id !== id) return a; const { draft: _draft, ...rest } = a; return { ...rest, back: true } }))
}

/** Errors that say nothing of whether it arrived: its link or its machine went before the answer. Any other says it didn't. */
const UNANSWERED = new Set(['disconnected', 'undecided', 'closed', 'restarting', 'timeout', 'internal', 'error'])
export const unanswered = (error: unknown) => { const kind = (error as { kind?: string } | undefined)?.kind; return kind === undefined || UNANSWERED.has(kind) }

/** What was on its way from there as its window went: the caller's to put back in the box, in the order it was sent. */
export async function leftOver(key: string): Promise<Draft | undefined> {
  const waiting = list(key).filter((a) => a.draft && !a.back)
  if (!waiting.length) return undefined
  const gone = await pagesGone(waiting)
  // As it's now: another window may have taken them meanwhile.
  const now = list(key)
  const left = now.filter((a) => a.draft && !a.back && gone.has(a.page))
  if (!left.length) return undefined
  save(key, now.map((a) => { if (!left.includes(a)) return a; const { draft: _draft, ...rest } = a; return { ...rest, back: true } }))
  const lost = left.flatMap((a) => a.draft!.lost ?? [])
  return { text: left.map((a) => a.draft!.text).filter(Boolean).join('\n\n'), files: left.flatMap((a) => a.draft!.files), ...(lost.length ? { lost } : {}) }
}

/** The last thing asked for from there that isn't known to have come to anything. */
export const unresolved = <Ask>(key: string) => list(key).at(-1) as Attempt<Ask> | undefined

/** A thread is somewhere else now: what's on its way to it is that one's, and comes back there if it does. */
export function moveAttempts(from: string, to: string, at: ThreadPlace) {
  went.set(from, { key: to, to: at })
  for (const one of mine.values()) if (one.key === from) one.key = to
  const all = list(from)
  if (!all.length) return
  save(to, [...list(to).filter((a) => !all.some((b) => b.id === a.id)), ...all])
  save(from, [])
}
/** Where a key's thread is, if it moved since. */
export const movedTo = (key: string): ThreadPlace | undefined => { let at: ThreadPlace | undefined; for (let to = went.get(key); to; to = went.get(to.key)) at = to.to; return at }

/** The page gone, and a new one in its place (tests). */
export function resetMessageIds() {
  mine.clear()
  went.clear()
  leave()
  arrive()
}
