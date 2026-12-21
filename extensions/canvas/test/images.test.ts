// The image providers, their HTTP stood in for: Google's Nano Banana asked as the Gemini API's `generateContent` takes
// it (the prompt, each picture inline, the nearest aspect ratio, no quality), an image a call; its answers read (the
// image part, not its thoughts; why there's none); OpenRouter's Images API, its models listed with what each takes and
// asked within it; 429s retried; where each provider finds its key, and why it can't. And the catalog keeping lists.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { jpeg, png } from '@superegotools/daemon/image-fixtures'
import { createCatalog, LIST_TTL, RETRY_AFTER, type KeptLists } from '../src/catalog.ts'
import {
  aspectRatioOf, checkReplicateModel, GEMINI_API, GOOGLE_MODELS, googleProvider, NO_GOOGLE, NO_OPENROUTER, NO_REPLICATE, OPENAI_MODELS, openaiProvider, OPENROUTER_API, openrouterCaps, openrouterProvider,
  REPLICATE_API, replicateCaps, replicateInputs, replicateProvider, type GenerateRequest,
} from '../src/images.ts'
import { modelRef, qualify, referencesProblem, shapesOf, type ImageCaps } from '../src/shared.ts'

afterEach(() => { vi.unstubAllGlobals() })

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const PNG = Buffer.from(png(30, 20))

/** Where keys are found, stood in for: `google` the key Settings → Models & Providers or GEMINI_API_KEY gives, if any. */
function keys({ google, openai, openrouter, replicate, shell = true }: { google?: string; openai?: string; openrouter?: string; replicate?: string; shell?: boolean } = {}) {
  return {
    secrets: { get: async () => undefined },
    loginEnv: async () => shell ? { env: {} } : { error: "Couldn't read your login shell's environment (/bin/zsh): it didn't answer within 5s" },
    providerKey: async (provider: string) => ({ google, openai, openrouter, 'canvas.replicate': replicate } as Record<string, string | undefined>)[provider],
    providerSignIn: async () => undefined,
  } as never
}

/** Gemini's endpoint stood in for: each request heard (its URL, headers and body); answered by `answer`. */
function gemini(answer: (body: any, i: number) => Response) {
  const heard: { url: string; headers: Record<string, string>; body: any }[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    const body = JSON.parse(String(init.body))
    heard.push({ url: String(input), headers: Object.fromEntries(new Headers(init.headers).entries()), body })
    return answer(body, heard.length - 1)
  })
  return heard
}
const imagePart = (bytes: Uint8Array, mimeType = 'image/png') => ({ inlineData: { mimeType, data: b64(bytes) } })
const answer = (...parts: object[]) => Response.json({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] })
const GEMINI_CAPS = GOOGLE_MODELS[0]!.caps
const request = (over: Partial<GenerateRequest> = {}): GenerateRequest => ({
  prompt: 'A cat', inputs: [], n: 1, size: { width: 1024, height: 1024 }, quality: 'high', model: 'gemini-nano-banana-3', caps: GEMINI_CAPS, auth: { key: 'gm-key' }, ...over,
})
const never = new AbortController().signal

