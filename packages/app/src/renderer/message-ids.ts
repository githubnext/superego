// Which message it is, for a machine that may have had it already. Each message (and each thread asked for) gets an id
// as it's first sent (`requestId`), kept with its draft until it's known to have arrived: across a failure, and across
// the window going meanwhile. Sent again unchanged, it's the same one, and a machine that took it the first time
// answers for that; changed at all, it's another.
import type { Attachment } from '@superegotools/protocol'
import { setLocalState, readLocalState } from './local-state.ts'

/** What went with it: its words and files, to put back in the box if the window goes before it's known to have arrived. */
export type Draft = { text: string; files: Attachment[] }
/** `of`: what it was, in brief. `draft`: only while it's on its way, or was when the window went. */
type Sent = { id: string; of: string; draft?: Draft }

const shared = { shared: true }
const kept = (key: string) => `sent.${key}`
/** This page's, too large for the storage or not: what's kept there is for the next one. */
const here = new Map<string, Sent>()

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

const sentOf = (key: string): Sent | null => here.get(key) ?? readLocalState<Sent | null>(kept(key), null, shared)
function keep(key: string, sent: Sent | null) {
  if (sent) here.set(key, sent)
  else here.delete(key)
  // Without files too large to keep: its id and words still are.
  setLocalState(kept(key), sent?.draft && !fits(sent.draft.files) ? { ...sent, draft: { ...sent.draft, files: [] } } : sent, null, shared)
}

/**
 * The id of what `key`'s draft sends now: `what`, all that makes it this message (JSON). `draft`, its words and files,
 * kept until `arrived` or `cameBack`.
 */
export function sending(key: string, what: unknown, draft?: Draft): string {
  const of = print(JSON.stringify(what))
  const was = sentOf(key)
  const id = was?.of === of ? was.id : crypto.randomUUID()
  keep(key, { id, of, ...(draft ? { draft } : {}) })
  return id
}

/** It arrived: the next one from there is another. */
export const arrived = (key: string) => keep(key, null)

/** It didn't, as far as is known, and is in the box again: its id is kept, for the same one sent again. */
export function cameBack(key: string) {
  const was = sentOf(key)
  if (was) keep(key, { id: was.id, of: was.of })
}

/** What was on its way as the window last went, if anything was: the caller's to put back in the box. */
export function leftOver(key: string): Draft | undefined {
  // Sent from this page, it's still being waited for.
  if (here.has(key)) return undefined
  const draft = sentOf(key)?.draft
  if (draft) cameBack(key)
  return draft
}

/** Forget what this page sent, as a reload does (tests). */
export const resetMessageIds = () => here.clear()
