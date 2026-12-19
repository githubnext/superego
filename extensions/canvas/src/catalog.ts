// The image models each provider offers, as Settings adds them from and the pane picks among: those Canvas knows
// (OpenAI's, Google's), or those a provider lists (OpenRouter's, with what each takes), kept here: in memory and in a
// JSON file of the extension's (`image-models.json`, its `jsonFile`), so a daemon started again has them before it asks,
// and asked again once they're a few hours old. A list that couldn't be had keeps the last one, and says why; so does
// one whose file is in trouble (didn't read, or a save failed).
import type { ImageAuth, ImageProvider, ProviderModel } from './images.ts'
import { modelRef, type ImageModel, type ImageProviderId } from './shared.ts'

/** How long a list is kept before it's asked again; and, when asking failed, before it's tried again. */
export const LIST_TTL = 6 * 60 * 60 * 1000
export const RETRY_AFTER = 60 * 1000

type Kept = { at: number; models: ProviderModel[] }
export type Offered = { models: ProviderModel[]; error?: string }
/** What `image-models.json` holds: each provider's last list, by its id (one Canvas doesn't have now is passed over). */
export type KeptLists = Record<string, Kept>

/** Why what `image-models.json` held isn't lists by provider. */
export const keptListsProblem = (data: unknown) => !data || typeof data !== 'object' || Array.isArray(data) ? 'not an object of lists by provider' : undefined

export type Catalog = ReturnType<typeof createCatalog>

/**
 * The catalog of `providers`, its lists kept in `store`; `trouble()` what's wrong with that now (from the store's own
 * `trouble`), said with a listing provider's models.
 */
export function createCatalog({ providers, store, trouble = () => undefined, now = Date.now }: {
  providers: ReadonlyMap<ImageProviderId, ImageProvider>
  /** Its `jsonFile`: what it holds, and saving it whole. */
  store: { read(): Promise<KeptLists>; save(data: () => KeptLists): Promise<void> }
  trouble?: () => string | undefined
  now?: () => number
}) {
  const kept = new Map<ImageProviderId, Kept>()
  /** The asking going on, by provider: one at a time. */
  const asking = new Map<ImageProviderId, Promise<Offered>>()
  /** Why asking last failed, and when: not asked again for a while. */
  const failed = new Map<ImageProviderId, { at: number; error: string }>()
  // A file that doesn't read is kept aside by the store, and said: the catalog starts with none kept.
  const loaded = store.read().then((read) => {
    for (const [id, list] of Object.entries(read)) if (providers.has(id as ImageProviderId) && Array.isArray(list?.models)) kept.set(id as ImageProviderId, list)
  })
  // A save that fails is said by the store (logged, and `trouble`); refused after teardown, when there's no one to tell.
  const save = () => store.save(() => Object.fromEntries(kept) as KeptLists).catch(() => {})
  /** Why listing failed, else what's wrong with the file. */
  const errorOf = (why?: string) => { const error = why ?? trouble(); return error ? { error } : {} }

  /** The models `provider` offers: those it lists (kept, else asked now), else those known. */
  async function offered(provider: ImageProvider, auth: ImageAuth, signal: AbortSignal): Promise<Offered> {
    if (!provider.list) return { models: provider.known }
    await loaded
    const last = kept.get(provider.id)
    if (last && now() - last.at < LIST_TTL) return { models: last.models, ...errorOf() }
    const fell = failed.get(provider.id)
    if (fell && now() - fell.at < RETRY_AFTER) return { models: last?.models ?? provider.known, error: fell.error }
    const going = asking.get(provider.id)
    if (going) return going
    const ask = (async (): Promise<Offered> => {
      try {
        const models = await provider.list!(auth, signal)
        kept.set(provider.id, { at: now(), models })
        failed.delete(provider.id)
        await save()
        return { models, ...errorOf() }
      } catch (error) {
        const message = (error as Error).message
        console.error(`canvas: listing ${provider.id}'s image models: ${message}`)
        const why = `Couldn't list its models: ${message}`
        failed.set(provider.id, { at: now(), error: why })
        return { models: last?.models ?? provider.known, error: why }
      } finally {
        asking.delete(provider.id)
      }
    })()
    asking.set(provider.id, ask)
    return ask
  }

  /** A model (`provider/model`) as last known: its name and what it takes; one never listed, as its provider guesses. */
  function info(id: string): ImageModel | undefined {
    const ref = modelRef(id)
    const provider = ref && providers.get(ref.provider)
    if (!ref || !provider) return undefined
    const found = (kept.get(ref.provider)?.models ?? provider.known).find((m) => m.model === ref.model)
    return { id, label: found?.label ?? ref.model, caps: found?.caps ?? provider.caps(ref.model) }
  }

  /** Every model known (`provider/model`): those each provider is known to have, and those it last listed. */
  const all = () => [...providers.values()].flatMap((p) => (kept.get(p.id)?.models ?? p.known).map((m) => `${p.id}/${m.model}`))

  return { offered, info, all, loaded }
}
