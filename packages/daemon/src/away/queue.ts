// Messages held for threads that can't take them yet: one queue a thread, in the store. This half reads them, moves a
// start's to its thread, and gives back those of a machine that's gone.
import type { HeldMessage, ThreadId } from '@superegotools/protocol'
import type { Machines, Store } from './parts.ts'

type Row = { seq: number; machine: string; thread: string; id: string; at: number; params: string; sending: number; failed: string | null }
type Params = { text: string; attachments?: { name: string; mimeType: string; data: string }[] }

const bytesOf = (data: string) => Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)

export function createQueue(store: Store): Pick<Machines, 'moveQueue' | 'held' | 'giveBack'> {
  return {
    held: ({ machine, thread }) => store.all<Row>('SELECT * FROM held WHERE machine = ? AND thread = ? ORDER BY seq', machine, thread).map((row): HeldMessage => {
      const { text, attachments } = JSON.parse(row.params) as Params
      return {
        id: row.id, at: row.at, text,
        ...(attachments?.length ? { attachments: attachments.map(({ name, mimeType, data }) => ({ name, mimeType, bytes: bytesOf(data) })) } : {}),
        ...(row.sending ? { sending: true as const } : {}), ...(row.failed ? { failed: row.failed } : {}),
      }
    }),
    moveQueue(start: ThreadId, to) {
      store.run("UPDATE held SET machine = ?, thread = ? WHERE machine = 'local' AND thread = ?", to.machine, to.thread, start)
    },
    giveBack(from, to, why) {
      store.run("UPDATE held SET machine = 'local', thread = ?, sending = 0, failed = ? WHERE machine = ? AND thread = ?", to, why, from.machine, from.thread)
    },
  }
}