describe('models', () => {
  it('names a model as provider/model; one named as before is given its provider: Gemini ones Google, the rest OpenAI', () => {
    expect(modelRef('openai/gpt-image-2')).toEqual({ provider: 'openai', model: 'gpt-image-2' })
    expect(modelRef('openrouter/black-forest-labs/flux-3-image')).toEqual({ provider: 'openrouter', model: 'black-forest-labs/flux-3-image' })
    expect(modelRef('gpt-image-2')).toBeUndefined()
    expect(modelRef('replicate/black-forest-labs/flux-schnell')).toEqual({ provider: 'replicate', model: 'black-forest-labs/flux-schnell' })
    expect(modelRef('fal/flux')).toBeUndefined()
    expect(qualify('gpt-image-1')).toBe('openai/gpt-image-1')
    expect(qualify('gemini-2.5-flash-image')).toBe('google/gemini-2.5-flash-image')
    expect(qualify('models/gemini-3-pro-image')).toBe('google/gemini-3-pro-image')
    expect(qualify('openrouter/google/gemini-nano-banana-3')).toBe('openrouter/google/gemini-nano-banana-3')
  })

  it('offers the shapes a model has a ratio near, and says when its references are too many or too few', () => {
    const caps = (ratios: string[], references = { min: 0, max: 4 }): ImageCaps => ({ ratios, qualities: [], references })
    expect(shapesOf(caps(['1:1', '3:2', '2:3']))).toEqual([0, 1, 2])
    // A 4:3 does for landscape where there's no 3:2; a 5:4 isn't square (it's nearer landscape), `auto` no shape at all.
    expect(shapesOf(caps(['4:3', '9:16']))).toEqual([1, 2])
    expect(shapesOf(caps(['5:4', 'auto']))).toEqual([1])
    expect(shapesOf(caps(['auto']))).toEqual([])
    expect(shapesOf(caps([]))).toEqual([])
    const model = (references: { min: number; max: number }) => ({ label: 'Flux', caps: caps([], references) })
    expect(referencesProblem(model({ min: 0, max: 4 }), 4)).toBeUndefined()
    expect(referencesProblem(model({ min: 0, max: 1 }), 3)).toBe('Flux takes at most 1 reference image: take 2 out.')
    expect(referencesProblem(model({ min: 0, max: 0 }), 1)).toBe('Flux makes images from words alone: take the references out, or pick another model.')
    expect(referencesProblem(model({ min: 1, max: 8 }), 0)).toBe('Flux edits a picture: select one to make it from.')
  })

  it("takes the nearest of Gemini's aspect ratios for each shape", () => {
    expect(aspectRatioOf({ width: 1024, height: 1024 })).toBe('1:1')
    expect(aspectRatioOf({ width: 1536, height: 1024 })).toBe('3:2')
    expect(aspectRatioOf({ width: 1024, height: 1536 })).toBe('2:3')
    expect(aspectRatioOf({ width: 1920, height: 1080 })).toBe('16:9')
    expect(aspectRatioOf({ width: 4000, height: 1000 })).toBe('21:9')
  })
})

