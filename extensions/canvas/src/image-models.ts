// canvas, daemon half: the image models. Which are set up (Settings → Models & Providers → Image models, its settings
// kept here and drawn by the UI half), what each takes (catalog.ts), whether its provider is signed in, the default, and
// who makes a model's images with what. The pane asks for them (`canvas.images`, `canvas.imageCatalog`,
// `canvas.replicateModel`); a run, for the model it's made with.
import { arr, obj, opt, str } from '@earendil-works/pi-schema'
import type { DaemonApi } from '@superegotools/daemon'
import { RpcError, type Json } from '@superegotools/protocol'
import {
  IMAGE_PROVIDERS, IMAGE_SETTINGS, KEY_SETTING, MODEL_SETTING, MODELS_SETTING, SECTION, modelRef, qualify,
  type ImageCatalog, type ImageModel, type ImageModelEntry, type ImageProviderId, type ImagesState, type Readiness,
} from './shared.ts'
import { RETIRED, checkReplicateModel, current, type ImageAuth, type ImageProvider } from './images.ts'
import { createCatalog, keptListsProblem, type KeptLists, type Offered } from './catalog.ts'

/** Why images can't be made at all, with none set up: what to do. */
export const NONE_SET_UP = 'No image models are set up here: add an OpenAI, Google or OpenRouter key in Settings → Models & Providers, then pick models in Settings → Models & Providers → Image models.'

