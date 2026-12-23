// Messages taken back from this computer's queue (HELD) to a box here: read first, then said to be had. The queue gives
// one back as often as it's asked (`thread.withdraw`) and drops it only when told it's safe here (`done`), so what's
// being taken is on record in the window's storage before it's asked for: a window that goes meanwhile, or whose answer
// is lost, takes it up again as it's next opened, putting nothing in twice. What the storage can't hold (large files) is
// in the box for as long as this window lives, and isn't said to be had until the box is sent.
import type { Attachment, Result, ThreadPlace } from '@superegotools/protocol'
import type { Dispatch } from './actions.tsx'
import { afterTyped } from './composer-items.ts'
import { readLocalState, setLocalState } from './local-state.ts'
import { pagesGone, thisPage, unanswered } from './message-ids.ts'
import { draftFiles, filesKept, setDraftFiles } from './prompt-state.ts'
import { giveBackNow } from './returned.ts'

const shared = { shared: true }
/** A box: where its words are kept, and its files; `thread`, whose composer it is, if it's one's. */
export type Box = { words: string; files: string; thread?: ThreadPlace }
/** `had`: the box has it, and so has the storage. `held`: the box has it, the storage can't. `start`: forgotten once it's all taken. */
type Taking = { at: ThreadPlace; id: string; into: Box; page: string; since: number; start?: string; had?: true; held?: true }

const KEY = 'taking'
const all = () => readLocalState<Taking[]>(KEY, [], shared)
const same = (a: Pick<Taking, 'at' | 'id'>, b: Pick<Taking, 'at' | 'id'>) => a.id === b.id && a.at.machine === b.at.machine && a.at.thread === b.at.thread
const put = (one: Taking) => { setLocalState(KEY, [...all().filter((t) => !same(t, one)), one], [], shared) }
const drop = (one: Taking) => { setLocalState(KEY, all().filter((t) => !same(t, one)), [], shared) }

/** Files the storage can't keep: in the box all the same, their message still this computer's. */
export class TooLarge extends Error {
  constructor(names: readonly string[]) { super(`${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} too large to keep if this window closes: it stays held until you send it`) }
}

const running = new Map<string, Promise<Result<'thread.withdraw'>>>()
/** Take one, or join its taking. `resumed`: what of it may be in the box already isn't put in again. */
function run(asked: Taking, dispatch: Dispatch, resumed: boolean): Promise<Result<'thread.withdraw'>> {
  const key = JSON.stringify([asked.at, asked.id])
  const under = running.get(key)
  if (under) return under
  // As it's on record now: one taken since it was read isn't taken again.
  const one = all().find((t) => same(t, asked))
  if (!one) return Promise.resolve(null)
  const taken = (async (): Promise<Result<'thread.withdraw'>> => {
    let answer: Result<'thread.withdraw'> = null
    if (!one.had) {
      try {
        answer = await dispatch('thread.withdraw', { thread: one.at.thread, submission: one.id }, { machine: one.at.machine, source: 'taken back' }) as Result<'thread.withdraw'>
      } catch (error) {
        // Refused, it isn't being taken; not answered, it may be.
        if (!unanswered(error)) drop(one)
        throw error
      }
      if (!answer?.returned) { drop(one); return answer }
      const { content, attachments, gone = [] } = answer.returned
      intoBox(one.into, typeof content === 'string' ? content : content.map((block) => block.text ?? '').join('\n'), attachments, resumed)
      if (!filesKept(one.into.files)) {
        put({ ...one, page: thisPage(), held: true })
        throw new TooLarge(attachments.map((file) => file.name))
      }
      put({ ...one, page: thisPage(), had: true })
      if (gone.length) console.warn(`Files of a message taken back are gone: ${gone.join(', ')}`)
    }
    await acknowledge(one, dispatch)
    return answer
  })().finally(() => running.delete(key))
  running.set(key, taken)
  return taken
}

function intoBox({ words, files, thread }: Box, text: string, attachments: Attachment[], resumed: boolean) {
  const has = readLocalState(words, '', shared)
  const had = draftFiles(files)
  const more = resumed ? attachments.filter((file) => !had.some((h) => h.name === file.name && h.data === file.data)) : attachments
  const said = resumed && has.includes(text) ? '' : text
  // Its composer drawn, that takes it, with what's typed there now.
  if (thread && giveBackNow(thread.machine, thread.thread, { content: said, attachments: more })) return
  if (said) setLocalState(words, afterTyped(has, [said]), '', shared)
  setDraftFiles(files, [...had, ...more])
}

/** Between tries to say it's had, ms; then as the window's next opened. */
const AGAIN = [1_000, 5_000]
async function acknowledge(one: Taking, dispatch: Dispatch) {
  for (let tries = 0; ; tries++) {
    try {
      await dispatch('thread.withdraw', { thread: one.at.thread, submission: one.id, done: true }, { machine: one.at.machine, source: 'taken back' })
      break
    } catch (error) {
      if (!unanswered(error)) { console.warn(`Saying a message taken back is had was refused (${one.id})`, error); break }
      if (tries === AGAIN.length) throw error
      await new Promise((resolve) => setTimeout(resolve, AGAIN[tries]))
    }
  }
  drop(one)
  if (one.start && !all().some((t) => t.start === one.start)) await dispatch('thread.forget', { thread: one.start }, { machine: 'local', source: 'taken back' })
}

/** Take one message back into a box: what the queue answered. Rejects with why not, or `TooLarge`: it's there, but not said to be had. */
export function takeBackInto(at: ThreadPlace, id: string, into: Box, dispatch: Dispatch) {
  const one: Taking = { at, id, into, page: thisPage(), since: Date.now() }
  put(one)
  return run(one, dispatch, false)
}

/** Take all of a start's back, in order, then forget it: those being taken already (in this window, or one gone) among them. */
export async function takeAllBackInto(start: string, ids: readonly string[], into: Box, dispatch: Dispatch) {
  const at = { machine: 'local', thread: start }
  const before = all().filter((t) => t.start === start)
  const fresh = ids.filter((id) => !before.some((t) => t.id === id)).map((id): Taking => ({ at, id, into, start, page: thisPage(), since: Date.now() }))
  // On record before the first is asked for: the start isn't forgotten until there's none left.
  for (const one of fresh) put(one)
  if (!before.length && !fresh.length) return void await dispatch('thread.forget', { thread: start }, { machine: 'local', source: 'taken back' })
  const large: string[] = []
  for (const one of [...before.filter((t) => !(t.held && t.page === thisPage())), ...fresh]) {
    try { await run(one, dispatch, before.includes(one)) } catch (error) { if (error instanceof TooLarge) large.push(error.message); else throw error }
  }
  if (large.length) throw new Error(large.join('; '))
}

/** The box was sent: what of it only the box had is had. */
export function boxSent(files: string, dispatch: Dispatch) {
  for (const one of all()) if (one.held && one.into.files === files) acknowledge(one, dispatch).catch((error: unknown) => console.error(`Saying a message taken back is had failed (${one.id}): it's said again as the window's next opened`, error))
}

/** What a window that's gone was taking: taken up from where it was, one after another. */
export async function takeUp(dispatch: Dispatch): Promise<void> {
  const left = all()
  const gone = await pagesGone(left.map((t) => ({ page: t.page, at: t.since })))
  const failed: string[] = []
  for (const one of left) {
    if (!gone.has(one.page)) continue
    try { await run(one, dispatch, true) } catch (error) {
      console.error(`Taking a message back (${one.id}) failed`, error)
      failed.push((error as Error).message)
    }
  }
  if (failed.length) throw new Error([...new Set(failed)].join('; '))
}
