// What a process on a machine an extension owns asks of the computer whose it is (the protocol's `MachineQuestion`), both
// ends of it. There: `askHome`, its daemon passing a question on to the daemon that has the link to it, which offers
// `home` in its hello. Here: `createAsked`, answering one that came over the link to a machine by asking the machine's
// owner (`MachineOwner.asked`). Which machine asks is told by the link, so nothing a machine says makes it another; and
// nothing here lets a question be asked on a machine's behalf: `relay.call` never passes `home.ask` on (relay.ts).
//
// A question's name may be logged. What goes with it, its answer and a refusal's words never are.
import { QUESTION_LIMITS, QUESTION_NAME, RpcError, type Json, type MachineQuestion, type RpcPeer } from '@superegotools/protocol'
import type { Clients } from '../clients.ts'
import type { MachineOwner, OwnerCall } from './extension.ts'

/** What the daemon at home offers in its hello, on its link to a machine it has. */
export const HOME = 'home'

/** In ms. `silent`: a link's other end that has said nothing for this long (it pings every 5 s) isn't there, though its connection may be yet. */
export const ASKING = { answer: 15_000, home: 20_000, silent: 12_000 }
/** What one machine may ask: `burst` at once, then one every `every` ms; and how many may wait for an answer together. */
export const FLOOD = { burst: 30, every: 1_000, together: 8 }

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? '')
/** A question as it may be passed on or answered, or a throw saying why not (never with what goes with it). */
function checked({ name, params }: MachineQuestion): MachineQuestion {
  if (typeof name !== 'string' || name.length > QUESTION_LIMITS.name || !QUESTION_NAME.test(name)) throw new RpcError('invalid_params', "A question's name is <extension>.<what>")
  if (bytes(params ?? null) > QUESTION_LIMITS.params) throw new RpcError('too_large', `What goes with a question is at most ${QUESTION_LIMITS.params / 1024} KB`)
  return { name, ...(params !== undefined ? { params } : {}) }
}

const TRY_LATER = { hint: 'Try again once it’s back.' }

/** On the machine: pass `question` on to the computer whose machine this is. `kind`: what a daemon's link calls itself in its hello. */
export async function askHome(clients: Pick<Clients, 'offering'>, kind: string, question: MachineQuestion, times = ASKING): Promise<Json> {
  const asked = checked(question)
  const homes = clients.offering(HOME).filter(({ info }) => info.kind === kind && !info.from)
  const home = homes.find(({ heard }) => Date.now() - heard < times.silent)
  if (!home) {
    throw homes.length ? new RpcError('no_home', "The computer this machine belongs to doesn't answer: it may be asleep or offline.", TRY_LATER)
      : new RpcError('no_home', "The computer this machine belongs to isn't connected: it may be asleep or offline.", TRY_LATER)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      home.call<Json>('home.ask', asked),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new RpcError('no_home', "The computer this machine belongs to didn't answer in time: it may be asleep or offline.", TRY_LATER)), times.home) }),
    ])
  } catch (error) {
    if (error instanceof RpcError && error.kind === 'closed') throw new RpcError('no_home', 'The computer this machine belongs to went before it answered: it may be asleep or offline.', TRY_LATER)
    throw error
  } finally { clearTimeout(timer) }
}

/** At home: answer what the machines this daemon owns ask, each over its own link. */
export function createAsked({ ask, may, times = ASKING, flood = FLOOD }: {
  /** Ask a machine's owner, up to `limit` ms (`Owners.ask`, by the machine): what it throws comes as `owner`. */
  ask(machine: string, question: (owner: MachineOwner, call: OwnerCall) => Promise<Json>, limit: number): Promise<Json>
  /** Throws why this machine isn't answered now: it's going to sleep, being put away. */
  may(machine: string): void
  times?: Pick<typeof ASKING, 'answer'>
  flood?: typeof FLOOD
}) {
  /** By machine: what's left of its burst as of `at`, and how many it waits for. Kept across its links, or a new one would start it over. */
  const asking = new Map<string, { left: number; at: number; waiting: number }>()

  async function answer(machine: string, peer: RpcPeer, given: MachineQuestion): Promise<Json> {
    const now = Date.now()
    let its = asking.get(machine)
    if (!its) asking.set(machine, its = { left: flood.burst, at: now, waiting: 0 })
    its.left = Math.min(flood.burst, its.left + (now - its.at) / flood.every)
    its.at = now
    // One refused for asking too much costs nothing more, so it's let ask again as soon as it slows down.
    if (its.left < 1 || its.waiting >= flood.together) throw new RpcError('busy', 'This machine asks too much at once.', { hint: 'Try again in a moment.' })
    its.left--
    const question = checked(given ?? {})
    may(machine)
    // Its machine went: nobody hears the answer, and its owner is told to stop.
    const left = new AbortController()
    const off = peer.onClose((reason) => left.abort(reason))
    its.waiting++
    try {
      const answered = await ask(machine, async (owner, { signal }) => {
        if (!owner.asked) throw new RpcError('not_offered', 'Nothing here answers that')
        return owner.asked(machine, question, { signal: AbortSignal.any([signal, left.signal]) })
      }, times.answer)
      if (bytes(answered ?? null) > QUESTION_LIMITS.answer) throw new RpcError('too_large', `An answer is at most ${QUESTION_LIMITS.answer / 1024} KB`)
      return answered ?? null
    } catch (error) {
      const kind = error instanceof RpcError ? error.kind : 'error'
      console.warn(`Machine ${machine} asked ${question.name}, and wasn't answered (${kind})`)
      throw kind === 'unowned' ? new RpcError('no_home', "What answers this machine isn't on at the computer it belongs to.", TRY_LATER) : error
    } finally { its.waiting--; off() }
  }

  return {
    serve(machine: string, peer: RpcPeer) { peer.handle('home.ask', (question: MachineQuestion) => answer(machine, peer, question)) },
    /** It's off the list. */
    forget(machine: string) { asking.delete(machine) },
  }
}