/** The image models' settings registered, the pane's methods for them, and what a run asks of them. */
export function imageModels(superego: DaemonApi, providers: Map<ImageProviderId, ImageProvider>) {
  // What's wrong with image-models.json, if anything: said with a listing provider's models (Settings shows it).
  let fileTrouble: string | undefined
  const store = superego.jsonFile<KeptLists>('image-models.json', { empty: {}, check: keptListsProblem, trouble: (message) => { fileTrouble = message } })
  const catalog = createCatalog({ providers, store, trouble: () => fileTrouble })
  /** The image models' settings as they're kept: the list (null: the recommended), the default (null: automatic). */
  const imageSettings = () => ({ list: superego.settings.get<string[] | null>(MODELS_SETTING), chosen: superego.settings.get<string | null>(MODEL_SETTING) })

  // Settings → Models & Providers → Image models, drawn by the UI half (its settings are kept here, shown there).
  superego.settings.register({
    id: SECTION, title: 'Image models', order: 12, ui: SECTION,
    description: "The models Canvas makes images with, to pick from on each prompt. Their providers' keys are in Providers.",
    settings: [
      { key: MODELS_SETTING, title: 'Image models', default: null, type: { type: 'models' }, hidden: () => true },
      // One of the models known (each provider's, those set up), or null: the first set up that can be used.
      {
        key: MODEL_SETTING, title: 'Default image model', default: null, hidden: () => true,
        type: () => ({ type: 'choice', nullable: true, options: [...new Set([...superego.settings.get<string[] | null>(MODELS_SETTING) ?? [], ...catalog.all()])].map((value) => ({ value, label: value })) }),
      },
      { key: KEY_SETTING, title: 'OpenAI API key (Canvas)', type: { type: 'secret' }, hidden: () => true },
    ],
    data: imageSettings,
  })
  // The image models' settings, as they change: for the pane to ask again what's set up.
  const published = superego.value<Json>(IMAGE_SETTINGS, imageSettings())
  superego.settings.onChange(() => {
    const now = imageSettings()
    if (JSON.stringify(now) !== JSON.stringify(published.get())) published.set(now)
  })
  // The default as it was kept before models named their provider (`gpt-image-2`): kept as `provider/model` now (its
  // successor, for one shut down), or let go (the first set up, then) for one no provider is known to have.
  const before = superego.settings.get<string | null>(MODEL_SETTING)
  if (before && !modelRef(before)) {
    const moved = current(qualify(before))
    const now = catalog.all().includes(moved) ? moved : null
    if (!now) console.warn(`canvas: the default image model ${before} isn't one Canvas knows: the first set up is the default now.`)
    void superego.dispatch('settings.set', { key: MODEL_SETTING, value: now })
      .catch((error: Error) => console.error(`canvas: keeping the default image model as ${now ?? 'automatic'}: ${error.message}`))
  }
  // Models their providers shut down, in the list and as the default: their successors now.
  const keptList = superego.settings.get<string[] | null>(MODELS_SETTING)
  if (keptList?.some((id) => RETIRED[id])) {
    const now = [...new Set(keptList.map(current))]
    console.warn(`canvas: image models shut down by their providers moved to their successors: ${keptList.filter((id) => RETIRED[id]).map((id) => `${id} → ${current(id)}`).join(', ')}.`)
    void superego.dispatch('settings.set', { key: MODELS_SETTING, value: now })
      .catch((error: Error) => console.error(`canvas: moving the image models to their successors: ${error.message}`))
  }
  if (before && RETIRED[before]) {
    void superego.dispatch('settings.set', { key: MODEL_SETTING, value: current(before) })
      .catch((error: Error) => console.error(`canvas: moving the default image model to ${current(before)}: ${error.message}`))
  }

  /** What each provider's images are made with now, or why they can't be. */
  const found = async () => new Map(await Promise.all([...providers.values()].map(async (p) => [p.id, await p.auth()] as const)))
  type Found = Awaited<ReturnType<typeof found>>
  const readinessOf = (f: Found, id: ImageProviderId): Readiness => {
    const got = f.get(id)
    if (!got) return { ready: false, why: `Canvas on this machine makes no images with ${IMAGE_PROVIDERS[id].name}.` }
    return 'auth' in got ? { ready: true } : { ready: false, why: got.why }
  }

  /**
   * The image models set up, and the default: Settings' list, else (until it's set) those recommended for each signed-in
   * provider, in providers' order (so OpenAI's leads where it's signed in, as it did); the default Settings', where it's
   * in the list, else the first whose provider is signed in.
   */
  async function setUp() {
    await catalog.loaded
    const now = await found()
    const offered = new Map<ImageProviderId, Offered>()
    await Promise.all([...providers.values()].map(async (p) => {
      const got = now.get(p.id)
      if (got && 'auth' in got) offered.set(p.id, await catalog.offered(p, got.auth, superego.signal))
    }))
    const set = superego.settings.get<string[] | null>(MODELS_SETTING)
    const list = set ?? [...providers.values()].flatMap((p) => {
      const has = offered.get(p.id)?.models
      const got = now.get(p.id)
      return has && got && 'auth' in got ? p.recommended(got.auth).filter((m) => has.some((o) => o.model === m)).map((m) => `${p.id}/${m}`) : []
    })
    const chosen = superego.settings.get<string | null>(MODEL_SETTING)
    const ready = (id: string) => { const ref = modelRef(id); return Boolean(ref && readinessOf(now, ref.provider).ready) }
    const dflt = chosen && list.includes(qualify(chosen)) ? qualify(chosen) : list.find(ready) ?? list[0]
    return { found: now, offered, list, recommended: !set, chosen: chosen ? qualify(chosen) : null, default: dflt }
  }

  /** A model as last known (its name, what it takes), or as its provider guesses for one it never listed. */
  const infoOf = (id: string): ImageModel => catalog.info(id) ?? { id, label: id, caps: { ratios: [], qualities: [], references: { min: 0, max: 0 } } }

  const setUpWords = (list: string[]) => list.map((id) => `${id} (${infoOf(id).label})`).join(', ')

  /**
   * The model set up that `given` names: as `provider/model`, else by its id at its provider (`gpt-image-2`, as models
   * were named before) where that's one of them. `keep`: one that may stay, set up or not (a prompt's own). Not one:
   * refused, naming those that are.
   */
  async function modelFor(given: string, keep?: string): Promise<string> {
    const id = RETIRED[qualify(given.trim())] ?? given.trim()
    if (keep && (id === keep || qualify(id) === keep)) return keep
    const { list } = await setUp()
    if (list.includes(id)) return id
    const named = list.filter((m) => m === qualify(id) || modelRef(m)?.model === id)
    if (named.length === 1) return named[0]!
    if (!list.length) throw new RpcError('invalid_params', `${id}: ${NONE_SET_UP}`)
    throw new RpcError('invalid_params', `${id} isn't an image model set up here. Set up: ${setUpWords(list)}. Others are added in Settings → Models & Providers → Image models.`)
  }

  /** Who makes a model's images, and with what; why they can't be, thrown. */
  async function authFor(model: string): Promise<{ provider: ImageProvider; auth: ImageAuth }> {
    const ref = modelRef(model)
    const provider = ref && providers.get(ref.provider)
    if (!provider) throw new RpcError('failed', `Canvas makes no images with ${model}: name a model as provider/model (openai/…, google/…, openrouter/…).`)
    const got = await provider.auth()
    if ('auth' in got) return { provider, auth: got.auth }
    throw new RpcError('failed', got.why)
  }

  // The image models set up, in order, with what each takes and whether its images can be made here (and why not), then
  // those asked about (`also`: the canvas's prompts' own) that aren't; the default; each provider's readiness.
  superego.method('canvas.images', async ({ also = [] }: { also?: string[] }): Promise<ImagesState> => {
    const now = await setUp()
    const entry = (id: string, listed: boolean): ImageModelEntry[] => {
      const ref = modelRef(id)
      return ref ? [{ ...infoOf(id), provider: ref.provider, listed, ...readinessOf(now.found, ref.provider) }] : []
    }
    const others = [...new Set(also.map(qualify))].filter((id) => !now.list.includes(id))
    return {
      models: [...now.list.flatMap((id) => entry(id, true)), ...others.flatMap((id) => entry(id, false))],
      ...(now.default ? { default: now.default } : {}),
      providers: Object.fromEntries([...providers.keys()].map((id) => [id, readinessOf(now.found, id)])) as ImagesState['providers'],
    }
  }, { params: obj({ also: opt(arr(str(), { maxItems: 200 })) }) })

  // For Settings: a Replicate model to set up by its `owner/name`, checked to be there; asked of it as its prompt alone,
  // unless Canvas knows its inputs. Its id, to add to the list.
  superego.method('canvas.replicateModel', async ({ model }: { model: string }) => {
    const provider = providers.get('replicate')
    const got = provider && await provider.auth()
    if (!got || !('auth' in got) || !('key' in got.auth)) throw new RpcError('failed', got && 'why' in got ? got.why : 'Canvas on this machine makes no images with Replicate.')
    const name = model.trim().replace(/^replicate\//, '').replace(/^https:\/\/replicate\.com\//, '')
    await checkReplicateModel(name, got.auth.key, superego.signal).catch((error: Error) => { throw new RpcError('invalid_params', error.message) })
    return { id: `replicate/${name}` }
  }, { params: obj({ model: str({ minLength: 1 }) }) })

  // For Settings: each provider, with the models it offers where it's signed in (or why it isn't); the list and default.
  superego.method('canvas.imageCatalog', async (): Promise<ImageCatalog> => {
    const now = await setUp()
    return {
      providers: [...providers.values()].map((p) => {
        const offered = now.offered.get(p.id)
        return {
          id: p.id, name: IMAGE_PROVIDERS[p.id].name, ...readinessOf(now.found, p.id),
          models: (offered?.models ?? []).map((m) => ({ id: `${p.id}/${m.model}`, label: m.label, caps: m.caps })),
          ...(offered?.error ? { error: offered.error } : {}),
        }
      }),
      list: now.list, recommended: now.recommended, chosen: now.chosen, ...(now.default ? { default: now.default } : {}),
    }
  })

  return { catalog, setUp, infoOf, modelFor, authFor }
}
