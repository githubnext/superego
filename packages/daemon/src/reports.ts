// A child's report as its parent reads it: the words Thread reports sends when a child finishes, fails or asks
// something, and what a lead reading its lanes on another machine sends itself (API ^5.66: 'superego'
// exports `describeReport` and `reportExcerpt`). One wording, wherever the report comes from.
import { linkTo, type ThreadInfo } from '@superegotools/protocol'

const LINES = 6
const CHARS = 600

/**
 * The first lines of an answer (six, 600 characters at most), saying when there's more: `rest`, where the rest is
 * (`(thread_read has the rest.)` unless given).
 */
export function reportExcerpt(answer: string, rest = '(thread_read has the rest.)') {
  const lines = answer.trim().split('\n')
  let cut = lines.slice(0, LINES).join('\n')
  if (cut.length > CHARS) cut = `${cut.slice(0, CHARS).trimEnd()}…`
  return cut.length < answer.trim().length ? `${cut}\n\n${rest}` : cut
}

/**
 * How a report came: the run answered the parent's message (`replied`); it was stopped, withdrawing `withdrawn` of the
 * parent's messages queued for it (`stopped`).
 */
export type ReportHow = { replied?: boolean; stopped?: { withdrawn: number } }

/**
 * A thread's run ended, or it waits on a question, as its parent hears it: `alone`, a message from it (sent `from` it,
 * which signs it); `named`, a line among several, naming it by `link` (a link to it here unless given: a thread on
 * another machine is named in words). `answer`: its last answer, asked for only when it's told. `rest`: where the rest
 * of a cut answer is, as `reportExcerpt` says it.
 *
 *   const { named } = await describeReport(lane, async () => answer, {}, '"Fix dates" (thread 7 on workbox)', '(lane_read has the rest.)')
 */
export async function describeReport(thread: ThreadInfo, answer: () => Promise<string | undefined>, { replied, stopped }: ReportHow = {}, link = linkTo(thread), rest?: string): Promise<{ alone: string; named: string }> {
  const both = (alone: string, named: string) => ({ alone, named: `${link} ${named}` })
  const { state, msg } = thread.status
  if (state === 'blocked') {
    const said = msg ? `:\n\n${reportExcerpt(msg, rest)}` : '.'
    return both(`Waiting on a question${said}`, `is waiting on a question${said}`)
  }
  if (state === 'error') {
    const why = msg ? ` (${msg.split('\n')[0]!.slice(0, 200)})` : ''
    return both(`Errored${why}.`, `errored${why}.`)
  }
  const said = await answer()
  const withdrew = stopped?.withdrawn ? `, withdrawing ${stopped.withdrawn === 1 ? 'the message' : `the ${stopped.withdrawn} messages`} you'd queued for it` : ''
  const [own, theirs] = stopped ? [`Stopped${withdrew}`, `was stopped${withdrew}`] : replied ? ['Replied', 'replied'] : ['Finished', 'finished']
  return said ? both(`${own}.\n\n${reportExcerpt(said, rest)}`, `${theirs}.\n\n${reportExcerpt(said, rest)}`) : both(`${own}, with no answer.`, `${theirs}, with no answer.`)
}
