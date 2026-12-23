// What the agent can do in an open pane, as the pane's kind's owner says (`PaneKindAbout`'s `read` and `acts`): read
// what it shows (`pane_read`), and act in it (`pane_act`: an editor's `reveal`, a diff's), in the window that draws it.
// The daemon checks what it can (the pane is the thread's, its kind is shown there and not private, the act is one its
// owner declares, its args fit the owner's schema), then asks the windows drawing the pane (`pane.act`, a notification
// to each window of the user's, the one the user is in first, one at a time, each by its own id: `window`). The one
// that draws it takes it at once (`pane.answer` with `claim: 'take'`, by the request's id: only those told it know it),
// and only once the machine says it's still the one asked does it act, then answers; so no act is done twice, however
// late a window wakes. One asked by its id that doesn't draw it passes (`claim: 'pass'`): the next is asked at once.
// A window older than that (no `pane-claim`) answers in one go, within the short wait, or not at all.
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
 * `window`: the one window asked, by the id it gives in `client.view` (`WindowView.window`): the others on the same
 * connection (the desktop app's windows share one) say nothing. None: every window that hears it may take it (one
 * that never said its id), the first to take it doing it.
 */
export type PaneActRequest = { request: string; thread: string; pane: string; act: string; args?: Json; rev?: string; by: 'agent' | 'user'; window?: string }

/**
 * (`pane-claim`) What a window asked says before it acts (`pane.answer`'s `claim`): `take`, it draws the pane and will do
 * it (answered `{ taken }`: only if still the one asked does it act); `pass`, asked by its id, it doesn't draw it.
 */
export type PaneActClaim = 'take' | 'pass'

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

/**
 * How long a window asked has to take the act (`claim: 'take'`), or, older (no `pane-claim`), to answer it: past it, it's
 * taken as not drawing the pane (gone to sleep), and the next is asked. Only "does anyone draw it": once taken, the act
 * has `PANE_ACT_DONE` to finish (an owner's handler may wait on a patch or a file). A conformance check timing an owner's
 * handler holds it to `PANE_ACT_DONE`, not this.
 */
export const PANE_ACT_WAIT = 2_500

/**
 * How long a window that took an act has to finish it and answer: past it, the asker is told it may yet be done there,
 * and no other window is asked.
 */
export const PANE_ACT_DONE = 30_000

/** At most this much of an answer's `text`, and of a refusal's `message`: a window clips what's longer (`clipAnswer`). */
export const PANE_ANSWER_CHARS = 20_000
export const PANE_REFUSAL_CHARS = 2_000

/** An answer as it's sent: its text, or its refusal's message, cut short where it's past its size, and said so. */
export function clipAnswer(answer: PaneActAnswer): PaneActAnswer {
  const clip = (text: string, size: number) => {
    const more = '\n… (cut short)'
    return text.length > size ? `${text.slice(0, size - more.length)}${more}` : text
  }
  return answer.ok ? { ...answer, text: clip(answer.text, PANE_ANSWER_CHARS) } : { ...answer, message: clip(answer.message, PANE_REFUSAL_CHARS) }
}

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
