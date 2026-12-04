// Land in a lane's own thread: above its composer, while the lane is done with committed work its lead hasn't landed,
// a line saying so, where its proof falls short (lane_land would refuse it; Land lands it regardless), and Land, which lands it as lane_land and the board's Land do (`lead.land`, run by its lead's
// daemon, on its machine: a lane on another machine reaches it through the window, which reaches both). The lead is
// told. Drawn in the lead's lanes (`slot(…, { children: true })`), whatever they run, taken over by the user or not;
// what stands is its lead's word (`lead.landing`), asked again as the lane or its lead moves on.
import { useState } from 'react'
import { Button, has, useDispatch, useMachines, useMethod, useThreads, type SlotProps } from 'superego/ui'
import { LANDING, type Landed, type LaneLanding } from './shared.ts'

const short = (commit: string) => commit.slice(0, 8)
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/**
 * What pressing Land did: landed, sent back to rebase, or refused (why); `at`, the lane's activity then. Said until the
 * lane moves on and is done again (sent back: while it rebases too).
 */
type Pressed = ({ landed: Landed } | { refused: string }) & { at: number }

export function LandOffer({ machine, thread }: SlotProps['composer.above']) {
  const machines = useMachines()
  // Its lead: on its machine (`parent`), or on another the window reaches (`parentAt`, by that machine's daemon id).
  const on = thread.parent ? machine : machines.find((m) => thread.parentAt && m.machine?.id === thread.parentAt.machine)
  const lead = thread.parent ?? thread.parentAt?.thread
  const leadThread = useThreads(on?.id ?? '')?.find((t) => t.id === lead)
  const there = thread.parentAt ? machine.machine?.id : undefined
  const params = { id: lead ?? '', lane: thread.id, ...(there ? { there } : {}) }
  const asks = Boolean(on && lead && on.state === 'connected' && has(on, 'ext:lead') && !thread.archived)
  const settled = thread.status.state !== 'working' && thread.status.state !== 'blocked'
  // Asked again as the lane or its lead moves on (a lane_land, a report), and after a press. While the lane works too
  // (none, then): asked only once it's done, a change as it finishes could go unasked.
  const { data, error, refetch } = useMethod<LaneLanding | null>(on?.id ?? '', LANDING, params, {
    enabled: asks, refresh: `${thread.status.state}:${thread.activeAt}:${leadThread?.activeAt ?? ''}`,
  })
  const dispatch = useDispatch()
  const [landing, setLanding] = useState(false)
  const [press, setPressed] = useState<Pressed>()
  if (!asks || !on) return null
  const pressed = press && (press.at === thread.activeAt || ('landed' in press && !settled)) ? press : undefined

  const land = () => {
    const at = thread.activeAt
    setLanding(true)
    setPressed(undefined)
    dispatch('lead.land', { ...params, on: 'lane' }, { machine: on.id }).then(
      (landed) => setPressed({ landed: landed as Landed, at }),
      (e: Error) => { console.error('lead: landing from its own thread failed:', e); setPressed({ refused: e.message, at }) },
    ).finally(() => { setLanding(false); refetch() })
  }

  // Landed (here or by its lead): the button gone, where it is now said.
  const landed = pressed && 'landed' in pressed && pressed.landed.landed ? pressed.landed : undefined
  if (landed || data?.merged) {
    const main = landed?.main ?? data?.main ?? 'main'
    const tip = landed?.tip ?? data?.tip
    return (
      <div className="service-notice lead-land is-landed" role="status">
        Landed on {main}{tip ? ` (${short(tip)})` : ''}
        {landed?.problem && <div className="service-notice__detail superego-selectable">{landed.problem}</div>}
      </div>
    )
  }
  // Sent back to rebase (its branch conflicts with main): said while it rebases, until it's done again.
  const sentBack = pressed && 'landed' in pressed && !pressed.landed.landed
  if (sentBack) {
    return <div className="service-notice lead-land is-back" role="status">Conflicts with main: rebasing first. Land it once it’s done.</div>
  }
  if (error) {
    console.error('lead: reading how the lane stands for landing failed:', error)
    return <div className="service-notice lead-land" role="status"><div className="service-notice__detail">Can’t tell whether it’s landed: {error.message}</div></div>
  }
  if (!settled || !data) return null
  const refused = pressed && 'refused' in pressed ? pressed.refused : undefined
  // Where its proof falls short, for the user to weigh before Land, which lands it regardless.
  const falls = data.short ?? []
  return (
    <div className={`service-notice lead-land${falls.length ? ' is-short' : ''}`} role="status" aria-live="polite">
      <div className="service-notice__label">Ready to land: {plural(data.ahead, 'commit')} on {data.branch}</div>
      {falls.length > 0 && (
        <div className="service-notice__detail lead-land__short superego-selectable">
          {falls.length === 1 ? `Its proof falls short: ${falls[0]}.` : <>Its proof falls short:<ul>{falls.map((s) => <li key={s}>{s}</li>)}</ul></>}
        </div>
      )}
      <div className="service-notice__actions">
        <Button variant="primary" className="lead-land__land" disabled={landing} onClick={land}>{landing ? 'Landing…' : 'Land'}</Button>
      </div>
      {refused && <div className="service-notice__detail" role="alert">{refused}</div>}
    </div>
  )
}
