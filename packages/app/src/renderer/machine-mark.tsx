// A machine's mark, small, wherever one is named or something is on it. One that belongs to a thread is its kind's icon
// (a cloud), grey, a moon asleep: never a colour or letters, as there'd be one for every such thread. Any other is two
// letters in its colour, with a moon when it sleeps.
import { isShared, type MachineKind } from '@superegotools/protocol'
import { CloudIcon, MachineName, MoonIcon, NamedIcon, machineStyle, Tooltip } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { useMachines } from './state.tsx'
import { initials } from './sidebar/model.ts'

/** A kind's icon: the cloud at once (it's in the bundle), another by its name as it loads. */
export function KindIcon({ kind, size = 13 }: { kind: MachineKind | undefined; size?: number }) {
  return !kind || kind.icon === 'cloud' ? <CloudIcon size={size} aria-hidden /> : <NamedIcon name={kind.icon} size={size} aria-hidden fallback={<CloudIcon size={size} aria-hidden />} />
}

/** Whose it is, quietly, as its kind says ("Cubicle"), and whether it sleeps: "Cubicle, asleep". */
export const kindWords = (machine: Partial<Pick<MachineEntry, 'kind' | 'state'>>) =>
  `${machine.kind?.detail ?? machine.kind?.noun ?? 'Its own machine'}${machine.state === 'asleep' ? ', asleep' : ''}`

/** The icon of a thread's own machine: its kind's, or a moon asleep, its tooltip whose it is. */
export function OwnMark({ machine, size = 13 }: { machine: Pick<MachineEntry, 'id'> & Partial<Pick<MachineEntry, 'kind' | 'state'>>; size?: number }) {
  const asleep = machine.state === 'asleep'
  const words = kindWords(machine)
  return (
    <Tooltip content={words} side="top">
      <span className="own-mark" role="img" aria-label={words} data-machine={machine.id} data-asleep={asleep || undefined}>
        {asleep ? <MoonIcon size={size} aria-hidden /> : <KindIcon kind={machine.kind} size={size} />}
      </span>
    </Tooltip>
  )
}

/** What a mark needs of a machine: a `MachineEntry` has it all; an older caller may know only its name and colour. */
export type Marked = Pick<MachineEntry, 'id' | 'label'> & Partial<Pick<MachineEntry, 'colour' | 'state' | 'kind' | 'thread'>>

/** A mark in words: the machine's name, or for a thread's own whose it is, and whether it sleeps. */
export const markWords = (machine: Marked) => machine.thread !== undefined ? kindWords(machine) : machine.state === 'asleep' ? `${machine.label}, asleep` : machine.label

/** A machine's mark, after what's on it: none for this computer (what isn't marked is here). */
export function MachineMark({ machine }: { machine: Marked | undefined }) {
  const labels = useMachines().filter(isShared).map((m) => m.label)
  if (!machine || machine.id === 'local') return null
  if (machine.thread !== undefined) return <OwnMark machine={machine} />
  const words = markWords(machine)
  return (
    <Tooltip content={words} side="top">
      <span className="psb-chip" role="img" aria-label={words} data-machine={machine.id} style={machineStyle(machine.colour)}>
        {initials(machine.label, labels)}{machine.state === 'asleep' && <MoonIcon size={9} weight="fill" aria-hidden />}
      </span>
    </Tooltip>
  )
}

/** A machine's dot in a list or menu, in its colour; a moon in its place asleep. */
export function MachineDot({ machine, className = 'machine-dot' }: { machine: Pick<MachineEntry, 'colour' | 'state'>; className?: string }) {
  return machine.state === 'asleep'
    ? <span className="machine-moon" style={machineStyle(machine.colour)}><MoonIcon size={11} role="img" aria-label="Asleep" /></span>
    : <span className={className} style={machineStyle(machine.colour)} aria-hidden />
}

/** Where a thread is, in a line of words: its machine's name in its colour; on one of its own, whose that is ("Cubicle, asleep"). */
export function MachineWhere({ machine }: { machine: MachineEntry }) {
  return isShared(machine) ? <MachineName machine={machine} /> : <span className="own-where"><OwnMark machine={machine} size={12} />{kindWords(machine)}</span>
}
