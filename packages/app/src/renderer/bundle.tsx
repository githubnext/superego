// The bundle: two or more threads held in the sidebar (sidebar/held.ts), in the thread's place, as cards on the cutting
// mat (pane-mat.tsx's), stacked like an index box: the last one picked in front, each behind it smaller and higher so its
// title line shows; past six, out of sight. A card says what the thread is: its status and title, its project, its
// word and when it was last active, then what it asks, did (its recap) or failed on, and its folder, model and profile.
// One picked lands on top; one dropped lifts off. Under the stack, a bar: how many, Focus all (the top one shown, the
// rest as thread panes beside it, as ⌘⏎ in All threads opens one), Snooze all (the threads' own snooze choices,
// snooze.tsx; ⌘⇧S too), Archive all, and Esc. Snoozed or archived, the cards file away and a notice says so, with Undo
// (`threads.unsnooze`, `thread.unarchive`) and, thread by thread, what failed.
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { isShared, statusShape, statusWord, threadPaneParams, type ThreadInfo } from '@superegotools/protocol'
import { ArchiveIcon, ClockIcon, ColumnsIcon, Menu, StatusGlyph, XIcon } from '@superegotools/ui'
import { sharedOf } from './machine-state.ts'
import { MachineWhere } from './machine-mark.tsx'
import type { MachineEntry } from '../shared/bridge.ts'
import { eachThread, errorWords, ThreadsFailed, type EachResult } from './each-thread.ts'
import { createStore } from './local-state.ts'
import { ProjectIcon } from './project-icon.tsx'
import { useRegistry } from './registry.tsx'
import { snoozable, SnoozeMenuItems, useHeldSnoozed, type SnoozeResult } from './snooze.tsx'
import { useAllThreads, useMachines, useSelection } from './state.tsx'
import { ago, homely } from './sidebar/model.ts'
import { heldAt, holdStore, letGo, setHeld, useHeld, type HeldKey } from './sidebar/held.ts'

/** A thread held, as the bundle has it. */
export type Bundled = { key: HeldKey; machine: string; thread: ThreadInfo }
/** What an action did, thread by thread. */
export type BulkResult = EachResult<Bundled>
type Dispatch = (id: string, params: Record<string, unknown>, options: { machine?: string; source: string }) => Promise<unknown>

export const plural = (n: number) => `${n} thread${n === 1 ? '' : 's'}`

/** Archive each thread, on its machine (`thread.archive`). */
export const archiveAll = (dispatch: Dispatch, items: readonly Bundled[]) =>
  eachThread('archive', items, (item) => dispatch('thread.archive', { thread: item.thread.id }, { machine: item.machine, source: 'bundle' }))

/** Unarchive each thread, on its machine (`thread.unarchive`). */
const unarchiveAll = (dispatch: Dispatch, items: readonly Bundled[]) =>
  eachThread('unarchive', items, (item) => dispatch('thread.unarchive', { thread: item.thread.id }, { machine: item.machine, source: 'bundle' }))

/** Unsnooze the threads, at once (`threads.unsnooze`), as the window unsnoozes any. */
async function unsnoozeAll(dispatch: Dispatch, items: readonly Bundled[]): Promise<BulkResult> {
  const of = (t: { machine: string; thread: string }) => items.find((i) => i.machine === t.machine && i.thread.id === t.thread)!
  try {
    await dispatch('threads.unsnooze', { threads: items.map((i) => ({ machine: i.machine, thread: i.thread.id })) }, { source: 'bundle' })
    return { done: [...items], failed: [] }
  } catch (error) {
    if (!(error instanceof ThreadsFailed)) return { done: [], failed: items.map((item) => ({ item, error })) }
    const { done, failed } = (error as ThreadsFailed<{ machine: string; thread: string }>).result
    return { done: done.map(of), failed: failed.map(({ item, error }) => ({ item: of(item), error })) }
  }
}

/**
 * Focus all: the top one (`items[0]`) shown, the rest beside it as thread panes in its row, in order (`pane.open` of
 * kind `thread`, on its machine). One already beside it isn't opened again.
 */