describe("Google's Nano Banana", () => {
  it('asks generateContent for an image: the prompt, the aspect ratio, the key in its header, no quality', async () => {
    const heard = gemini(() => answer({ text: 'Here is your cat.' }, imagePart(png(30, 20))))
    const images = await googleProvider(keys()).generate(request({ size: { width: 1536, height: 1024 } }), never)
    expect(images).toHaveLength(1)
    expect(images[0]!.equals(PNG)).toBe(true)
    expect(heard).toHaveLength(1)
    expect(heard[0]!.url).toBe(`${GEMINI_API}/models/gemini-nano-banana-3:generateContent`)
    expect(heard[0]!.headers).toMatchObject({ 'x-goog-api-key': 'gm-key', 'content-type': 'application/json' })
    expect(heard[0]!.url).not.toContain('gm-key')
    expect(heard[0]!.body).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'A cat' }] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '3:2' } },
    })
    expect(JSON.stringify(heard[0]!.body)).not.toMatch(/quality|high/)
  })

  it('sends the pictures it is made from inline, after the prompt; a portrait as 2:3', async () => {
    const heard = gemini(() => answer(imagePart(png(30, 20))))
    const inputs = [{ data: Buffer.from(png(8, 8)), mimeType: 'image/png' }, { data: Buffer.from(jpeg(8, 8)), mimeType: 'image/jpeg' }]
    await googleProvider(keys()).generate(request({ prompt: 'As a sketch', inputs, size: { width: 1024, height: 1536 }, model: 'models/gemini-3-pro-image' }), never)
    expect(heard[0]!.url).toBe(`${GEMINI_API}/models/gemini-3-pro-image:generateContent`)
    expect(heard[0]!.body.contents[0].parts).toEqual([
      { text: 'As a sketch' },
      { inlineData: { mimeType: 'image/png', data: b64(png(8, 8)) } },
      { inlineData: { mimeType: 'image/jpeg', data: b64(jpeg(8, 8)) } },
    ])
    expect(heard[0]!.body.generationConfig.imageConfig).toEqual({ aspectRatio: '2:3' })
  })

  it("makes n images as n calls; takes each answer's image, not its thoughts, as it came (a JPEG stays one)", async () => {
    const heard = gemini((_body, i) => answer(
      { text: 'Thinking…', thought: true },
      { ...imagePart(png(4, 4)), thought: true },
      imagePart(i ? jpeg(40, 30) : png(30, 20), i ? 'image/jpeg' : 'image/png'),
    ))
    const images = await googleProvider(keys()).generate(request({ n: 2 }), never)
    expect(heard).toHaveLength(2)
    expect(images.map((i) => i.equals(PNG))).toEqual([true, false])
    expect(images[1]!.equals(Buffer.from(jpeg(40, 30)))).toBe(true)
  })

  it("says why there's no image, in Google's words", async () => {
    const said = [
      Response.json({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }, { status: 400 }),
      Response.json({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }),
      Response.json({ candidates: [{ finishReason: 'IMAGE_SAFETY', finishMessage: 'Unable to show the generated image.' }] }),
      answer({ text: "I can't make that." }),
      new Response('<html>Bad gateway</html>', { status: 502 }),
    ]
    gemini(() => said.shift()!)
    const provider = googleProvider(keys(), { delays: [] })
    const make = () => provider.generate(request(), never)
    await expect(make()).rejects.toThrow('API key not valid. Please pass a valid API key.')
    await expect(make()).rejects.toThrow('Google blocked the prompt (PROHIBITED_CONTENT).')
    await expect(make()).rejects.toThrow('Google made no image (IMAGE_SAFETY): Unable to show the generated image.')
    await expect(make()).rejects.toThrow("Google made no image; it said: “I can't make that.”")
    await expect(make()).rejects.toThrow('Google answered 502.')
  })

  it('retries a 429, as long as Retry-After says, then gives up with what it said', async () => {
    const waited: number[] = []
    const limit = () => Response.json({ error: { code: 429, message: 'Resource has been exhausted (e.g. check quota).', status: 'RESOURCE_EXHAUSTED' } }, { status: 429, headers: { 'retry-after': '2' } })
    const said = [limit(), answer(imagePart(png(30, 20))), limit(), limit(), limit()]
    const heard = gemini(() => said.shift()!)
    const provider = googleProvider(keys(), { delays: [10, 20], wait: async (ms) => { waited.push(ms) } })
    expect((await provider.generate(request(), never))[0]!.equals(PNG)).toBe(true)
    expect(heard).toHaveLength(2)
    expect(waited).toEqual([2000])
    await expect(provider.generate(request(), never)).rejects.toThrow('Resource has been exhausted (e.g. check quota).')
    expect(heard).toHaveLength(5)
  })

  it("is asked with Google's key; without one, says where to put it", async () => {
    expect(await googleProvider(keys({ google: 'gm-key' })).auth()).toEqual({ auth: { key: 'gm-key' } })
    expect(await googleProvider(keys()).auth()).toEqual({ why: NO_GOOGLE })
    expect(NO_GOOGLE).toMatch(/Settings → Models & Providers.*GEMINI_API_KEY/)
    expect(await googleProvider(keys({ shell: false })).auth()).toEqual({
      why: "Couldn't read your login shell's environment (/bin/zsh): it didn't answer within 5s, so GEMINI_API_KEY couldn't be looked for there. Add Google's API key in Settings → Models & Providers, or try again.",
    })
    // An OpenAI key is no Gemini key.
    expect(await googleProvider(keys({ openai: 'sk-test' })).auth()).toEqual({ why: NO_GOOGLE })
    expect(googleProvider(keys()).concurrency({ key: 'gm-key' })).toBe(4)
  })
})

