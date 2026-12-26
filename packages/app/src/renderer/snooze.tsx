// Snoozing threads (`thread-snooze`): like archiving, out of the list, but the thread runs on and comes back by itself,
// at a time picked or as soon as it needs you. The choices (Until I'm needed, Later today, Tomorrow, Next week, Pick a
// time…) as menu items for any menu (`SnoozeMenuItems`, `SnoozeMenu`: a submenu), a title bar button, and ⌘⇧S's picker
// for the thread shown. Each takes a list of threads, and snoozing goes through one window action (`threads.snooze`),
// which moves the window on to the next thread when the one shown goes; whoever offers the choices can be told how it
// went, thread by thread (`onSnoozed`), and say it themselves. Unsnoozing, the same: one window action for a list
// (`threads.unsnooze`), each thread's failure said. Opening a snoozed thread ends its snooze (seen.ts); one snoozed
// while it's shown, from elsewhere, says so in its title bar, with Unsnooze; one back by itself has a mark on its line
// until it's looked at (`BackMark`).
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { arr, int, isAway, obj, opt, str, type ThreadInfo } from '@superegotools/protocol'
import { BellIcon, Button, ClockIcon, Dialog, IconButton, Menu, Tooltip } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { defineWindowAction, type WindowContext } from './actions.tsx'
import { has } from './client.ts'
import { isLive } from './machine-state.ts'
import { eachThread, ThreadsFailed, type EachResult } from './each-thread.ts'
import type { UiApi } from './extension-api.ts'
import { useShortcut } from './keys.ts'
import { createStore } from './local-state.ts'
import { Picker } from './picker.tsx'
import { stepBeside, type Project } from './projects.ts'
import { useRegistry } from './registry.tsx'
import { heldAt, holdStore } from './sidebar/held.ts'
import { sayFailure } from './sidebar/state.ts'

/** The machine feature snoozing needs: without it, no snooze UI for that machine's threads. */
export const SNOOZE = 'thread-snooze'

/** A thread to snooze, by its machine and id. */
export type SnoozeTarget = { machine: string; thread: string }

/** How a snooze went, thread by thread: those snoozed (till `until`; none, until needed), and those that failed, why. */
export type SnoozeResult = EachResult<SnoozeTarget> & { until?: number | undefined }
/** Told how a snooze went, instead of the window saying what failed. */
export type OnSnoozed = (result: SnoozeResult) => void
type Dispatch = (id: string, params: Record<string, unknown>, options: { machine?: string; source: string }) => Promise<unknown>

/** Whether a thread can be snoozed here: its machine snoozes, and it's listed there (not archived, an extension's own, nor a start). */
export const snoozable = (machine: MachineEntry | undefined, thread: Pick<ThreadInfo, 'id' | 'hidden' | 'archived'>) =>
  has(machine, SNOOZE) && !thread.hidden && !thread.archived && !isAway(thread.id)

const HOUR = 60 * 60 * 1000
/** When the day's choices come back: 9:00. */
const MORNING = 9

/** `at`'s day, `days` on, at `hour`:00. */
function dayAt(at: Date, days: number, hour: number): number {
  const d = new Date(at)
  d.setDate(d.getDate() + days)
  d.setHours(hour, 0, 0, 0)
  return d.getTime()
}

/** A snooze choice: until a time (`until`, ms since the epoch), or, without, until it's needed. */
export type SnoozeChoice = { id: 'needed' | 'later' | 'tomorrow' | 'week'; label: string; until?: number }

/**
 * The choices, as of `now`: until needed; later today (three hours on, while that's still today); tomorrow at 9:00;
 * next week (the next Monday after today, at 9:00).
 */
export function snoozeChoices(now = Date.now()): SnoozeChoice[] {
  const today = new Date(now)
  const toMonday = ((8 - today.getDay()) % 7) || 7
  const later = now + 3 * HOUR
  return [
    { id: 'needed', label: 'Until I’m needed' },
    ...new Date(later).getDate() === today.getDate() ? [{ id: 'later' as const, label: 'Later today', until: later }] : [],
    { id: 'tomorrow', label: 'Tomorrow', until: dayAt(today, 1, MORNING) },
    { id: 'week', label: 'Next week', until: dayAt(today, toMonday, MORNING) },
  ]
}