export async function focusAll(dispatch: Dispatch, items: readonly Bundled[], machines: readonly MachineEntry[], select: (at: { machine: string; thread: string }) => void): Promise<BulkResult> {
  const [top, ...rest] = items
  if (!top) return { done: [], failed: [] }
  select({ machine: top.machine, thread: top.thread.id })
  const beside = new Set((top.thread.panes ?? []).filter((p) => p.kind === 'thread').map((p) => JSON.stringify(p.params ?? {})))
  const done: Bundled[] = [top]
  const failed: BulkResult['failed'] = []
  // One at a time, so they open in order.
  for (const item of rest) {
    const params = threadPaneParams(machines, top.machine, item.machine, item.thread.id)
    try {
      if (!params) throw new Error(`${machines.find((m) => m.id === top.machine)?.label ?? top.machine} can’t show threads on ${machines.find((m) => m.id === item.machine)?.label ?? item.machine}`)
      if (!beside.has(JSON.stringify(params))) await dispatch('pane.open', { thread: top.thread.id, kind: 'thread', params }, { machine: top.machine, source: 'bundle' })
      done.push(item)
    } catch (error) {
      console.error(`The bundle: opening ${item.thread.title} beside ${top.thread.title}:`, error)
      failed.push({ item, error })
    }
  }
  return { done, failed }
}

/** What the last action said: done (with Undo, where it can be undone) and what failed, thread by thread. */
type Said = { text?: string; undo?: () => void; failed: { title: string; text: string }[] }
const said = createStore<Said | null>('bundle.said', null)

const failures = (doing: string, failed: BulkResult['failed']) =>
  failed.map(({ item, error }) => ({ title: item.thread.title, text: `Couldn’t ${doing}: ${errorWords(error)}` }))

/**
 * The threads held, as the bundle draws them: each found among its machine's threads. One listed and then gone
 * (archived elsewhere) is let go; one not listed yet (unarchived by Undo) waits.
 */
function useBundled(held: readonly HeldKey[]): Bundled[] {
  const threads = useAllThreads()
  const seen = useRef(new Set<HeldKey>())
  const items = held.flatMap((key) => {
    const { machine, thread } = heldAt(key)
    const found = threads[machine]?.find((t) => t.id === thread)
    return found ? [{ key, machine, thread: found }] : []
  })
  for (const item of items) seen.current.add(item.key)
  const gone = held.filter((key) => seen.current.has(key) && !items.some((i) => i.key === key)).join(' ')
  useEffect(() => { if (gone) setHeld(held.filter((key) => !gone.split(' ').includes(key))) }, [gone])
  return items
}

/** Where each card sits: in front at the bottom, each behind it 30px higher and 4.5% smaller; past six, out of sight. */
const place = (i: number): CSSProperties => ({
  transform: `translate(0, ${46 - i * 30}px) scale(${1 - i * 0.045})`, zIndex: 100 - i, opacity: i > 5 ? 0 : 1,
})

