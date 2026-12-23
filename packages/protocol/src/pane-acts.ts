// What the agent can do in an open pane, as the pane's kind's owner says (`PaneKindAbout`'s `read` and `acts`): read
// what it shows (`pane_read`), and act in it (`pane_act`: an editor's `reveal`, a diff's), in the window that draws it.
// The daemon checks what it can (the pane is the thread's, its kind is shown there and not private, the act is one its
// owner declares, its args fit the owner's schema), then asks the windows drawing the pane (`pane.act`, a notification
// to each window of the user's, the most recently active first, one at a time); the one that draws it answers
// (`pane.answer`, with the request's id: only those told it know it), and a window that doesn't draw it says nothing.
// What it does there is the owner's handler, the same one the user's keys call (`by`: whose it is). A handler never
// takes the keyboard nor opens another pane: it moves what the pane shows, marks it, and says so.
import type { JsonSchema } from '@earendil-works/pi-schema'
import type { Json } from './settings.ts'

/** (API ^5.93) An act an owner offers on its kind's open panes: what it does and the args it takes (`params`). */
export type PaneActAbout = { about: string; params?: JsonSchema }

/** What reading a pane is asked as (`pane_read`): not an act an owner can declare. */
export const PANE_READ = 'read'

/**
 * Asked of the windows drawing a pane (`pane.act`): `act`, `read` or one of the kind's `acts`, with its `args` as the
 * owner's schema took them. `rev`: the version of what it shows the asker last read (`PaneActAnswer.rev`): a pane that
 * shows another refuses (`stale`). `by`: the agent's, or the user's (the command line's, outside a thread's shell).
 */
export type PaneActRequest = { request: string; thread: string; pane: string; act: string; args?: Json; rev?: string; by: 'agent' | 'user' }

/**
 * Why a window refused an act: `stale` (it shows another version than `rev`), `dirty` (edits there not yet saved: its
 * lines may not be the file's), `busy` (the user is working in it: the keyboard's there), `invalid` (args it can't
 * do: a line past the end, a file not in the diff), `failed` (it went wrong: said why).
 */
export type PaneActRefusal = 'stale' | 'dirty' | 'busy' | 'invalid' | 'failed'

/**
 * A window's answer (`pane.answer`): done, said in `text` for the agent (`rev`, the version it shows now; `shown`,
 * whether the pane is on screen there), or refused, and why.
 */
export type PaneActAnswer =
  | { ok: true; text: string; rev?: string; shown?: boolean }
  | { ok: false; refused: PaneActRefusal; message: string }

/** How long a window has to answer for a pane it draws: past it, the next is asked, and none is taken as not drawing it. */
export const PANE_ACT_WAIT = 2_500

/** A version of a text (cyrb53, base 36): what a pane says it shows, to be given back as `rev`. */
export function revOf(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}