const DAY = 24 * HOUR
const midnight = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }

/** A time to come, briefly: its time today ("15:30"), its weekday and time within the week ("Tue 9:00"), else its date. */
export function whenWords(at: number, now = Date.now()): string {
  const date = new Date(at)
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const days = Math.round((midnight(at) - midnight(now)) / DAY)
  if (days === 0) return time
  if (days > 0 && days < 7) return `${date.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`
  const year = date.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' as const }
  return `${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...year })} ${time}`
}

/** How long a thread is snoozed: "until needed", "until Tue 9:00". */
export const untilWords = (snoozed: NonNullable<ThreadInfo['snoozed']>, now = Date.now()) =>
  snoozed.until === undefined ? 'until needed' : `until ${whenWords(snoozed.until, now)}`

/** Why a thread came back by itself, as its mark's tooltip says; none for one the user brought back. */
export function backWords(unsnoozed: ThreadInfo['unsnoozed'], now = Date.now()): string | undefined {
  if (!unsnoozed || unsnoozed.woke === 'user') return undefined
  return unsnoozed.woke === 'needed' ? 'Back from snooze: needs you' : `Back from snooze at ${whenWords(unsnoozed.at, now)}`
}

/** A `datetime-local` field's value for a time: local, to the minute. */
export function localInput(at: number): string {
  const d = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`
}

const same = (a: SnoozeTarget | undefined, b: SnoozeTarget) => Boolean(a && a.machine === b.machine && a.thread === b.thread)

/**
 * Where the window goes as the thread shown is snoozed with `leaving`: the next thread the sidebar steps to that isn't
 * among them; where it steps to none (it doesn't step through the one shown, or only through those leaving: Superego's
 * threads folded), the next in its folder's threads on its machine (`projects`), else the one before it. None: nothing
 * left to show.
 */
export function nextAfter(c: Pick<WindowContext, 'steps' | 'selection'> & { projects?: readonly Project[] }, leaving: readonly SnoozeTarget[]): SnoozeTarget | undefined {
  const shown = c.selection
  if (!shown) return undefined
  const stays = (at: SnoozeTarget) => !leaving.some((t) => same(at, t))
  if (c.steps.threads.some((s) => same(shown, s))) {
    let at: SnoozeTarget = shown
    for (let i = 0; i < c.steps.threads.length; i++) {
      const next = stepBeside(c.steps, at, 1)
      if (!next || same(shown, next)) break
      if (stays(next)) return { machine: next.machine, thread: next.thread }
      at = next
    }
  }
  const group = c.projects?.find((p) => p.machine.id === shown.machine && p.threads.some((t) => t.id === shown.thread))
  if (!group) return undefined
  const ids = group.threads.map((t) => t.id)
  const index = ids.indexOf(shown.thread)
  const next = [...ids.slice(index + 1), ...ids.slice(0, index).reverse()].find((id) => stays({ machine: shown.machine, thread: id }))
  return next ? { machine: shown.machine, thread: next } : undefined
}

/** Asked for: the choices for these threads (⌘⇧S's picker), or (`time`) the field to pick a time in; who's told how it went. */
type Asking = { threads: SnoozeTarget[]; time?: boolean; onSnoozed?: OnSnoozed | undefined }
const asking = createStore<Asking | null>('snooze.asking', null)

/** Ask when to snooze these threads till: the choices (`time`: straight to picking a time). */
export const askSnooze = (threads: SnoozeTarget[], { time = false, onSnoozed }: { time?: boolean; onSnoozed?: OnSnoozed | undefined } = {}) =>
  asking.set({ threads, ...(time ? { time } : {}), ...(onSnoozed ? { onSnoozed } : {}) })

/** The window's snooze actions and its picker, the core's. */
export function registerSnooze(core: UiApi) {
  core.action(snoozeAction)
  core.action(unsnoozeAction)
  core.action(snoozePickAction)
  core.action(unsnoozeShownAction)
  core.slot('overlay', SnoozeOverlay)
}

/**
 * Snooze threads, each on its machine: until `until` (ms since the epoch), else until it's needed; one on a machine that
 * can't, refused. The thread shown among them, the window goes on to the next (`nextAfter`), once its snooze is in. What
 * fails is said, every one (`ThreadsFailed`, with which went).
 */
export const snoozeAction = defineWindowAction({
  id: 'threads.snooze', title: 'Snooze threads',
  params: obj({ threads: arr(obj({ machine: str(), thread: str() }), { minItems: 1 }), until: opt(int({ minimum: 1 })) }),
  async run({ threads, until }, c) {
    const shown = c.selection
    const leaving = threads.some((t) => same(shown, t))
    const next = leaving ? nextAfter(c, threads) : undefined
    const result = await eachThread('snooze', threads, (t) => {
      const machine = c.machines.find((m) => m.id === t.machine)
      if (!has(machine, SNOOZE)) throw new Error(`${machine?.label ?? t.machine} can’t snooze threads until it’s updated`)
      return c.dispatch('thread.snooze', { thread: t.thread, ...(until !== undefined ? { until } : {}) }, { machine: t.machine, source: 'snooze' })
    })
    if (leaving && !result.failed.some(({ item }) => same(shown, item)) && same(c.selection, shown!)) c.select(next)
    if (result.failed.length) throw new ThreadsFailed('snooze', result, (at) => c.threadOf(at)?.title ?? at.thread)
    return null
  },
})

/** Unsnooze threads, each on its machine. What fails is said, every one (`ThreadsFailed`, with which went). */
export const unsnoozeAction = defineWindowAction({
  id: 'threads.unsnooze', title: 'Unsnooze threads',
  params: obj({ threads: arr(obj({ machine: str(), thread: str() }), { minItems: 1 }) }),
  async run({ threads }, c) {
    const result = await eachThread('unsnooze', threads, (t) => c.dispatch('thread.unsnooze', { thread: t.thread }, { machine: t.machine, source: 'unsnooze' }))
    if (result.failed.length) throw new ThreadsFailed('unsnooze', result, (at) => c.threadOf(at)?.title ?? at.thread)
    return null
  },
})

/** Unsnooze threads (`threads.unsnooze`), what fails said in the window: for a button. */
export const unsnooze = (dispatch: Dispatch, threads: SnoozeTarget[], source: string) =>
  dispatch('threads.unsnooze', { threads }, { source }).then(() => undefined, (error: unknown) => sayFailure('Snooze', 'Couldn’t unsnooze', error))

/** The threads held (sidebar/held.ts), two or more, the last picked first, as the bundle stacks them; else none. */
function heldTargets(): SnoozeTarget[] {
  const { held } = holdStore.get()
  return held.length >= 2 ? [...held].reverse().map(heldAt) : []
}

/** Told how a snooze of the threads held went: the bundle, while it's drawn (`useHeldSnoozed`). */
let heldSnoozed: OnSnoozed | undefined

/** The bundle's: told how a snooze of the threads held from ⌘⇧S went, as its Snooze all is. */
export function useHeldSnoozed(onSnoozed: OnSnoozed) {
  const latest = useRef(onSnoozed)
  latest.current = onSnoozed
  useEffect(() => {
    const told: OnSnoozed = (result) => latest.current(result)
    heldSnoozed = told
    return () => { if (heldSnoozed === told) heldSnoozed = undefined }
  }, [])
}

/**
 * ⌘⇧S: the choices for the threads held, while two or more are (the bundle's, as its Snooze all), else for the thread
 * shown: one the window can snooze.
 */
export const snoozePickAction = defineWindowAction({
  id: 'thread.snoozePick', title: 'Snooze…', keys: 'mod+shift+s',
  when: (c) => {
    const held = heldTargets()
    const can = (at: SnoozeTarget) => {
      const thread = c.threadOf(at)
      return Boolean(thread && !thread.snoozed && snoozable(c.machines.find((m) => m.id === at.machine), thread))
    }
    return held.length ? held.some(can) : Boolean(c.selection && can(c.selection))
  },
  run: (_p, c) => {
    const held = heldTargets()
    if (held.length) return askSnooze(held, { onSnoozed: heldSnoozed })
    if (c.selection) askSnooze([c.selection])
  },
})

/** The palette's Unsnooze: only while the thread shown is snoozed. */
export const unsnoozeShownAction = defineWindowAction({
  id: 'thread.unsnoozeShown', title: 'Unsnooze',
  when: (c) => Boolean(c.selection && c.threadOf(c.selection)?.snoozed),
  run: async (_p, c) => {
    if (c.selection) await unsnooze(c.dispatch, [{ machine: c.selection.machine, thread: c.selection.thread }], 'palette')
  },
})

/**
 * Snooze `threads` till `until` (none: until needed), as the action does. `onSnoozed` is told how it went, thread by
 * thread, and says what failed itself; without it, what fails is said in the window.
 */
function useSnooze(onSnoozed?: OnSnoozed) {
  const dispatch = useRegistry().router.dispatch
  return (threads: SnoozeTarget[], until: number | undefined, source: string) =>
    void dispatch('threads.snooze', { threads, ...(until !== undefined ? { until } : {}) }, { source }).then(
      () => onSnoozed?.({ done: threads, failed: [], until }),
      (error: unknown) => {
        if (!onSnoozed) return sayFailure('Snooze', threads.length === 1 ? 'Couldn’t snooze the thread' : `Couldn’t snooze ${threads.length} threads`, error)
        console.error('Snooze:', error)
        onSnoozed(error instanceof ThreadsFailed ? { ...error.result as EachResult<SnoozeTarget>, until } : { done: [], failed: threads.map((item) => ({ item, error })), until })
      })
}

/**
 * The choices as a menu's items, for these threads: in any menu (a right-click's, a title bar button's, a selection's).
 * Pick a time… opens a field for one, over the window. `onSnoozed`: told how it went (see `useSnooze`).
 */
export function SnoozeMenuItems({ threads, source, onSnoozed }: { threads: SnoozeTarget[]; source: string; onSnoozed?: OnSnoozed }) {
  const snooze = useSnooze(onSnoozed)
  const now = Date.now()
  return (
    <>
      {snoozeChoices(now).map((choice) => (
        <Menu.Item key={choice.id} data-snooze={choice.id} onClick={() => snooze(threads, choice.until, source)}
          hint={choice.until !== undefined ? <span className="snooze-menu__when">{whenWords(choice.until, now)}</span> : undefined}>{choice.label}</Menu.Item>
      ))}
      <Menu.Item data-snooze="pick" onClick={() => askSnooze(threads, { time: true, onSnoozed })}>Pick a time…</Menu.Item>
    </>
  )
}

/** Snooze ▸ the choices: a submenu, for a menu of a thread's (or several threads') actions. */
export function SnoozeMenu({ threads, source }: { threads: SnoozeTarget[]; source: string }) {
  return (
    <Menu.SubmenuRoot>
      <Menu.SubmenuTrigger>Snooze</Menu.SubmenuTrigger>
      <Menu.SubmenuPopup className="snooze-menu">
        <SnoozeMenuItems threads={threads} source={source} />
      </Menu.SubmenuPopup>
    </Menu.SubmenuRoot>
  )
}

/** The title bar's: the choices, for the thread shown. Only where it can be snoozed and isn't. */
export function SnoozeButton({ machine, thread, className = '' }: { machine: MachineEntry; thread: ThreadInfo; className?: string }) {
  const keys = useShortcut('thread.snoozePick', machine.id)
  if (!snoozable(machine, thread) || thread.snoozed) return null
  return (
    <Menu.Root>
      <Menu.Trigger disabled={!isLive(machine, thread)} render={<IconButton variant="ghost" label="Snooze" keys={keys} className={`thread__snooze ${className}`} />}>
        <ClockIcon size={14} aria-hidden />
      </Menu.Trigger>
      <Menu.Popup align="end" className="snooze-menu">
        <SnoozeMenuItems threads={[{ machine: machine.id, thread: thread.id }]} source="header" />
      </Menu.Popup>
    </Menu.Root>
  )
}

/** A snoozed thread shown (snoozed from elsewhere while it was: opening one ends its snooze): how long, and Unsnooze. */
export function SnoozedNote({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const dispatch = useRegistry().router.dispatch
  if (!thread.snoozed) return null
  return (
    <>
      <span className="titlebar__snoozed"><ClockIcon size={12} aria-hidden />Snoozed {untilWords(thread.snoozed)}</span>
      <Button className="thread__unsnooze" onClick={() => void unsnooze(dispatch, [{ machine: machine.id, thread: thread.id }], 'header')}>Unsnooze</Button>
    </>
  )
}

/** On a thread's line: back from a snooze by itself (its time came, or it needs you), until it's looked at. */
export function BackMark({ thread }: { thread: ThreadInfo }) {
  const said = backWords(thread.unsnoozed)
  if (!said) return null
  const Icon = thread.unsnoozed!.woke === 'needed' ? BellIcon : ClockIcon
  return (
    <Tooltip content={said} side="top">
      <span className="snooze-back" role="img" aria-label={said} data-woke={thread.unsnoozed!.woke}><Icon size={11} weight="bold" aria-hidden /></span>
    </Tooltip>
  )
}

/** Over the window, while asked: ⌘⇧S's choices, or the field to pick a time in. */
function SnoozeOverlay() {
  const asked = asking.use()
  if (!asked) return null
  const close = () => asking.set(null)
  return asked.time ? <PickTime threads={asked.threads} onSnoozed={asked.onSnoozed} onClose={close} /> : <SnoozePicker threads={asked.threads} onSnoozed={asked.onSnoozed} onClose={close} />
}

type PickerChoice = SnoozeChoice | { id: 'pick'; label: string; until?: undefined }

/** ⌘⇧S: the choices to type a few letters of, or ⌃1–⌃5. */
function SnoozePicker({ threads, onSnoozed, onClose }: { threads: SnoozeTarget[]; onSnoozed?: OnSnoozed | undefined; onClose(): void }) {
  const snooze = useSnooze(onSnoozed)
  const [now] = useState(Date.now)
  const items: PickerChoice[] = [...snoozeChoices(now), { id: 'pick', label: 'Pick a time…' }]
  return (
    <Picker<PickerChoice> label="Snooze" className="snooze-picker" placeholder={threads.length === 1 ? 'Snooze until…' : `Snooze ${threads.length} threads until…`}
      items={items} digits onClose={onClose}
      filter={(list, query) => list.filter((item) => item.label.toLowerCase().includes(query.trim().toLowerCase()))}
      row={(item) => ({ key: item.id, title: item.label, ...(item.until !== undefined ? { detail: whenWords(item.until, now) } : {}) })}
      onPick={(item) => {
        if (item.id === 'pick') return askSnooze(threads, { time: true, onSnoozed })
        onClose()
        snooze(threads, item.until, 'keys')
      }} />
  )
}

/** Pick a time…: a date and time field, tomorrow at 9:00 to start with, and Snooze. One already past is refused. */
function PickTime({ threads, onSnoozed, onClose }: { threads: SnoozeTarget[]; onSnoozed?: OnSnoozed | undefined; onClose(): void }) {
  const snooze = useSnooze(onSnoozed)
  const [value, setValue] = useState(() => localInput(snoozeChoices().find((c) => c.id === 'tomorrow')!.until!))
  const [problem, setProblem] = useState<string>()
  useEffect(() => setProblem(undefined), [value])
  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    const until = new Date(value).getTime()
    if (!Number.isFinite(until)) return setProblem('Pick a date and time')
    if (until <= Date.now()) return setProblem('That time has passed')
    onClose()
    snooze(threads, until, 'snooze')
  }
  return (
    <Dialog title={threads.length === 1 ? 'Snooze until' : `Snooze ${threads.length} threads until`} size="small" className="snooze-time" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => submit()}>Snooze</Button></>}>
      <form onSubmit={submit}>
        <input type="datetime-local" className="snooze-time__field" aria-label="Snooze until" value={value} min={localInput(Date.now())}
          autoFocus onChange={(event) => setValue(event.target.value)} />
        {problem && <p className="snooze-time__problem" role="alert">{problem}</p>}
      </form>
    </Dialog>
  )
}