/** The bundle, in the thread's place while two or more are held. */
export function Bundle() {
  const held = useHeld()
  const items = useBundled(held)
  const machines = useMachines()
  const { select } = useSelection()
  const dispatch = useRegistry().router.dispatch as Dispatch
  const { landed } = holdStore.use()
  // Cards dropped, lifting off for a moment.
  const [leaving, setLeaving] = useState<{ item: Bundled; at: number }[]>([])
  const last = useRef<Bundled[]>(items)
  useEffect(() => {
    const now = items.map((i) => i.key)
    const order = [...last.current].reverse()
    const off = order.flatMap((item, at) => now.includes(item.key) ? [] : [{ item, at }])
    last.current = items
    if (!off.length) return
    setLeaving((was) => [...was.filter((l) => !off.some((o) => o.item.key === l.item.key)), ...off])
    const timer = setTimeout(() => setLeaving((was) => was.filter((l) => !off.includes(l))), 320)
    return () => clearTimeout(timer)
  }, [held])
  // The one just picked lands, once.
  useEffect(() => {
    if (!landed) return
    const timer = setTimeout(() => holdStore.set((h) => h.landed === landed ? { ...h, landed: undefined } : h), 520)
    return () => clearTimeout(timer)
  }, [landed])
  const [filing, setFiling] = useState(false)
  const top = [...items].reverse()
  const canSnooze = items.some((i) => snoozable(machines.find((m) => m.id === i.machine), i.thread))

  /** Archived or snoozed: the cards file away while it runs, then the thread shows again, and the notice says how it went. */
  const putAway = async (doing: string, past: string, run: () => Promise<BulkResult>, undo: { run: (items: readonly Bundled[]) => Promise<BulkResult>; doing: string; can?(item: Bundled): boolean }) => {
    setFiling(true)
    const [result] = await Promise.all([run(), new Promise((r) => setTimeout(r, 360))])
    holdStore.set({ held: [] })
    setFiling(false)
    const { done, failed } = result
    const back = undo.can ? done.filter(undo.can) : done
    said.set({
      ...done.length ? {
        text: `${past} ${plural(done.length)}`,
        ...back.length ? { undo: () => {
          said.set(null)
          void undo.run(back).then(({ done: back, failed }) => {
            if (back.length >= 2) setHeld(back.map((i) => i.key))
            if (failed.length) said.set({ failed: failures(undo.doing, failed) })
          })
        } } : {},
      } : {},
      failed: failures(doing, failed),
    })
  }
  // One on a machine of its own goes with it: its archive is a job, and there's no way back from it.
  const archive = () => void putAway('archive', 'Archived', () => archiveAll(dispatch, top), { run: (items) => unarchiveAll(dispatch, items), doing: 'unarchive', can: (item) => { const on = machines.find((m) => m.id === item.machine); return !on || isShared(on) } })
  // Told by the snooze choices how it went, thread by thread.
  const snoozed = ({ done, failed }: SnoozeResult) => {
    const of = (at: { machine: string; thread: string }) => top.find((i) => i.machine === at.machine && i.thread.id === at.thread)!
    void putAway('snooze', 'Snoozed', async () => ({ done: done.map(of), failed: failed.map(({ item, error }) => ({ item: of(item), error })) }),
      { run: (items) => unsnoozeAll(dispatch, items), doing: 'unsnooze' })
  }
  // ⌘⇧S snoozes the threads held, told here as Snooze all is.
  useHeldSnoozed(snoozed)
  const focus = () => {
    holdStore.set({ held: [] })
    void focusAll(dispatch, top, machines, select).then(({ failed }) => { if (failed.length) said.set({ failed: failures('open beside', failed) }) })
  }
  const clear = () => holdStore.set({ held: [] })

  const cards = [...top.map((item, at) => ({ item, at, off: false })), ...leaving.map(({ item, at }) => ({ item, at, off: true }))]
  return (
    <div className="pane-mat bundle" role="region" aria-label={plural(items.length)}>
      <div className="pane-mat__grid" aria-hidden />
      <div className="pane-mat__ruler pane-mat__ruler--top" aria-hidden><i /></div>
      <div className="pane-mat__ruler pane-mat__ruler--left" aria-hidden><i /></div>
      <div className="pane-mat__corner" aria-hidden />
      <div className="bundle__on">
        <div className="bundle__stack">
          {cards.map(({ item, at, off }) => (
            <div key={item.key} className={`bundle__slot ${off ? 'is-leaving' : ''} ${filing && !off ? 'is-filed' : ''} ${!off && item.key === landed ? 'is-landing' : ''}`}
              style={place(at)} data-held={item.key} aria-hidden={at > 5 || off}>
              <BundleCard item={item} machines={machines} />
            </div>
          ))}
        </div>
        <div className="bundle__bar" role="toolbar" aria-label="The threads held">
          <span className="bundle__count">{plural(items.length)}</span>
          <button type="button" className="bundle__act" data-act="focus" onClick={focus}><ColumnsIcon size={14} aria-hidden />Focus all</button>
          {canSnooze && <SnoozeAll threads={top} onSnoozed={snoozed} />}
          <button type="button" className="bundle__act" data-act="archive" onClick={archive}><ArchiveIcon size={14} aria-hidden />Archive all</button>
          <i className="bundle__rule" aria-hidden />
          <button type="button" className="bundle__esc" aria-label="Let go" onClick={clear}><kbd>Esc</kbd><XIcon size={10} weight="bold" aria-hidden /></button>
        </div>
      </div>
    </div>
  )
}

