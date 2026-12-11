// What a thread's run did, in a line, for its `done` status (`msg`) and so a notification: an extension's recap of the
// run (`superego.recap`: the tasks extension's last outcome, say), else the first sentence of its answer. Worked out
// once the run ends, before clients hear it's done.
import type { EntryRecord } from '@earendil-works/pi-durable'
import { firstSentence, MESSAGE_ENTRY, NOTE_ENTRY, plainText, shorten, type Json, type MessageData, type Note } from '@superegotools/protocol'

/** A run that ended, as an extension's `recap` sees it: the tool calls it made, in order, and its answer, if any. */
export type RunRecord = {
  thread: string
  /** Its last answer, as the model wrote it (Markdown). */
  answer?: string
  /** Each tool call, oldest first: `failed` when its result was an error (bad arguments, say). */
  calls: { name: string; arguments: Json; failed: boolean }[]
}

type Block = { type: string; text?: string; id?: string; name?: string; arguments?: Json }
type Message = { role?: string; content?: unknown; toolCallId?: string; isError?: boolean }

/**
 * A thread's last run, from its newest entries (newest first): everything since the message that started it. A notice
 * (`NOTE_ENTRY`) the agent was told of during it is no message that starts one.
 */
export function lastRun(newestFirst: readonly EntryRecord[]): Omit<RunRecord, 'thread'> {
  const calls: RunRecord['calls'] = []
  const failed = new Set<string>()
  let answer: string | undefined
  for (const entry of newestFirst) {
    if (entry.kind === NOTE_ENTRY) continue
    for (const message of [...(entry.model ?? [])].reverse() as Message[]) {
      // The message the run answers: what came before is another run's.
      if (message.role === 'user') return { ...(answer ? { answer } : {}), calls }
      if (message.role === 'toolResult' && message.isError && message.toolCallId) failed.add(message.toolCallId)
      if (message.role !== 'assistant' || !Array.isArray(message.content)) continue
      const blocks = message.content as Block[]
      const said = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('').trim()
      if (said && answer === undefined) answer = said
      for (const block of [...blocks].reverse()) {
        if (block.type !== 'toolCall' || typeof block.name !== 'string') continue
        calls.unshift({ name: block.name, arguments: block.arguments ?? {}, failed: block.id !== undefined && failed.has(block.id) })
      }
    }
  }
  return { ...(answer ? { answer } : {}), calls }
}

/**
 * The recap of `run`: the first of `recaps` to say something (plain text, shortened), else its answer's first sentence.
 * A recap that throws is logged, and counts as nothing.
 */
export function recapOf(run: RunRecord, recaps: { owner: string; recap: (run: RunRecord) => string | undefined }[]): string | undefined {
  for (const { owner, recap } of recaps) {
    try {
      const said = recap(run)
      const text = said && shorten(plainText(said))
      if (text) return text
    } catch (error) {
      console.error(`Extension ${owner}: recap of thread ${run.thread} failed:`, error)
    }
  }
  return run.answer ? firstSentence(run.answer) : undefined
}

/** What a thread's newest entry says, when it's a note (an extension's notice, say): its text, plain and shortened, for its `done` status. */
export function noteRecap(newest: EntryRecord | undefined): string | undefined {
  if (newest?.kind !== NOTE_ENTRY) return undefined
  const text = (newest.data as Note | undefined)?.text
  return typeof text === 'string' && text.trim() ? shorten(plainText(text)) : undefined
}

/** Whether an entry is an input a run starts on: a message, or a notice that wakes the agent. */
export const startsRun = (entry: EntryRecord) => entry.kind === MESSAGE_ENTRY || (entry.kind === NOTE_ENTRY && Boolean((entry.data as Partial<Note> | undefined)?.wake))

/**
 * What's new in a thread for the user (`news`): its newest entry worth a look, found walking back from its newest
 * (`step` each, newest first) until one is or `stop` says so. Worth a look: an answer (the agent's words ending a turn);
 * a notice that didn't wake the agent and isn't quiet (`Note.quiet`), or a note of Superego's own; and the last of a run
 * the user started (their own message, from a window or the command line) that ended without a word, which they wait
 * on, or one that started on a failure (a notice or a message that says something failed: `Note.failed`,
 * `MessageData.failed`), which a quiet agent mustn't hide. Any other run something else started (another thread's
 * report, an extension's message, a notice that woke it) that ended without a word was routine: nothing in it is, nor is
 * what started it. Walked a page at a time: `step` keeps where it is in a run between pages.
 */
export function newsWalk() {
  /** The newest entry of the run being walked back through, until its start says whose it was. */
  let run: number | undefined
  return (entry: EntryRecord): number | undefined => {
    const id = Number(entry.id)
    if (entry.kind === NOTE_ENTRY) {
      const note = entry.data as Partial<Note> | undefined
      // It started the run walked back through: that run speaks for it, and a failure is news however it ended.
      if (note?.wake) { const ran = run; run = undefined; return note.failed ? ran ?? id : undefined }
      return note?.quiet && !note.failed ? undefined : id
    }
    if (entry.kind === MESSAGE_ENTRY) {
      const { by, from, failed } = (entry.data ?? {}) as MessageData
      const users = by === undefined && from === undefined
      const ran = run
      run = undefined
      return users ? ran : failed ? ran ?? id : undefined
    }
    const message = entry.model?.[0] as Message | undefined
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) return undefined
    const blocks = message.content as Block[]
    if (!blocks.some((b) => b.type === 'toolCall') && blocks.some((b) => b.type === 'text' && b.text?.trim())) return id
    run ??= id
    return undefined
  }
}
