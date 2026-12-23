// Reading and acting in a thread's open panes (protocol/pane-acts.ts): `pane_read` and `pane_act` for its agent, and
// the `pane.act` action for the command line, through one gate. What the daemon knows it checks itself, and refuses
// saying why: a pane that isn't the thread's (another thread's id, one closed), a kind the thread doesn't show or that's
// private, an act its owner doesn't offer, args that don't fit its schema. The rest is the window's (protocol's
// `pane.act`), asked of the one the user is in: each window says what it shows beside a thread as that settles
// (`client.view`), and those that draw the pane are asked one at a time, the one with the user's focus showing it first,
// then one showing it, then one drawing it out of sight; a window that doesn't say (older) after those, and one that
// says it doesn't draw it not at all. The first that answers does it with the owner's handler, or refuses (stale,
// unsaved edits, the user working in it); one silent past its wait (gone to sleep), the next is asked. None answering:
// no window draws it now, and nothing was done.
import { randomUUID } from 'node:crypto'
import { PANE_ACT_WAIT, PANE_READ, RpcError, valueChecker, type Json, type Pane, type PaneActAnswer, type PaneActRequest, type WindowView } from '@superegotools/protocol'
import type { PaneKinds } from './pane-context.ts'

/** A kind with its article: "An editor", "A diff". */
const a = (kind: string) => `${/^[aeiou]/i.test(kind) ? 'An' : 'A'} ${kind}`

/** A window to ask, as `Clients.windowPeers` gives them: with what it said it shows, if it says. */
export type PaneWindow = { info: { id: string; label: string }; view?: WindowView; notify(method: string, params: unknown): void }

/**
 * The windows to ask about `pane` of `thread`, in the order to ask them (`windows` comes most recently active first,
 * kept so among equals): the one the user is in and showing it, one showing it, one with the user's focus drawing it
 * out of sight, one drawing it hidden; then those that say nothing of what they show. One that says it doesn't draw it
 * isn't asked.
 */
export function windowsFor(windows: readonly PaneWindow[], thread: string, pane: string): PaneWindow[] {
  const rank = ({ view }: PaneWindow) => {
    if (!view) return 4
    if (view.thread !== thread || !view.drawn?.includes(pane)) return undefined
    const visible = Boolean(view.visible?.includes(pane))
    return visible ? (view.focused ? 0 : 1) : view.focused ? 2 : 3
  }
  return windows.flatMap((window, at) => { const r = rank(window); return r === undefined ? [] : [{ window, r, at }] })
    .sort((a, b) => a.r - b.r || a.at - b.at)
    .map(({ window }) => window)
}

/** What's asked: the thread and its pane (by id), the act (`read`, or one of its kind's), its args, and whose it is. */
export type PaneAsk = { thread: string; pane: string; act: string; args?: Json; rev?: string; by: 'agent' | 'user' }

/** Why the daemon refuses before asking a window, by `RpcError` kind; a window's own reasons are `PaneActRefusal`s. */
export type PaneActs = ReturnType<typeof createPaneActs>

