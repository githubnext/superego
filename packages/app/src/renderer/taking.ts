// Messages taken back from this computer's queue (HELD) to a box here: read first, then said to be had. The queue gives
// one back as often as it's asked (`thread.withdraw`) and drops it only when told it's safe here (`done`), so each being
// taken is on record in the window's storage before it's asked for: a window that goes meanwhile, or whose answer is
// lost, takes it up again as it's next opened, putting nothing in twice. It's said to be had once the storage has its
// words and its files. What the storage can't take is in the box for as long as this window lives, and is said to be had
// only as the very attempt that carries it arrives (`with`, attempts.ts).
import type { Attachment, Result, ThreadPlace } from '@superegotools/protocol'
import type { Dispatch } from './actions.tsx'
import { afterTyped } from './composer-items.ts'
import { readLocalState, setLocalState } from './local-state.ts'
import { pagesGone, thisPage } from './page.ts'
import { draftFiles, filesKept, setDraftFiles } from './prompt-state.ts'
import { records, since } from './records.ts'
import { giveBackNow } from './returned.ts'

const shared = { shared: true }
/** A box: where its words are kept, and its files; `thread`, whose composer it is, if it's one's. */
export type Box = { words: string; files: string; thread?: ThreadPlace }
/** `had`: the box has it, and so has the storage. `held`: this page's box alone has it. `start`: forgotten once it's all taken. */
type Taking = { id: string; at: ThreadPlace; message: string; into: Box; page: string; since: number; start?: string; had?: true; held?: true; with?: string }

const takings = records<Taking>('taking')
const idOf = (at: ThreadPlace, message: string) => `${at.machine}/${at.thread}/${message}`
const NO_ROOM = 'This window’s storage is full'
function put(one: Taking) { if (!takings.put(one)) throw new Error(`${NO_ROOM}: it stays held`) }
const taking = (at: ThreadPlace, message: string, into: Box, start?: string): Taking =>
  ({ id: idOf(at, message), at, message, into, page: thisPage(), since: since(), ...(start ? { start } : {}) })

