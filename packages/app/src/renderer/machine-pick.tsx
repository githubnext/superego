// Where a thread is to start: the machines New thread (NewThread.tsx) and a draft (thread-draft.tsx) offer, and the
// draft's quiet chip to pick one beside Attach. A thread starts on a machine the window reaches (`startMachines`); a
// draft in a project moves among the machines with a folder of it (`draftMachines`), each in its folder there, those
// out of reach listed but not to be picked. After the machines, the places there are besides (places.ts): "New cloud VM".
import type { PlaceInfo, Project } from '@superegotools/protocol'
import { CaretDownIcon, MachineName, Menu } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { KindIcon } from './machine-mark.tsx'
import { isReadable, sharedOf } from './machine-state.ts'

/** The machines a thread can start on: those the window reaches, one that sleeps too, in the window's order; not one that belongs to another thread. */
export const startMachines = (machines: readonly MachineEntry[]) => sharedOf(machines).filter(isReadable)

/** A machine a draft can move to: in `cwd` there (a project's folder), unless it has none to go to; `online`, reached now. */
export type MachineChoice = { machine: MachineEntry; online: boolean; cwd?: string }

/**
 * Where a draft on `at`, in `cwd`, can move to. In a project there (`projects`: each machine's, as last heard where it's
 * out of reach): each machine with a folder of that project, in its first folder there (`at`, in `cwd`), reached or
 * not. Else every machine a thread can start on (`startMachines`), with no folder of its own.
 */
export function draftMachines(at: string, cwd: string | undefined, machines: readonly MachineEntry[], projects: Readonly<Record<string, readonly Project[] | undefined>>): MachineChoice[] {
  const project = cwd ? projects[at]?.find((p) => p.paths.includes(cwd)) : undefined
  if (!project) return startMachines(machines).map((machine) => ({ machine, online: true }))
  return sharedOf(machines).flatMap((machine): MachineChoice[] => {
    if (machine.state === 'disabled') return []
    const there = machine.id === at ? cwd : projects[machine.id]?.find((p) => p.id === project.id)?.paths[0]
    return there ? [{ machine, online: isReadable(machine), cwd: there }] : []
  })
}

/** A place in a list of machines: its icon, what it's called and, quietly, whose it is. */
export const PlaceName = ({ place, size = 13 }: { place: Pick<PlaceInfo, 'label' | 'kind'>; size?: number }) => (
  <span className="place-name"><KindIcon kind={place.kind} size={size} />{place.label}{place.kind.detail && <span className="place-name__detail">{place.kind.detail}</span>}</span>
)

/** A place's value among machines' ids, in a control that picks either. */
export const PLACE = 'place:'

/**
 * Where it starts as a composer's quiet control, beside Attach; its menu names each machine in its colour (a moon by one
 * asleep), those out of reach greyed, "offline"; then the places there are besides (`places`), one that can't be picked
 * now saying why. `place`, the one picked. `onOpen`, as it opens: to ask for the places anew.
 */
export function MachineMenu({ choices, value, onChange, places = [], place, onPlace, onOpen, disabled, conversation }: {
  conversation?: boolean; choices: readonly MachineChoice[]; value: MachineEntry; onChange(choice: MachineChoice): void; disabled?: boolean | undefined
  places?: readonly PlaceInfo[]; place?: { id: string; info: PlaceInfo | undefined } | undefined; onPlace?(place: PlaceInfo): void; onOpen?(): void
}) {
  const now = place ? `${PLACE}${place.id}` : value.id
  return (
    <Menu.Root onOpenChange={(open) => { if (open) onOpen?.() }}>
      <Menu.Trigger className="superego-button superego-button--ghost dock__action start-chip" aria-label="Machine" disabled={disabled}>
        {place ? <span className="start-chip__text place-name">{place.info && <><KindIcon kind={place.info.kind} />{place.info.label}</>}</span>
          : conversation ? <MachineName className="start-chip__text" machine={value} /> : <span className="start-chip__text">{value.label}</span>}<CaretDownIcon size={9} aria-hidden />
      </Menu.Trigger>
      <Menu.Popup className={conversation ? 'machine-menu project-machine-menu' : 'machine-menu'}>
        <Menu.Group>
          <Menu.GroupLabel>{conversation ? 'Message on' : 'Start on'}</Menu.GroupLabel>
          <Menu.RadioGroup value={now} onValueChange={(id: string) => {
            if (id === now) return
            const choice = choices.find((c) => c.machine.id === id)
            if (choice) return onChange(choice)
            const there = places.find((p) => `${PLACE}${p.id}` === id)
            if (there) onPlace?.(there)
          }}>
            {choices.map(({ machine, online }) => (
              <Menu.RadioItem key={machine.id} value={machine.id} closeOnClick disabled={!online} hint={online ? undefined : 'offline'}>
                <MachineName machine={machine} />
              </Menu.RadioItem>
            ))}
            {places.length > 0 && <Menu.Separator />}
            {places.map((p) => (
              <Menu.RadioItem key={p.id} value={`${PLACE}${p.id}`} closeOnClick disabled={Boolean(p.unavailable)} hint={p.unavailable}>
                <PlaceName place={p} />
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Group>
      </Menu.Popup>
    </Menu.Root>
  )
}
