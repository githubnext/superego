// A thread's ref, as an @ mention of it writes it (the Mentions extension's form): what the title bar's Copy ref and
// the palette's Copy thread ref put on the clipboard, to paste into another thread's composer.
import { mentionMachine, threadRef } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'

/** `@thread:<id>` for a thread on this computer, `@thread:<machine>/<id>` on another (by its name, else its id). */
export const threadMention = (machine: Pick<MachineEntry, 'id' | 'label'>, thread: string) =>
  threadRef(thread, machine.id === 'local' ? undefined : mentionMachine(machine))
