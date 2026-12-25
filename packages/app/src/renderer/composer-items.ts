// What's put in a thread's composer from elsewhere (a pane: an element picked in a Browser pane's page), to go with its
// next message: a chip each over the box, beside the files attached there, and their files sent with the message. Kept
// in the window by thread, as long as it's open (switching threads doesn't lose them), until they're sent or removed.
import { newId } from './new-id.ts'
import { useSyncExternalStore, type ReactNode } from 'react'
import type { Attachment } from '@superegotools/protocol'

/**
 * Something for a thread's next message, as one chip in its composer: `icon` and `label` on it (no icon: the first image
 * of `files` as its thumbnail), and on hover that image larger and `detail`. Sent, its `files` go with the message as
 * attachments (a text file's words to the agent inline, an image as an image), in order.
 */
export type ComposerItem = {
  label: string
  icon?: ReactNode
  /** More of what it is, shown on hover: a few short lines, set as code. */
  detail?: string
  files: Attachment[]
  /**
   * (API ^5.99) What it writes at the head of the message as it's sent (a reference its extension reads there: `@decision:D9`),
   * which its extension draws as a chip on the sent one (`composer.sentWith`). One of the same words is put in once.
   */
  words?: string
}

/** An item as the composer holds it: with an id of its own. */
export type HeldItem = ComposerItem & { id: string }

type Where = { machine: string; thread: string }
const keyOf = ({ machine, thread }: Where) => `${machine}/${thread}`
const held = new Map<string, HeldItem[]>()
const listeners = new Set<() => void>()
/** The thread whose composer is to take the keyboard, for the composer to see as it changes. */
let focusAsked: { key: string; at: number } | undefined
const NONE: HeldItem[] = []
const changed = () => { for (const listener of listeners) listener() }

/**
 * Put `item` in the composer of `thread` on `machine`, after what's there, and give that composer the keyboard (once
 * it shows, if it doesn't yet). `start` (API ^5.99): how the message starts, where nothing's typed yet ("Do this instead: ").
 *
 * ```ts
 * addToComposer({ machine: machine.id, thread: thread.id }, { label: '<button.primary>', files: [shot] })
 * ```
 */
export function addToComposer(where: Where, item: ComposerItem, { start }: { start?: string } = {}) {
  const key = keyOf(where)
  const now = held.get(key) ?? []
  if (!item.words || !now.some((i) => i.words === item.words)) held.set(key, [...now, { ...item, id: newId() }])
  if (start) started.set(key, start)
  focusAsked = { key, at: Date.now() }
  changed()
}

/** Words put in a thread's draft from elsewhere, by key, for its composer to take: inserted where the caret was, or written after what's typed. */
const inserted = new Map<string, string[]>()
const written = new Map<string, string[]>()
/** How a thread's next message starts, by key, unless something's typed. */
const started = new Map<string, string>()
/** `text` waiting in `words` for the thread's composer, which is asked to take the keyboard. */
function put(words: Map<string, string[]>, where: Where, text: string) {
  const key = keyOf(where)
  words.set(key, [...words.get(key) ?? [], text])
  focusAsked = { key, at: Date.now() }
  changed()
}
/** What waits in `words` for the thread's composer, taken. */
function take(words: Map<string, string[]>, where: Where): string[] {
  const key = keyOf(where)
  const texts = words.get(key) ?? []
  words.delete(key)
  return texts
}

/**
 * Put `text` in the draft of `thread` on `machine`, where its caret was left (in place of what was selected; after
 * what's typed, if it never had one), and give its composer the keyboard (once it shows, if it doesn't yet): an
 * identifier picked in Inspect mode, a pane's mention (`usePaneMention`), say.
 */
export function insertInComposer(where: Where, text: string) {
  put(inserted, where, text)
}

/**
 * Write `text` in the draft of `thread` on `machine` to send again or change: its own paragraph after what's typed, the
 * caret after it, and its composer given the keyboard (once it shows, if it doesn't yet: a thread just forked, say).
 */
export function writeInComposer(where: Where, text: string) {
  put(written, where, text)
}

/** What `writeInComposer` wrote in the thread's draft since it was last asked: the composer takes it into the draft. */
export const takeWritten = (where: Where) => take(written, where)

/** Whether the thread's message is still to start as `addToComposer` said. */
export const hasStart = (where: Where) => started.has(keyOf(where))

/** What `addToComposer` starts the thread's message with, taken: none once. */
export function takeStart(where: Where): string | undefined {
  const start = started.get(keyOf(where))
  started.delete(keyOf(where))
  return start
}

/** `typed` with `texts` after it, each its own paragraph. */
export const afterTyped = (typed: string, texts: readonly string[]) => [typed.trim() ? typed.trimEnd() : '', ...texts].filter(Boolean).join('\n\n')

/** What's typed with the items' own words before it, as it's sent. */
export const withWords = (items: readonly ComposerItem[], typed: string) => [...items.flatMap((i) => i.words ?? []), typed].filter(Boolean).join(' ')

/** What `insertInComposer` put in the thread's draft since it was last asked: the composer takes it into the draft. */
export const takeInserted = (where: Where) => take(inserted, where)

/**
 * `typed` with `words` put in from `start` to `end` (what was selected goes), a space from the word before and one
 * after (as a completion leaves it, to type on), and where the caret goes: after that space.
 */
export function insertWords(typed: string, start: number, end: number, words: string): { text: string; caret: number } {
  const from = Math.max(0, Math.min(start, typed.length))
  const to = Math.max(from, Math.min(end, typed.length))
  const before = typed.slice(0, from)
  const after = typed.slice(to)
  const put = `${before && !/\s$/.test(before) ? ' ' : ''}${words}${/^\s/.test(after) ? '' : ' '}`
  return { text: before + put + after, caret: from + put.length + (/^ /.test(after) ? 1 : 0) }
}

/** Set what a thread's composer holds: taken off as it's sent or removed, put back when sending failed. */
export function setComposerItems(where: Where, items: HeldItem[]) {
  const key = keyOf(where)
  if (items.length) held.set(key, items)
  else held.delete(key)
  changed()
}

/** What a thread's composer holds now. */
export const composerItems = (where: Where): HeldItem[] => held.get(keyOf(where)) ?? NONE

/** The thread's composer has taken the keyboard it was asked to: not again, as it's drawn anew. */
export function focusTaken(where: Where) {
  if (focusAsked?.key !== keyOf(where)) return
  focusAsked = undefined
  changed()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** What a thread's composer holds now, as it changes. */
export const useComposerItems = (where: Where) => useSyncExternalStore(subscribe, () => composerItems(where))

/** When the thread's composer was last asked to take the keyboard (by `addToComposer`), as it changes; 0 if never. */
export const useFocusAsked = (where: Where) => useSyncExternalStore(subscribe, () => focusAsked?.key === keyOf(where) ? focusAsked.at : 0)