export function createPaneActs({ windows, panesIn, kindsOf, wait = PANE_ACT_WAIT }: {
  /** The user's windows now, the most recently active first, with what each says it shows. */
  windows(): PaneWindow[]
  /** A thread's open panes. Throws for a thread there isn't. */
  panesIn(thread: string): Promise<readonly Pane[]>
  /** The pane kinds a thread shows, as its agent is told of them. */
  kindsOf(thread: string): PaneKinds
  /** How long a window has to answer (tests). */
  wait?: number
}) {
  /** The windows asked and not answered yet, by the request's id. */
  const waiting = new Map<string, (answer: PaneActAnswer) => void>()
  /** Each owner's schema, checked against, by its kind and act (as given: a kind's acts change only as it's set up). */
  const checkers = new WeakMap<object, (value: unknown) => void>()

  /** What a pane is and may do, or why it may not: thrown as an `RpcError` naming what there is instead. */
  async function gate({ thread, pane: id, act, args }: PaneAsk) {
    const panes = await panesIn(thread)
    const pane = panes.find((p) => p.id === id)
    if (!pane) {
      const here = panes.length ? ` Its panes: ${panes.map((p) => `${p.id} (${p.kind})`).join(', ')}.` : ' It has none open.'
      throw new RpcError('not_found', `No pane ${id} beside this thread: a pane of another thread, or one closed, isn't this one's to read or act in.${here}`)
    }
    const kind = kindsOf(thread).find((k) => k.kind === pane.kind)
    if (!kind) throw new RpcError('denied', `Pane ${id} is a ${pane.kind} pane, which isn't shown in this thread (its extension is off here).`)
    // What its owner says reads or acts in it instead, after a refusal.
    const instead = kind.instead ? ` Instead: ${kind.instead}.` : ''
    if (kind.private) throw new RpcError('denied', `Pane ${id} is a ${pane.kind} pane, which is private: what it shows is the user's.${instead}`)
    if (act === PANE_READ) {
      if (!kind.read) throw new RpcError('denied', `${a(pane.kind)} pane can't be read${instead ? ' with pane_read.' : ': its kind says nothing of reading it.'}${instead}`)
      return pane
    }
    const offered = kind.acts?.[act]
    if (!offered) {
      const acts = Object.keys(kind.acts ?? {})
      throw new RpcError('denied', `${a(pane.kind)} pane doesn't take "${act}"${acts.length ? `: it takes ${acts.map((a) => `"${a}"`).join(', ')}` : ': its kind offers no acts'}.${instead}`)
    }
    if (offered.params) {
      let check = checkers.get(offered)
      if (!check) checkers.set(offered, check = valueChecker(`${pane.kind} ${act}`, offered.params))
      try { check(args ?? {}) } catch (error) { throw new RpcError('invalid_params', `${(error as Error).message}. ${act} takes ${offered.about}`) }
    }
    return pane
  }

  /** Ask one window; its answer, or none in time (it doesn't draw the pane). */
  function askOne(window: PaneWindow, request: PaneActRequest): Promise<PaneActAnswer | undefined> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { waiting.delete(request.request); resolve(undefined) }, wait)
      timer.unref?.()
      waiting.set(request.request, (answer) => { clearTimeout(timer); waiting.delete(request.request); resolve(answer) })
      try { window.notify('pane.act', request) } catch (error) {
        console.error(`Asking ${window.info.label} about pane ${request.pane}:`, error)
        clearTimeout(timer)
        waiting.delete(request.request)
        resolve(undefined)
      }
    })
  }

  /**
   * Read or act in a thread's pane: what the window that drew it said, for the asker. Throws an `RpcError` for what
   * isn't done: refused here (`not_found`, `denied`, `invalid_params`), by the window (its `PaneActRefusal`), or no
   * window drawing it (`unavailable`). Every refusal is logged.
   */
  async function act(ask: PaneAsk): Promise<{ text: string; rev?: string; shown?: boolean }> {
    try {
      const pane = await gate(ask)
      for (const window of windowsFor(windows(), ask.thread, pane.id)) {
        const request: PaneActRequest = { request: randomUUID(), thread: ask.thread, pane: pane.id, act: ask.act, by: ask.by, ...(ask.args !== undefined ? { args: ask.args } : {}), ...(ask.rev ? { rev: ask.rev } : {}) }
        const answer = await askOne(window, request)
        if (!answer) continue
        if (!answer.ok) throw new RpcError(answer.refused, answer.message)
        return { text: answer.text, ...(answer.rev ? { rev: answer.rev } : {}), ...(answer.shown !== undefined ? { shown: answer.shown } : {}) }
      }
      throw new RpcError('unavailable', `No window draws pane ${pane.id} now (none open on this thread, or none new enough): nothing was ${ask.act === PANE_READ ? 'read' : 'done'}. Ask the user to open the thread, or say where to look instead.`)
    } catch (error) {
      console.warn(`Pane ${ask.act} in ${ask.thread}/${ask.pane} (${ask.by}'s) not done: ${(error as Error).message}`)
      throw error
    }
  }

  /** A window's answer to a request: taken once, by its id; false when it's none waiting (late, or made up). */
  function answer(request: string, given: PaneActAnswer): boolean {
    const take = waiting.get(request)
    if (!take) return false
    take(given)
    return true
  }

  return { act, answer, gate }
}

/** The tools' and the command line's words for what's done: the window's, and what follows from it. */
export function actText(act: string, done: { text: string; rev?: string; shown?: boolean }): string {
  const lines = [done.text]
  if (done.rev) lines.push(`rev: ${done.rev}`)
  if (act !== PANE_READ && done.shown === false) lines.push('Not on screen in that window now (behind another pane, scrolled away, or the window hidden): the user sees it when they look there.')
  return lines.join('\n')
}
