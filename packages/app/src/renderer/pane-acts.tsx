// The window's half of reading and acting in panes (protocol/pane-acts.ts). A pane's component says what it does for
// each act its kind offers (`usePaneActs`: `read`, `reveal`…) while it's drawn; a machine asking (`pane.act`, to each
// of the user's windows in turn) is answered here by the pane's own handler (`pane.answer`), and only where the pane is
// drawn: another window says nothing. The user's keys call the same handlers (`runPaneAct`, `by: 'user'`), so what the
// agent does is what a key does, never more: an act by the agent is refused while the user's keyboard is in the pane.
// No handler takes the keyboard, brings a pane forward or opens one: it moves what the pane shows and marks it
// (`PaneMoved`: what the agent showed, with Back), and the user's next click or key there takes it over.
import { useContext, useEffect, useRef, type ReactNode } from 'react'
import { PANE_READ, type Json, type PaneActAnswer, type PaneActRefusal, type PaneActRequest } from '@superegotools/protocol'
import { Button } from '@superegotools/ui'
import { WebViewPane } from './web-view.tsx'
import type { SuperegoEvent } from '../shared/bridge.ts'

/** Whose an act is, and the version of what the pane shows its asker last read (`rev`), if it said. */
export type PaneActHow = { by: 'agent' | 'user'; rev?: string }
/** What an act does, given its args (as the kind's schema took them): an answer, or a refusal (`refuse`). */
export type PaneActHandler = (args: Record<string, Json>, how: PaneActHow) => PaneActAnswer | Promise<PaneActAnswer>
/** A pane's handlers, by act: `read` (`pane_read`), and the acts its kind offers (`reveal`…). */
export type PaneActHandlers = Record<string, PaneActHandler>

type Where = { machine: string; thread: string; pane: string }
const keyOf = ({ machine, thread, pane }: Where) => `${machine}/${thread}/${pane}`

/** The handlers of each pane drawn in this window, by machine, thread and pane: the latest drawn's, as it is now. */
const drawn = new Map<string, { current: PaneActHandlers }>()

/** A refusal, said for the asker (and shown in the pane, where it moves nothing). */
export const refuse = (refused: PaneActRefusal, message: string): PaneActAnswer => ({ ok: false, refused, message })

/**
 * Do the acts of the pane it's drawn in (none outside a pane): `handlers` as they are each time it draws. Its kind
 * offers them (`PaneKindAbout`'s `read` and `acts`); one it doesn't offer is never asked.
 */
export function usePaneActs(handlers: PaneActHandlers | undefined) {
  const where = useContext(WebViewPane)
  const latest = useRef<PaneActHandlers>({})
  latest.current = handlers ?? {}
  const on = Boolean(where && handlers)
  useEffect(() => {
    if (!where || !on) return
    const key = keyOf(where)
    const mine = latest
    drawn.set(key, mine)
    return () => { if (drawn.get(key) === mine) drawn.delete(key) }
  }, [where?.machine, where?.thread, where?.pane, on]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** The column a pane is drawn in, in this window, if it's drawn as one beside the thread shown. */
const columnOf = (pane: string) => document.querySelector<HTMLElement>(`.app__main [data-column="${CSS.escape(pane)}"]`)

/** Whether the user's keyboard is in a pane now (they're working in it): in a column of it, not the column itself. */
export function userIn(pane: string): boolean {
  const column = columnOf(pane)
  const active = document.activeElement
  return Boolean(column && active && active !== column && column.contains(active) && document.hasFocus())
}

/**
 * Whether a pane is on screen in this window: the window shown, its column in the row, not behind another (stacked) or
 * under a maximized one, and at least partly in the window.
 */
export function paneShown(pane: string): boolean {
  const column = columnOf(pane)
  if (!column || document.visibilityState !== 'visible' || column.matches('.is-behind, .is-covered')) return false
  const rect = column.getBoundingClientRect()
  return rect.width > 0 && rect.right > 0 && rect.left < window.innerWidth
}

/**
 * Do `act` in a pane drawn here: its handler's answer, or none when it isn't drawn here or doesn't do it. An act of the
 * agent's (not a read) is refused while the user's keyboard is in the pane: typing wins.
 */
export async function runPaneAct(where: Where, act: string, args: Record<string, Json>, how: PaneActHow): Promise<PaneActAnswer | undefined> {
  const handler = drawn.get(keyOf(where))?.current[act]
  if (!handler) return undefined
  if (how.by === 'agent' && act !== PANE_READ && userIn(where.pane)) return refuse('busy', `The user is working in pane ${where.pane} (their keyboard is in it): nothing was moved. Say where to look instead.`)
  try {
    const answer = await handler(args, how)
    return answer.ok && answer.shown === undefined ? { ...answer, shown: paneShown(where.pane) } : answer
  } catch (error) {
    console.error(`pane ${where.pane}: ${act} failed:`, error)
    return refuse('failed', error instanceof Error ? error.message : String(error))
  }
}

/**
 * A machine asks for an act in one of its threads' panes (`pane.act`): answered (`pane.answer`, with the request's id)
 * where the pane is drawn here, else not at all, for the next window to be asked. What failed to answer is logged.
 */
export function answerPaneAct(event: SuperegoEvent, answer: (machine: string, request: string, answer: PaneActAnswer) => Promise<unknown>) {
  if (event.method !== 'pane.act') return
  const asked = event.params as PaneActRequest
  if (!asked || typeof asked.request !== 'string' || typeof asked.pane !== 'string' || typeof asked.thread !== 'string' || typeof asked.act !== 'string') return
  const where = { machine: event.machine, thread: asked.thread, pane: asked.pane }
  if (!drawn.get(keyOf(where))?.current[asked.act]) return
  const args = asked.args && typeof asked.args === 'object' && !Array.isArray(asked.args) ? asked.args as Record<string, Json> : {}
  void runPaneAct(where, asked.act, args, { by: asked.by === 'user' ? 'user' : 'agent', ...(asked.rev ? { rev: asked.rev } : {}) })
    .then((done) => done && answer(event.machine, asked.request, done))
    .catch((error) => console.error(`Answering for pane ${asked.pane}:`, error))
}

/** Whether a pane drawn here does `act` (a key's action asks, to be offered only there). */
export const hasPaneAct = (where: Where, act: string) => Boolean(drawn.get(keyOf(where))?.current[act])

/** Forget every pane's handlers (tests). */
export function resetPaneActs() { drawn.clear() }

/**
 * What the agent showed in a pane, over it: what (`children`), Back to where it was, and × to leave it. Gone as the
 * user takes the pane over (a click or a key in it, heard as they bubble: not this note's own), which is the owner's to
 * say (`onDone`).
 */
export function PaneMoved({ children, onBack, onDone, error }: { children: ReactNode; onBack?: () => void; onDone(): void; error?: boolean }) {
  return (
    <div className={`pane-moved ${error ? 'is-error' : ''}`} role="status" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <span className="pane-moved__what superego-selectable">{children}</span>
      {onBack && <Button className="pane-moved__back" onClick={() => { onBack(); onDone() }}>Back</Button>}
      <button type="button" className="pane-moved__close" aria-label="Dismiss" onClick={onDone}>×</button>
    </div>
  )
}
