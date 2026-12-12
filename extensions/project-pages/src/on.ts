// Whether Project pages is on for the window: what draws outside its page (the sidebar's group) asks before it watches
// anything. The page itself is drawn only while it's on (the core asks, `superego.projectPage`).
import { has, type MachineEntry } from '@superegotools/app/ui'
import { about } from './shared.ts'

/** On on a machine the window reaches (not switched off there). */
export const isOn = (machines: readonly MachineEntry[]) => machines.some((m) => m.state === 'connected' && has(m, `ext:${about.name}`))
