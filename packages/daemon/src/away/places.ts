// The places extensions offer to start a thread at (`superego.place`): held while each is set up, and asked for what the
// machine menus show.
import { RpcError, type PlaceDescription, type PlaceInfo, type PlaceQuery } from '@superegotools/protocol'
import { modelsWith } from '../env-models.ts'
import type { PlaceSpec } from './extension.ts'

/** How long a menu waits for a place to say whether it's offered. */
const OFFER_TIME = 2_000

/** A place while its extension is set up: `signal` aborts as it's torn down. */
export type Place = { extension: string; spec: PlaceSpec; signal: AbortSignal }

export type Places = ReturnType<typeof createPlaces>

export function createPlaces({ offerTime = OFFER_TIME }: { offerTime?: number } = {}) {
  const places = new Map<string, Place>()
  const listeners = new Set<(place: Place) => void>()
  const why = (error: unknown) => error instanceof Error ? error.message : String(error)

  /** Whether `spec` is offered at `at`, as its line in the menu; undefined: it isn't. */
  async function offered({ spec }: Place, at: PlaceQuery): Promise<PlaceInfo | undefined> {
    const info: PlaceInfo = { id: spec.id, label: spec.label, kind: spec.kind }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const offer = await Promise.race([
        (async () => spec.offer(at))(),
        new Promise<never>((_done, fail) => { timer = setTimeout(() => fail(new Error("It didn't answer in time")), offerTime) }),
      ])
      if (!offer) return undefined
      return offer === true ? info : { ...info, unavailable: offer.unavailable }
    } catch (error) {
      console.error(`Place ${spec.id}: whether it's offered in ${at.cwd}:`, error)
      return { ...info, unavailable: why(error) }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    add(extension: string, spec: PlaceSpec): () => void {
      if (places.has(spec.id)) throw new Error(`Place ${spec.id} is already offered`)
      const gone = new AbortController()
      const place = { extension, spec, signal: gone.signal }
      places.set(spec.id, place)
      for (const listener of listeners) listener(place)
      return () => {
        if (places.get(spec.id) === place) places.delete(spec.id)
        gone.abort()
      }
    },
    get: (id: string) => places.get(id),
    /** Hear of each as it's set up. */
    onAdded(listener: (place: Place) => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    /** The place once it's here: `ms` at most, or until `signal` aborts; undefined, it isn't. */
    async until(id: string, ms: number, signal: AbortSignal): Promise<Place | undefined> {
      const there = places.get(id)
      if (there || signal.aborted) return there
      return new Promise((resolve) => {
        const done = (place?: Place) => { clearTimeout(timer); listeners.delete(added); signal.removeEventListener('abort', gone); resolve(place) }
        const added = (place: Place) => { if (place.spec.id === id) done(place) }
        const gone = () => done()
        const timer = setTimeout(gone, ms)
        listeners.add(added)
        signal.addEventListener('abort', gone)
      })
    },
    /** `place.list`. */
    list: async (at: PlaceQuery): Promise<PlaceInfo[]> =>
      (await Promise.all([...places.values()].map((place) => offered(place, at)))).filter((info): info is PlaceInfo => info !== undefined),
    /** `place.describe`. */
    async describe({ place: id, ...at }: PlaceQuery & { place: string }): Promise<PlaceDescription> {
      const place = places.get(id)
      if (!place) throw new RpcError('not_found', `No place ${id} here`, { hint: 'The extension that offers it may be off.' })
      const { models, ...said } = await place.spec.describe(at)
      if (!models || !('env' in models)) return { ...said, ...(models ? { models } : {}) }
      const catalog = await modelsWith(models.env)
      // Names that sign in to no provider known here say nothing of the models there.
      if (!catalog) return said
      const { about } = models
      return { ...said, models: { catalog, from: 'keys', ...(about ? { about: Object.fromEntries(catalog.models.map((m) => [m.group, about])) } : {}) } }
    },
  }
}