/** What the storage can't take: in the box all the same, its message still this computer's. */
export class TooLarge extends Error {
  constructor(names: readonly string[]) { super(`${names.length ? `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'}` : 'It’s'} too large to keep if this window closes: it stays held until you send it`) }
}

const running = new Map<string, Promise<Result<'thread.withdraw'>>>()
/** Take one, or join its taking. `resumed`: what of it may be in the box already isn't put in again. */
function run(id: string, dispatch: Dispatch, resumed: boolean): Promise<Result<'thread.withdraw'>> {
  const under = running.get(id)
  if (under) return under
  // As it's on record now: one taken since it was read isn't taken again.
  const one = takings.all().find((t) => t.id === id)
  if (!one) return Promise.resolve(null)
  const taken = (async (): Promise<Result<'thread.withdraw'>> => {
    let answer: Result<'thread.withdraw'> = null
    if (!one.had) {
      // Refused or not answered, it stays on record: asked again, it's answered the same.
      answer = await dispatch('thread.withdraw', { thread: one.at.thread, submission: one.message }, { machine: one.at.machine, source: 'taken back' }) as Result<'thread.withdraw'>
      if (!answer?.returned) { takings.drop(id); return answer }
      const { content, attachments, gone = [] } = answer.returned
      const { with: _with, held: _held, ...fresh } = one
      if (!intoBox(one.into, typeof content === 'string' ? content : content.map((block) => block.text ?? '').join('\n'), attachments, resumed)) {
        // Best on record as held: failing that, what's there says it's still being taken, and it's asked for again.
        takings.put({ ...fresh, page: thisPage(), held: true })
        throw new TooLarge(attachments.map((file) => file.name))
      }
      put({ ...fresh, page: thisPage(), had: true })
      if (gone.length) console.warn(`Files of a message taken back are gone: ${gone.join(', ')}`)
    }
    await acknowledge(one, dispatch)
    return answer
  })().finally(() => running.delete(id))
  running.set(id, taken)
  return taken
}

/** Put it in the box: whether the storage has all of it. Rejects when not even the box does. */
function intoBox({ words, files, thread }: Box, text: string, attachments: Attachment[], resumed: boolean): boolean {
  const has = readLocalState(words, '', shared)
  const had = draftFiles(files)
  const more = resumed ? attachments.filter((file) => !had.some((h) => h.name === file.name && h.data === file.data)) : attachments
  const said = resumed && has.includes(text) ? '' : text.trim()
  // Its composer drawn, that takes it, with what's typed there now.
  if (!(thread && giveBackNow(thread.machine, thread.thread, { content: said, attachments: more }))) {
    if (said && !setLocalState(words, afterTyped(has, [said]), '', shared)) {
      setLocalState(words, has, '', shared)
      throw new Error(`${NO_ROOM}: it comes back once there’s room, as the app’s next opened`)
    }
    if (more.length) setDraftFiles(files, [...had, ...more])
  }
  return readLocalState(words, '', shared).includes(said) && filesKept(files)
}

/** Between tries to say it's had, ms; then as the window's next opened. */
const AGAIN = [1_000, 5_000]
async function acknowledge(one: Taking, dispatch: Dispatch) {
  for (let tries = 0; ; tries++) {
    try {
      await dispatch('thread.withdraw', { thread: one.at.thread, submission: one.message, done: true }, { machine: one.at.machine, source: 'taken back' })
      break
    } catch (error) {
      if (tries === AGAIN.length) throw error
      await new Promise((resolve) => setTimeout(resolve, AGAIN[tries]))
    }
  }
  takings.drop(one.id)
  if (one.start && !takings.all().some((t) => t.start === one.start)) await dispatch('thread.forget', { thread: one.start }, { machine: 'local', source: 'taken back' })
}

/** Take one message back into a box: what the queue answered. Rejects with why not, or `TooLarge`: it's there, but not said to be had. */
export function takeBackInto(at: ThreadPlace, message: string, into: Box, dispatch: Dispatch): Promise<Result<'thread.withdraw'>> {
  const one = taking(at, message, into)
  try { put(one) } catch (error) { return Promise.reject(error as Error) }
  return run(one.id, dispatch, false)
}

/** Take all of a start's back, in order, then forget it: those being taken already (in this window, or one gone) among them. */
export async function takeAllBackInto(start: string, messages: readonly string[], into: Box, dispatch: Dispatch) {
  const at = { machine: 'local', thread: start }
  const before = takings.all().filter((t) => t.start === start)
  const fresh = messages.filter((message) => !before.some((t) => t.message === message)).map((message) => taking(at, message, into, start))
  // On record before the first is asked for: the start isn't forgotten until there's none left.
  for (const one of fresh) put(one)
  if (!before.length && !fresh.length) return void await dispatch('thread.forget', { thread: start }, { machine: 'local', source: 'taken back' })
  const large: string[] = []
  for (const one of [...before.filter((t) => !(t.held && t.page === thisPage())), ...fresh]) {
    try { await run(one.id, dispatch, before.includes(one)) } catch (error) { if (error instanceof TooLarge) large.push(error.message); else throw error }
  }
  if (large.length) throw new Error(large.join('; '))
}

// ── Sent, what only the box had ───────────────────────────────────────────────────────────────────────────────────
/** Attempt `id` carries what the box alone has now. */
export function bind(files: string, id: string) {
  for (const one of takings.all()) if (one.held && !one.with && one.page === thisPage() && one.into.files === files) takings.put({ ...one, with: id })
}
/** It didn't arrive, and is in the box again. */
export function letGo(id: string) { for (const { with: attempt, ...one } of takings.all()) if (attempt === id) takings.put(one) }
/** It arrived, or the user wants no more of it: what it carried is had. */
export function arrived(id: string, dispatch: Dispatch) {
  for (const one of takings.all()) {
    if (one.with === id) acknowledge(one, dispatch).catch((error: unknown) => console.error(`Saying a message taken back is had failed (${one.id}): it's asked for again as the window's next opened`, error))
  }
}

/** What a window that's gone was taking: taken up from where it was, one after another. */
export async function takeUp(dispatch: Dispatch): Promise<void> {
  const left = takings.all()
  const gone = await pagesGone(left)
  const failed: string[] = []
  for (const one of left) {
    if (!gone.has(one.page)) continue
    try { await run(one.id, dispatch, true) } catch (error) {
      console.error(`Taking a message back (${one.id}) failed`, error)
      failed.push((error as Error).message)
    }
  }
  if (failed.length) throw new Error([...new Set(failed)].join('; '))
}