describe("OpenAI's", () => {
  it('asks the Images API with the quality and the exact size', async () => {
    const heard: { url: string; body: any }[] = []
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      heard.push({ url: String(input), body: JSON.parse(String(init.body)) })
      return Response.json({ data: [{ b64_json: b64(png(30, 20)) }] })
    })
    const provider = openaiProvider(keys({ openai: 'sk-test' }), 'canvas.openai-key')
    expect(await provider.auth()).toEqual({ auth: { key: 'sk-test' } })
    await provider.generate(request({ model: 'gpt-image-2', caps: OPENAI_MODELS[0]!.caps, auth: { key: 'sk-test' }, size: { width: 1536, height: 1024 } }), never)
    expect(heard).toEqual([{ url: 'https://api.openai.com/v1/images/generations', body: { model: 'gpt-image-2', prompt: 'A cat', n: 1, size: '1536x1024', quality: 'high' } }])
    expect(provider.concurrency({ key: 'sk-test' })).toBe(4)
  })
})

/** A model as OpenRouter's `images/models` lists it. */
const listed = (id: string, params: Record<string, object> = {}) => ({ id, name: id, supported_parameters: params })
const FLUX = listed('black-forest-labs/flux-3-image', {
  aspect_ratio: { type: 'enum', values: ['21:9', '16:9', '3:2', '4:3', '1:1', '3:4', '2:3', '9:16', 'auto'] },
  quality: { type: 'enum', values: ['low', 'high'] },
  n: { type: 'range', min: 1, max: 1 },
  input_references: { type: 'range', min: 0, max: 10 },
})

