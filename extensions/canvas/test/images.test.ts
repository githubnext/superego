// The image providers, their HTTP stood in for: Google's Nano Banana asked as the Gemini API's `generateContent` takes
// it (the prompt, each picture inline, the nearest aspect ratio, no quality), an image a call; its answers read (the
// image part, not its thoughts; why there's none); 429s retried; where each provider finds its key, and why it can't.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { jpeg, png } from '@superego/daemon/image-fixtures'
import { aspectRatioOf, GEMINI_API, googleProvider, NO_GOOGLE, openaiProvider, type GenerateRequest } from '../src/images.ts'
import { DEFAULT_MODELS, IMAGE_MODELS, providerOf } from '../src/shared.ts'

afterEach(() => { vi.unstubAllGlobals() })

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const PNG = Buffer.from(png(30, 20))

/** Where keys are found, stood in for: `google` the key Settings → Providers or GEMINI_API_KEY gives, if any. */
function keys({ google, openai, shell = true }: { google?: string; openai?: string; shell?: boolean } = {}) {
  return {
    secrets: { get: async () => undefined },
    loginEnv: async () => shell ? { env: {} } : { error: "Couldn't read your login shell's environment (/bin/zsh): it didn't answer within 5s" },
    providerKey: async (provider: string) => provider === 'google' ? google : provider === 'openai' ? openai : undefined,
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
const request = (over: Partial<GenerateRequest> = {}): GenerateRequest => ({
  prompt: 'A cat', inputs: [], n: 1, size: { width: 1024, height: 1024 }, quality: 'high', model: 'gemini-nano-banana-3', auth: { key: 'gm-key' }, ...over,
})
const never = new AbortController().signal

describe('models', () => {
  it("knows whose each model is; OpenAI's unless it's a Gemini one", () => {
    expect(providerOf('gpt-image-2')).toBe('openai')
    expect(providerOf('gpt-image-1')).toBe('openai')
    expect(providerOf('gemini-2.5-flash-image')).toBe('google')
    expect(providerOf('models/gemini-3-pro-image')).toBe('google')
    expect(IMAGE_MODELS.filter((m) => m.provider === 'google').map((m) => m.id)).toContain(DEFAULT_MODELS.google)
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
    expect(NO_GOOGLE).toMatch(/Settings → Providers.*GEMINI_API_KEY/)
    expect(await googleProvider(keys({ shell: false })).auth()).toEqual({
      why: "Couldn't read your login shell's environment (/bin/zsh): it didn't answer within 5s, so GEMINI_API_KEY couldn't be looked for there. Add Google's API key in Settings → Providers, or try again.",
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
    await provider.generate(request({ model: 'gpt-image-2', auth: { key: 'sk-test' }, size: { width: 1536, height: 1024 } }), never)
    expect(heard).toEqual([{ url: 'https://api.openai.com/v1/images/generations', body: { model: 'gpt-image-2', prompt: 'A cat', n: 1, size: '1536x1024', quality: 'high' } }])
    expect(provider.concurrency({ key: 'sk-test' })).toBe(4)
  })
})
