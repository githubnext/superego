// The user's say on whether the agent may use a site's pages (daemon.ts asks), as the thread's asks (`superego.asks`),
// permissions that wait: the window draws each at the transcript's end with the agent's questions, what it would mean
// (or the files) and the page under its question, and above the composer a line about it. And
// the same question in the bar under the pane's page (hand.tsx). Allow lets the
// agent use it in this thread, Always allow in every thread of the thread's machine (a deliberate pick): the app keeps
// that itself, told here by the user's click (`app.sites.allowAgent`, Settings → App & CLI → Site permissions lists it), never by a
// daemon, so it's offered only in the desktop app. Don't allow keeps it from asking again here; what's typed in the
// composer says no to this ask only, telling the agent why (it asks again if it comes back to the site).
// Either place answers it, in a window or on a phone. And files the agent would put into a page on another site, asked
// each time: the files in full, Allow or Don't allow.
import { hasWebViews, STATUS_WORDS, useDispatch, useValue, type Ask, type MachineEntry } from '@superegotools/app/ui'
import { BLOCK_LIMITS, type Block, type ThreadInfo } from '@superegotools/protocol'
import { about, ANSWER, ASK_DETAIL, askLine, ASKS, type SiteAnswer, type SiteAsk } from './shared.ts'

/** What the agent asks of `thread` about sites, oldest first (none where the daemon half isn't set up). */
export const useSiteAsks = (machine: MachineEntry, thread: string): SiteAsk[] => useValue<SiteAsk[]>(machine, ASKS, { scope: thread }) ?? []

/**
 * Answer an ask (with the user's words, when they gave some). Always allow is told to this app first, which keeps it for
 * the machine's threads (the user's click: no daemon can), then to the daemon, for the thread.
 */
export function useAnswerAsk(machine: MachineEntry) {
  const dispatch = useDispatch()
  return async (ask: SiteAsk, answer: SiteAnswer, message?: string) => {
    if (answer === 'always') await dispatch('app.sites.allowAgent', { machine: machine.id, site: ask.site }, { machine: 'app', source: about.name })
    return dispatch(ANSWER, { id: ask.id, answer, ...(message ? { message } : {}) }, { machine: machine.id, source: about.name })
  }
}

/** The answers to a site's ask (Always only where the app can keep it: the desktop's), and to an upload's (allowed each time: no Always). */
const SITE: { label: string; answer: SiteAnswer; deliberate?: boolean }[] = [{ label: 'Allow', answer: 'allow' }, { label: "Don't allow", answer: 'deny' }, { label: 'Always allow', answer: 'always', deliberate: true }]
const UPLOAD = SITE.slice(0, 2)
export const answersTo = (ask: SiteAsk) => !ask.files && hasWebViews() ? SITE : UPLOAD

/** What an ask shows: what allowing it would mean, or the files in full; and the page, where it's known. */
export function faceOf(ask: SiteAsk): Block[] {
  const url = ask.url && (ask.url.length > BLOCK_LIMITS.text ? `${ask.url.slice(0, BLOCK_LIMITS.text - 1)}…` : ask.url)
  return [
    ask.files ? { type: 'code', code: ask.files.join('\n') } : { type: 'markdown', text: ASK_DETAIL },
    ...url ? [{ type: 'kv' as const, items: [{ label: 'Page', value: url }] }] : [],
  ]
}

/** The thread's site and upload asks: Allow the safe answer (this once), Always on purpose only. */
export function useBrowserAsks({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }): Ask[] {
  const asks = useSiteAsks(machine, thread.id)
  const answer = useAnswerAsk(machine)
  return asks.map((ask): Ask => {
    const answers = answersTo(ask)
    const face = faceOf(ask)
    return {
      key: ask.id, at: ask.at,
      kind: STATUS_WORDS.permission, tone: 'permission', title: askLine(ask), face,
      options: answers.map(({ label, deliberate }) => ({ label, ...(deliberate ? { deliberate } : {}) })), safe: 0,
      pick: (index) => answer(ask, answers[index]!.answer),
      reply: { placeholder: 'Or tell the agent what to do instead…', send: (typed) => answer(ask, 'deny', typed) },
    }
  })
}