describe("OpenRouter's", () => {
  /** OpenRouter stood in for: its model list, and its Images API answered by `answer`; each request heard. */
  function openrouter(answer: (body: any, i: number) => Response, models: object[] = [FLUX]) {
    const heard: { url: string; method: string; headers: Record<string, string>; body: any }[] = []
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input)
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      heard.push({ url, method: init.method ?? 'GET', headers: Object.fromEntries(new Headers(init.headers).entries()), body })
      if (url === `${OPENROUTER_API}/images/models`) return Response.json({ data: models })
      if (url === 'https://files.openrouter.ai/signed/cat.png') return new Response(new Uint8Array(png(30, 20)))
      return answer(body, heard.filter((h) => h.method === 'POST').length - 1)
    })
    return heard
  }

  it('lists its image models with what each takes: ratios, the qualities of ours it has, how many references; batch ones left out', async () => {
    const heard = openrouter(() => new Response(), [
      FLUX,
      listed('recraft/recraft-v4', { aspect_ratio: { type: 'enum', values: ['1:1', 'auto'] }, n: { type: 'range', min: 1, max: 6 } }),
      listed('krea/k3-edit', { input_references: { type: 'range', min: 1, max: 8 } }),
      listed('openai/gpt-image-2:batch'),
      { id: 'google/gemini-nano-banana-3', name: 'Google: Nano Banana 3', supported_parameters: { quality: { type: 'enum', values: ['auto', 'low', 'medium', 'high', 'xhigh'] } } },
    ])
    const models = await openrouterProvider(keys()).list!({ key: 'or-key' }, never)
    expect(heard[0]).toMatchObject({ url: `${OPENROUTER_API}/images/models`, method: 'GET', headers: { authorization: 'Bearer or-key' } })
    expect(models).toEqual([
      { model: 'black-forest-labs/flux-3-image', label: 'black-forest-labs/flux-3-image', caps: { ratios: ['21:9', '16:9', '3:2', '4:3', '1:1', '3:4', '2:3', '9:16'], qualities: ['low', 'high'], references: { min: 0, max: 10 } } },
      { model: 'recraft/recraft-v4', label: 'recraft/recraft-v4', caps: { ratios: ['1:1'], qualities: [], references: { min: 0, max: 0 } } },
      { model: 'krea/k3-edit', label: 'krea/k3-edit', caps: { ratios: [], qualities: [], references: { min: 1, max: 8 } } },
      { model: 'google/gemini-nano-banana-3', label: 'Google: Nano Banana 3', caps: { ratios: [], qualities: ['low', 'medium', 'high'], references: { min: 0, max: 0 } } },
    ])
    expect(shapesOf(models[1]!.caps)).toEqual([0])
  })

  it('asks its Images API: the prompt, the nearest of its ratios, a quality it has, each picture as a data URL; reads the image inline or from its URL', async () => {
    const heard = openrouter((_body, i) => Response.json({ data: [i ? { url: 'https://files.openrouter.ai/signed/cat.png', media_type: 'image/png' } : { b64_json: b64(jpeg(40, 30)), media_type: 'image/jpeg' }] }))
    const provider = openrouterProvider(keys({ openrouter: 'or-key' }))
    expect(await provider.auth()).toEqual({ auth: { key: 'or-key' } })
    const caps = openrouterCaps(FLUX)
    const inputs = [{ data: Buffer.from(png(8, 8)), mimeType: 'image/png' }]
    const first = await provider.generate(request({ model: FLUX.id, caps, auth: { key: 'or-key' }, size: { width: 1536, height: 1024 }, quality: 'high', inputs }), never)
    expect(first[0]!.equals(Buffer.from(jpeg(40, 30)))).toBe(true)
    expect(heard[0]).toMatchObject({ url: `${OPENROUTER_API}/images`, method: 'POST', headers: { authorization: 'Bearer or-key', 'content-type': 'application/json' } })
    expect(heard[0]!.body).toEqual({
      model: 'black-forest-labs/flux-3-image', prompt: 'A cat', aspect_ratio: '3:2', quality: 'high',
      input_references: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${b64(png(8, 8))}` } }],
    })
    // Medium it hasn't, so none's sent; a model without ratios is sent none; its image fetched from the URL it gave.
    const second = await provider.generate(request({ model: 'krea/k3-edit', caps: { ratios: [], qualities: ['low', 'high'], references: { min: 1, max: 8 } }, auth: { key: 'or-key' }, quality: 'medium' }), never)
    expect(second[0]!.equals(PNG)).toBe(true)
    expect(heard[1]!.body).toEqual({ model: 'krea/k3-edit', prompt: 'A cat' })
    expect(heard[2]!.url).toBe('https://files.openrouter.ai/signed/cat.png')
  })

  it("says what went wrong in OpenRouter's words; retries a 429; without a key, says where to put it", async () => {
    const said = [
      Response.json({ error: { code: 402, message: 'Insufficient credits.' } }, { status: 402 }),
      Response.json({ error: { message: 'Rate limited.' } }, { status: 429 }),
      Response.json({ data: [{ b64_json: b64(png(30, 20)) }] }),
      Response.json({ data: [] }),
    ]
    openrouter(() => said.shift()!)
    const provider = openrouterProvider(keys(), { delays: [0] })
    const make = () => provider.generate(request({ model: FLUX.id, caps: openrouterCaps(FLUX), auth: { key: 'or-key' } }), never)
    await expect(make()).rejects.toThrow('Insufficient credits.')
    expect((await make())[0]!.equals(PNG)).toBe(true)
    await expect(make()).rejects.toThrow('OpenRouter made no image.')
    expect(await provider.auth()).toEqual({ why: NO_OPENROUTER })
    expect(NO_OPENROUTER).toMatch(/Settings → Models & Providers.*OPENROUTER_API_KEY/)
  })
})

describe('the catalog', () => {
  it("keeps a provider's list, in its store too, asks again once it's old, and keeps the last when asking fails", async () => {
    // The store as `superego.jsonFile` is (the daemon test has the real one): what was saved, a copy each read.
    let saved: KeptLists = {}
    const store = { read: async () => structuredClone(saved), save: async (data: KeptLists | (() => KeptLists)) => { saved = structuredClone(typeof data === 'function' ? data() : data) } }
    let now = 1_000
    let answer: () => Response = () => Response.json({ data: [FLUX] })
    let asked = 0
    vi.stubGlobal('fetch', async () => { asked++; return answer() })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const providers = new Map([['openrouter' as const, openrouterProvider(keys())], ['google' as const, googleProvider(keys())]])
    const catalog = createCatalog({ providers, store, now: () => now })
    const offered = () => catalog.offered(providers.get('openrouter')!, { key: 'or-key' }, never)
    expect((await offered()).models.map((m) => m.model)).toEqual([FLUX.id])
    expect(await offered()).toEqual({ models: [expect.objectContaining({ model: FLUX.id })] })
    expect(asked).toBe(1)
    // Google's are known, not asked.
    expect((await catalog.offered(providers.get('google')!, { key: 'gm-key' }, never)).models).toBe(GOOGLE_MODELS)
    expect(asked).toBe(1)
    expect(catalog.info(`openrouter/${FLUX.id}`)).toEqual({ id: `openrouter/${FLUX.id}`, label: FLUX.id, caps: openrouterCaps(FLUX) })
    expect(catalog.info('openrouter/someone/new')).toEqual({ id: 'openrouter/someone/new', label: 'someone/new', caps: providers.get('openrouter')!.caps('someone/new') })
    expect(catalog.info('google/gemini-2.5-flash-image')!.caps.references.max).toBe(3)
    expect(catalog.info('google/gemini-nano-banana-3')!.caps.ratios).toEqual(expect.arrayContaining(['21:9', '1:4', '8:1']))
    expect(catalog.info('google/gemini-3-pro-image')!.caps.ratios).not.toContain('1:4')

    // Kept: a daemon started again has it before asking.
    expect(saved.openrouter!.models).toHaveLength(1)
    const again = createCatalog({ providers, store, now: () => now })
    await again.loaded
    expect(again.info(`openrouter/${FLUX.id}`)!.caps.qualities).toEqual(['low', 'high'])

    // Old, it's asked again; failing, the last list stays, and why's said.
    now += LIST_TTL + 1
    answer = () => Response.json({ error: { message: 'Down for maintenance.' } }, { status: 503 })
    expect(await offered()).toEqual({ models: [expect.objectContaining({ model: FLUX.id })], error: "Couldn't list its models: Down for maintenance." })
    expect(asked).toBe(2)
    // Not asked again at once; a minute on, it is, and its new list kept.
    expect((await offered()).error).toBe("Couldn't list its models: Down for maintenance.")
    expect(asked).toBe(2)
    now += RETRY_AFTER
    answer = () => Response.json({ data: [FLUX, listed('recraft/recraft-v4')] })
    expect((await offered())).toEqual({ models: [expect.objectContaining({ model: FLUX.id }), expect.objectContaining({ model: 'recraft/recraft-v4' })] })
    expect(asked).toBe(3)
  })
})

describe("Replicate's", () => {
  type Heard = { url: string; method: string; headers: Record<string, string>; body: any }
  /** Replicate stood in for: `answer` answers its API (each request heard), its files served as PNGs from replicate.delivery. */
  function replicate(answer: (req: Heard, i: number) => Response) {
    const heard: Heard[] = []
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input)
      const req = { url, method: init.method ?? 'GET', headers: Object.fromEntries(new Headers(init.headers).entries()), body: init.body ? JSON.parse(String(init.body)) : undefined }
      heard.push(req)
      if (url.startsWith('https://replicate.delivery/')) return new Response(new Uint8Array(url.endsWith('b.png') ? png(40, 30) : png(30, 20)))
      return answer(req, heard.filter((h) => h.url.startsWith(REPLICATE_API)).length - 1)
    })
    return heard
  }
  const done = (output: unknown) => Response.json({ id: 'p1', status: 'succeeded', output, urls: { get: `${REPLICATE_API}/predictions/p1` } }, { status: 201 })
  const ask = (model: string, over: Partial<GenerateRequest> = {}) => request({ model, caps: replicateCaps(replicateInputs(model)), auth: { key: 'r8-key' }, ...over })
  const NO_WAIT = { every: 0, wait: async () => {} }

  it("runs a model it knows as its inputs say, waiting on the request; downloads the image without the token", async () => {
    const heard = replicate(() => done('https://replicate.delivery/x/a.png'))
    const provider = replicateProvider(keys({ replicate: 'r8-key' }), undefined, NO_WAIT)
    expect(await provider.auth()).toEqual({ auth: { key: 'r8-key' } })
    const inputs = [{ data: Buffer.from(png(8, 8)), mimeType: 'image/png' }]
    const images = await provider.generate(ask('black-forest-labs/flux-1.1-pro', { prompt: 'A poster', size: { width: 1536, height: 1024 }, inputs }), never)
    expect(images[0]!.equals(PNG)).toBe(true)
    expect(heard[0]).toMatchObject({
      url: `${REPLICATE_API}/models/black-forest-labs/flux-1.1-pro/predictions`, method: 'POST',
      headers: { authorization: 'Bearer r8-key', prefer: 'wait', 'content-type': 'application/json' },
      body: { input: { prompt: 'A poster', aspect_ratio: '3:2', image_prompt: `data:image/png;base64,${b64(png(8, 8))}`, output_format: 'png' } },
    })
    expect(heard[1]!.url).toBe('https://replicate.delivery/x/a.png')
    expect(heard[1]!.headers.authorization).toBeUndefined()
    // A list of pictures where the model takes several.
    const nano = replicate(() => done(['https://replicate.delivery/x/a.png']))
    await provider.generate(ask('google/nano-banana', { inputs: [...inputs, ...inputs], size: { width: 1024, height: 1536 } }), never)
    expect(nano[0]!.body.input).toMatchObject({ aspect_ratio: '2:3', image_input: [expect.stringMatching(/^data:image\/png/), expect.stringMatching(/^data:image\/png/)] })
    // GPT Image 2.6: Canvas's quality, and several in one prediction.
    const gpt = replicate(() => done(['https://replicate.delivery/x/a.png', 'https://replicate.delivery/x/a.png']))
    expect(replicateCaps(replicateInputs('openai/gpt-image-2.6-sunburst'))).toMatchObject({ qualities: ['low', 'medium', 'high'], references: { min: 0, max: 16 } })
    await provider.generate(ask('openai/gpt-image-2.6-sunburst', { n: 2, quality: 'medium', inputs, size: { width: 1024, height: 1536 } }), never)
    expect(gpt[0]!.body.input).toEqual({ prompt: 'A cat', aspect_ratio: '2:3', input_images: [expect.stringMatching(/^data:image\/png/)], number_of_images: 2, quality: 'medium', output_format: 'png' })
  })

  it("looks again at a prediction not done within the wait, until it's done; several from one where the model makes several", async () => {
    const answers = [
      Response.json({ id: 'p1', status: 'starting', output: null, urls: { get: `${REPLICATE_API}/predictions/p1` } }, { status: 201 }),
      Response.json({ id: 'p1', status: 'processing', output: null, urls: { get: `${REPLICATE_API}/predictions/p1` } }),
      Response.json({ id: 'p1', status: 'succeeded', output: ['https://replicate.delivery/x/a.png', 'https://replicate.delivery/x/b.png'] }),
    ]
    const heard = replicate(() => answers.shift()!)
    const waited: number[] = []
    const provider = replicateProvider(keys(), undefined, { every: 500, wait: async (ms) => { waited.push(ms) } })
    const images = await provider.generate(ask('stability-ai/sdxl', { n: 2, size: { width: 1536, height: 1024 } }), never)
    expect(images.map((i) => i.length)).toEqual([PNG.length, Buffer.from(png(40, 30)).length])
    expect(heard.map((h) => `${h.method} ${h.url}`)).toEqual([
      `POST ${REPLICATE_API}/models/stability-ai/sdxl/predictions`, `GET ${REPLICATE_API}/predictions/p1`, `GET ${REPLICATE_API}/predictions/p1`,
      'GET https://replicate.delivery/x/a.png', 'GET https://replicate.delivery/x/b.png',
    ])
    expect(heard[0]!.body.input).toEqual({ prompt: 'A cat', width: 1536, height: 1024, num_outputs: 2 })
    expect(heard[1]!.headers.authorization).toBe('Bearer r8-key')
    expect(waited).toEqual([500, 500])
  })

  it("asks a model it doesn't know with its prompt alone; a community model by its latest version", async () => {
    const heard = replicate((req) => {
      if (req.url.endsWith('/models/someone/pixel-art/predictions')) return Response.json({ detail: 'Not found.' }, { status: 404 })
      if (req.url.endsWith('/models/someone/pixel-art')) return Response.json({ owner: 'someone', name: 'pixel-art', latest_version: { id: 'v123' } })
      return done('https://replicate.delivery/x/a.png')
    })
    expect(replicateCaps(replicateInputs('someone/pixel-art'))).toEqual({ ratios: [], qualities: [], references: { min: 0, max: 0 } })
    await replicateProvider(keys(), undefined, NO_WAIT).generate(ask('someone/pixel-art', { size: { width: 1536, height: 1024 } }), never)
    expect(heard.slice(0, 3).map((h) => [h.method, h.url, h.body])).toEqual([
      ['POST', `${REPLICATE_API}/models/someone/pixel-art/predictions`, { input: { prompt: 'A cat' } }],
      ['GET', `${REPLICATE_API}/models/someone/pixel-art`, undefined],
      ['POST', `${REPLICATE_API}/predictions`, { version: 'v123', input: { prompt: 'A cat' } }],
    ])
  })

  it('says why: a failed or canceled prediction, an API error, a model not there; without a token, where to put it', async () => {
    const answers = [
      Response.json({ id: 'p1', status: 'failed', error: 'NSFW content detected. Try running it again, or try a different prompt.' }, { status: 201 }),
      Response.json({ id: 'p2', status: 'starting', urls: { get: `${REPLICATE_API}/predictions/p2` } }, { status: 201 }),
      Response.json({ id: 'p2', status: 'canceled' }),
      Response.json({ title: 'Insufficient credit', detail: 'You have insufficient credit to run this model.', status: 402 }, { status: 402 }),
      Response.json({ id: 'p3', status: 'succeeded', output: null }, { status: 201 }),
      Response.json({ detail: 'Not found.' }, { status: 404 }),
    ]
    replicate(() => answers.shift()!)
    const provider = replicateProvider(keys(), { delays: [] }, NO_WAIT)
    const make = () => provider.generate(ask('black-forest-labs/flux-schnell'), never)
    await expect(make()).rejects.toThrow("Replicate's prediction failed: NSFW content detected. Try running it again, or try a different prompt.")
    await expect(make()).rejects.toThrow("Replicate's prediction was canceled.")
    await expect(make()).rejects.toThrow('You have insufficient credit to run this model.')
    await expect(make()).rejects.toThrow('Replicate made no image.')
    await expect(checkReplicateModel('someone/gone', 'r8-key', never)).rejects.toThrow('Replicate has no model someone/gone.')
    await expect(checkReplicateModel('not a model', 'r8-key', never)).rejects.toThrow("not a model isn't a Replicate model: name it as owner/name")
    expect(await provider.auth()).toEqual({ why: NO_REPLICATE })
    expect(NO_REPLICATE).toMatch(/Settings → Models & Providers.*REPLICATE_API_TOKEN/)
  })
})