/** Snooze all: the threads' own snooze choices (snooze.tsx), Pick a time… among them, telling the bundle how it went. */
function SnoozeAll({ threads, onSnoozed }: { threads: readonly Bundled[]; onSnoozed(result: SnoozeResult): void }) {
  const targets = threads.map((i) => ({ machine: i.machine, thread: i.thread.id }))
  return (
    <Menu.Root>
      <Menu.Trigger render={<button type="button" className="bundle__act" data-act="snooze" />}><ClockIcon size={14} aria-hidden />Snooze all</Menu.Trigger>
      <Menu.Popup side="top" className="snooze-menu">
        <SnoozeMenuItems threads={targets} source="bundle" onSnoozed={onSnoozed} />
      </Menu.Popup>
    </Menu.Root>
  )
}

/** The shapes whose word is said in colour: those that want a look, and working. */
const TONE: Partial<Record<string, string>> = { working: 'is-working', done: 'is-done', question: 'is-blocked', permission: 'is-blocked', signin: 'is-blocked', error: 'is-error' }

/** A held thread's card: its status and title; its project, word and when; what it asks, did or failed on; its folder, model and profile. */
function BundleCard({ item, machines }: { item: Bundled; machines: readonly MachineEntry[] }) {
  const { thread } = item
  const shape = statusShape(thread.status, thread.quiet)
  const word = statusWord(thread.status, thread.quiet)
  const machine = machines.find((m) => m.id === item.machine)
  const named = item.machine !== 'local' || sharedOf(machines).filter((m) => m.state !== 'disabled').length > 1
  const marked = shape !== 'idle'
  return (
    <div className="bundle__card">
      <div className="bundle__title">
        <span className="bundle__mark">{marked && <StatusGlyph status={thread.status} quiet={thread.quiet} />}</span>
        <span className="bundle__name">{thread.title}</span>
      </div>
      <div className="bundle__where">
        <ProjectIcon machine={item.machine} project={thread.project} size={12} />
        <span>{thread.project.name}</span>
        {named && machine && <><span aria-hidden>·</span><MachineWhere machine={machine} /></>}
        {word && <><span aria-hidden>·</span><span className={TONE[shape] ?? ''}>{word}</span></>}
        {ago(thread.activeAt) && <><span aria-hidden>·</span><span>{ago(thread.activeAt)}</span></>}
      </div>
      <div className="bundle__body">
        {thread.status.msg && <p className="bundle__said">{thread.status.msg}</p>}
        <span className="bundle__fact bundle__folder">{homely(thread.cwd)}</span>
        {(thread.model || thread.profile) && <span className="bundle__fact">{[thread.model, thread.profile?.name].filter(Boolean).join(' · ')}</span>}
      </div>
    </div>
  )
}

/**
 * The window's part: Esc lets go of what's held (showing the top one if the thread shown isn't held), and another
 * thread shown lets go too. Called once, by the shell.
 */
export function useBundleKeys(selection: { machine: string; thread: string } | undefined) {
  const shown = selection && `${selection.machine}/${selection.thread}`
  const { select } = useSelection()
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    if (holdStore.get().held.length) holdStore.set({ held: [] })
  }, [shown])
  useEffect(() => () => holdStore.set({ held: [] }), [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      // A menu's or a dialog's Esc closes it alone.
      if (event.target instanceof Element && event.target.closest('[role="menu"], [role="dialog"], [role="listbox"]')) return
      const hold = holdStore.get()
      if (!hold.held.length) return
      event.preventDefault()
      const to = letGo(hold, shown)
      holdStore.set({ held: [] })
      if (to) select(heldAt(to))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shown])
}

/** "Archived 4 threads · Undo", at the top of the thread's place, for a few seconds; what failed, until it's closed. */
export function BundleNotice() {
  const now = said.use()
  useEffect(() => {
    if (!now || now.failed.length) return
    const timer = setTimeout(() => said.set(null), 6_000)
    return () => clearTimeout(timer)
  }, [now])
  if (!now) return null
  return (
    <div className="bundle-notice" role="status">
      {now.text && <div className="bundle-notice__line">{now.text}{now.undo && <button type="button" onClick={now.undo}>Undo</button>}</div>}
      {now.failed.map((f, i) => (
        <div key={i} className="bundle-notice__failed superego-selectable"><strong>{f.title}</strong> {f.text}</div>
      ))}
      {now.failed.length > 0 && <button type="button" className="bundle-notice__close" aria-label="Close" onClick={() => said.set(null)}><XIcon size={10} weight="bold" aria-hidden /></button>}
    </div>
  )
}
