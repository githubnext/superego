// Per-thread concurrency gate: shared while inputs are being prepared/submitted (`entering`), exclusive from the
// durable idle check through archive or handoff hooks (`reserved`). Never waits behind a hook, since a hook may
// itself try to send to the same thread.
import { RpcError } from '@superegotools/protocol'

export type ReservePurpose = 'archive' | 'handoff'

type GateState =
  | { kind: 'entering'; count: number }
  | { kind: 'reserved'; purpose: ReservePurpose; released: Promise<void>; release: () => void; progressed: boolean }

export const busyError = () =>
  new RpcError('busy', 'This thread is working. Wait for it to finish or stop it first.')

const normalizeId = (thread: string) => String(Number(thread))

export function createThreadGate({
  isArchived,
  isWorking,
  onIdle,
}: {
  isArchived(id: string): Promise<boolean>
  isWorking(id: string): Promise<boolean>
  onIdle(id: string): void
}) {
  const states = new Map<string, GateState>()

  /** Wrap an operation that prepares and submits input to a thread (shared; refused while reserved). */
  function input<A extends unknown[], R>(run: (id: string, ...args: A) => Promise<R>) {
    return async (thread: string, ...args: A) => {
      const id = normalizeId(thread)
      const current = states.get(id)
      if (current?.kind === 'reserved') {
        throw new RpcError('busy', current.purpose === 'archive' ? 'This thread is being archived' : 'This thread is being handed off')
      }
      if (current?.kind === 'entering') current.count++
      else states.set(id, { kind: 'entering', count: 1 })
      try {
        return await run(id, ...args)
      } finally {
        const state = states.get(id)
        if (state?.kind === 'entering') {
          state.count--
          if (state.count === 0) {
            states.delete(id)
            onIdle(id)
          }
        }
      }
    }
  }

  /**
   * Take an exclusive reservation on `thread` for archiving or handoff: refused if any input is entering, another
   * reservation is held, or the durable conversation snapshot shows work in flight.
   */
  async function reserved<R>(
    thread: string,
    run: (id: string, archived: boolean) => Promise<R>,
    {
      refused = busyError(),
      purpose = 'archive',
      onBusyWithProgress,
    }: { refused?: RpcError; purpose?: ReservePurpose; onBusyWithProgress?: () => void } = {},
  ): Promise<R> {
    const id = normalizeId(thread)
    if (states.has(id)) throw refused
    let release!: () => void
    const released = new Promise<void>((resolve) => { release = resolve })
    const entry: Extract<GateState, { kind: 'reserved' }> = { kind: 'reserved', purpose, released, release, progressed: false }
    states.set(id, entry)
    let busyRefused = false
    try {
      if (await isArchived(id)) return await run(id, true)
      if (await isWorking(id)) { busyRefused = true; throw refused }
      return await run(id, false)
    } finally {
      states.delete(id)
      release()
      // A handoff can be refused without another watch update; its release is progress for a deferred archive.
      if (purpose === 'handoff') onIdle(id)
      // A watch update arrived during the durable busy check: retry deferred archive once released.
      else if (busyRefused && entry.progressed && onBusyWithProgress) queueMicrotask(onBusyWithProgress)
    }
  }

  /** Record that a watch update arrived while a reservation was held (for deferred-archive retry). */
  function markProgress(id: string) {
    const state = states.get(normalizeId(id))
    if (state?.kind === 'reserved') state.progressed = true
  }

  /** Whether any input is entering or an exclusive reservation is currently held for `id`. */
  const isHeld = (id: string) => states.has(normalizeId(id))

  return {
    input,
    reserved,
    markProgress,
    isHeld,
    archivingThread(id: string): Promise<void> | undefined {
      const state = states.get(normalizeId(id))
      return state?.kind === 'reserved' && state.purpose === 'archive' ? state.released : undefined
    },
    archivingInFolder(cwd: string, cwdOf: (id: string) => string | undefined): boolean {
      for (const [id, state] of states) {
        if (state.kind === 'reserved' && state.purpose === 'archive' && cwdOf(id) === cwd) return true
      }
      return false
    },
  }
}
