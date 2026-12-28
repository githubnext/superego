// Asking the user whether the agent may use a site in a thread, or upload files to one: the thread's question (ASKS,
// its status line), answered from any window or phone (the ANSWER action). The same question asked again while it waits
// is waited on with it; it's withdrawn once no step waits on it. "Don't allow" is kept for the thread (browser-state.ts);
// words typed with a no go to the agent, for this ask only.
import { randomUUID } from 'node:crypto'
import { obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { defineAction, type DaemonApi } from '@superegotools/daemon'
import { RpcError, type UploadRefusal } from '@superegotools/protocol'
import { ANSWER, askLine, ASKS, SITE_ANSWERS, type SiteAnswer, type SiteAsk } from './shared.ts'
import { abortable, DriveError } from './driver.ts'
import type { BrowserStates } from './browser-state.ts'

/** The user's answer to an ask, and their words with a no. */
type Answered = { answer: SiteAnswer; message?: string }
/** The user's words with a no, for the agent: why, or what to do instead. */
const saying = (message: string | undefined) => message ? ` They said: "${message}"` : ''
export const refusedError = (site: string) => new DriveError(`The user didn't let the agent use ${site} in this thread: don't try it again here.`)

/** The thread's questions about sites and uploads, `state` keeping the sites refused. */
export function browserAsks(superego: DaemonApi, state: BrowserStates) {
  const asks = superego.scopedValue<SiteAsk[]>(ASKS, [])
  /** What waits on each ask, by its id. */
  const waiting = new Map<string, { id: string; thread: string; site: string; pane?: string; files?: string[]; waiters: number; answered: Promise<Answered>; resolve(answered: Answered): void }>()

  superego.status((thread) => {
    const first = asks.get(thread)[0]
    return first ? { kind: 'permission', msg: askLine(first) } : undefined
  })

  superego.action(defineAction({
    id: ANSWER, title: 'Answer whether the agent may use a site', runs: 'machine', expose: ['ui'],
    // The user's to say, from a window or a phone: a consent action, so never an extension's (its `dispatch`) nor
    // an agent's command line (a client saying it runs in a thread's shell). It rests on what a client says of
    // itself, so a hostile process of the user's own isn't stopped by it.
    consent: true,
    // Not allowed, the user's words (`message`) go to the agent with it: why, or what to do instead.
    params: obj({ id: str(), answer: oneOf(SITE_ANSWERS), message: opt(str()) }),
    run({ id, answer, message }) {
      const ask = waiting.get(id)
      if (!ask) throw new RpcError('not_found', 'That question is no longer waiting')
      if (ask.files && answer === 'always') throw new RpcError('invalid_params', 'Files are allowed each time, not always.')
      if (message && answer !== 'deny') throw new RpcError('invalid_params', 'Words go with Don\'t allow only.')
      waiting.delete(id)
      ask.resolve({ answer, ...(message ? { message } : {}) })
      return null
    },
  }))

  /**
   * Ask the user (the thread's question, `what`) and wait for their answer; the same question already waiting is
   * waited on with it (files into another pane's page are a question of their own). Withdrawn as `signal` aborts (the step stopped).
   */
  async function ask(thread: string, what: Pick<SiteAsk, 'site' | 'url' | 'pane' | 'files'>, signal: AbortSignal | undefined): Promise<Answered> {
    if (signal?.aborted || superego.signal.aborted) throw new DriveError('Stopped.')
    const files = what.files?.join('\n')
    let found = [...waiting.values()].find((w) => w.thread === thread && w.site === what.site && w.files?.join('\n') === files && (!files || w.pane === what.pane))
    if (!found) {
      const id = randomUUID()
      let resolve!: (answered: Answered) => void
      const answered = new Promise<Answered>((done) => { resolve = done })
      found = { id, thread, site: what.site, ...(what.pane ? { pane: what.pane } : {}), ...(what.files ? { files: what.files } : {}), waiters: 0, answered, resolve }
      waiting.set(id, found)
      asks.update(thread, (list) => [...list, {
        id, thread, site: what.site, at: Date.now(),
        ...(what.url ? { url: what.url } : {}), ...(what.pane ? { pane: what.pane } : {}), ...(what.files ? { files: what.files } : {}),
      }])
      superego.invalidate()
    } else if (what.pane && what.pane !== found.pane) {
      const { id } = found, { pane } = what
      asks.update(thread, (list) => list.map((a) => a.id === id && !a.also?.includes(pane) ? { ...a, also: [...a.also ?? [], pane] } : a))
    }
    found.waiters++
    try {
      return await abortable(found.answered, signal, superego.signal)
    } finally {
      // Withdrawn once every caller waiting on this ask has left (answered or cancelled).
      found.waiters--
      if (found.waiters === 0) {
        waiting.delete(found.id)
        if (!superego.signal.aborted) {
          const left = asks.get(thread).filter((a) => a.id !== found.id)
          if (left.length) asks.set(thread, left)
          else asks.delete(thread)
          superego.invalidate()
        }
      }
    }
  }

  /**
   * Whether the agent may use `site` in `thread`: the user asked, unless they said no there already. Allowed, the app
   * is told (`pages.allow`); not, it throws, saying so.
   */
  async function consent(thread: string, site: string, signal: AbortSignal | undefined, about: { url?: string; pane?: string } = {}): Promise<void> {
    if (await state.isRefused(thread, site)) throw refusedError(site)
    const { answer, message } = await ask(thread, { site, ...about }, signal)
    // Don't allow says no for the thread; words typed say no to this ask only (they may be "yes, but…", or what to do
    // first), so the site is asked about again if the agent comes back to it.
    if (answer === 'deny' && message) throw new DriveError(`The user didn't let the agent use ${site} this time.${saying(message)}`)
    if (answer === 'deny') {
      await state.rememberRefused(thread, site)
      throw refusedError(site)
    }
    // Always allow is kept by the app the user answered in (its window told it first, for this machine's threads):
    // what's told here is the thread's alone.
    await superego.pages.allow(thread, site)
  }

  /** Whether `files` may go into a page on `site`: the user asked, each time. Allowed, the app is told (`pages.allowUpload`). */
  async function uploadConsent(thread: string, pane: string, { site, files }: UploadRefusal, signal: AbortSignal | undefined): Promise<void> {
    const { answer, message } = await ask(thread, { site, pane, files }, signal)
    if (answer !== 'allow') throw new DriveError(`The user didn't let the agent upload ${files.map((f) => f.split('/').at(-1)).join(', ')} to ${site}.${saying(message)}`)
    await superego.pages.allowUpload(thread, site, files)
  }

  return { consent, uploadConsent }
}
