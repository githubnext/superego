// The pane picker (⌘⇧P): the panes the selected thread can open, as its pane menu lists them, filtered as you type;
// ⏎ opens the one lit beside the thread. A pane pointed at for a moment fetches what it shows (its kind's `preload`), so
// it opens with it.
import { useEffect, useRef, type PointerEvent } from 'react'
import { isStart, type ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import { SquareSplitHorizontalIcon } from '@superegotools/ui'
import { isLive, nounOf } from './machine-state.ts'
import { useRegistry } from './registry.tsx'
import { usePaneMenu, type PaneOffer } from './placement.tsx'
import { paneKind } from './lookups.ts'
import { startCase } from './MachineAuthNotice.tsx'
import { useMachines } from './state.tsx'
import { Picker } from './picker.tsx'
import { score } from './score.ts'

/** How long the pointer rests on a pane's row before what it shows is fetched. */
const DWELL = 100

/** Why a thread has no panes to open: nothing's there to open them. */
const whyNone = (machine: MachineEntry | undefined, thread: ThreadInfo) =>
  isStart(thread.id) ? 'Not started yet'
    : thread.copy?.ended ? thread.copy.ended.title
    : machine && machine.state !== 'connected' ? `${startCase(nounOf(machine))} is offline` : 'No panes to open here'

export function PanePicker({ machine, thread, onClose }: { machine: string; thread: ThreadInfo; onClose(): void }) {
  const registry = useRegistry()
  const where = { machine, thread }
  const entry = useMachines().find((m) => m.id === machine)
  const { kinds } = usePaneMenu(entry, thread)
  const open = ({ kind, title }: PaneOffer) => {
    onClose()
    // A failure shows in the action log, as every dispatch's does.
    registry.router.dispatch('pane.open', { thread: thread.id, kind }, { machine, source: 'pane picker' }).catch((error) => console.error(`Opening ${title}`, error))
  }
  // Each kind once while the picker is open (a fetch already under way or just answered is reused anyway).
  const preloaded = useRef(new Set<string>())
  const dwell = useRef<{ kind: string; timer: ReturnType<typeof setTimeout> }>(undefined)
  useEffect(() => () => clearTimeout(dwell.current?.timer), [])
  const preload = (kind: string) => {
    const pane = paneKind(registry, kind, where)
    if (!pane?.preload || !entry || !isLive(entry, thread) || preloaded.current.has(kind)) return
    preloaded.current.add(kind)
    try { pane.preload({ machine: entry, thread }) } catch (error) { console.error(`Preloading ${kind}`, error) }
  }
  // The rows are the picker's: the row pointed at is found by the kind its title carries.
  const pointed = (event: PointerEvent) => {
    const kind = (event.target as Element).closest?.('li')?.querySelector<HTMLElement>('[data-pane-kind]')?.dataset.paneKind
    if (kind === dwell.current?.kind) return
    clearTimeout(dwell.current?.timer)
    dwell.current = kind === undefined ? undefined : { kind, timer: setTimeout(() => preload(kind), DWELL) }
  }
  return (
    <div style={{ display: 'contents' }} onPointerOver={pointed}>
      <Picker<PaneOffer> label="Open a pane" className="pane-picker" placeholder={`Open a pane for ${thread.title}`} items={kinds} onClose={onClose}
        filter={(all, query) => all.map((item) => ({ item, rank: score(item.title, query) })).filter((m) => m.rank > 0).sort((a, b) => b.rank - a.rank).map((m) => m.item)}
        row={({ kind, title, icon }) => {
          const Icon = icon ?? SquareSplitHorizontalIcon
          return { key: kind, glyph: <Icon size={15} aria-hidden />, title: <span data-pane-kind={kind}>{title}</span> }
        }}
        empty={kinds.length ? 'No pane by that name' : whyNone(entry, thread)}
        onPick={open} />
    </div>
  )
}
