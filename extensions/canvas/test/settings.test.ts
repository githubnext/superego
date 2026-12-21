// @vitest-environment happy-dom
// Settings → Models & Providers → Image models, in a window over a real daemon: the recommended models of the providers
// signed in, the default among them; one taken out, the list the user's from then on; another added from the menu of
// what each signed-in provider offers, and made the default; a provider not signed in saying why.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import { canvasExtension } from '../src/daemon.ts'
import { NO_OPENROUTER } from '../src/images.ts'
import { MODEL_SETTING, type ImagesState } from '../src/shared.ts'
import ui from '../src/ui.tsx'

let daemon: TestDaemon | undefined
let window: TestWindow | undefined
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await window?.unmount()
  await daemon?.close()
  window = daemon = undefined
})

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]

it('sets up the image models as the favourite models are: in order, added from what providers offer, one the default', async () => {
  for (const name of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'REPLICATE_API_TOKEN']) vi.stubEnv(name, '')
  daemon = await testDaemon({ extensions: [canvasExtension({ generate: async () => [] })], loginEnv: async () => ({ env: {} }) })
  await writeFile(join(daemon.dataDir, 'auth.json'), JSON.stringify({ openai: { type: 'api_key', key: 'sk-test' }, google: { type: 'api_key', key: 'gm-key' } }))
  window = await mountUi({ window: true, machines: [daemon], extensions: [ui] })

  $('.app__settings')!.click()
  const tab = () => $$('.settings__nav [role="tab"]').find((b) => b.textContent === 'Models & Providers')
  await window.until(() => Boolean(tab()), "Settings, with the machine's pages")
  tab()!.click()
  const section = () => $('[data-section="canvas"]')!
  const rows = () => [...$('[data-section="canvas"]')?.querySelectorAll('.favourite__name') ?? []].map((r) => r.textContent)
  await window.until(() => rows().length === 4, 'the image models')
  // Beside Favourite models, before Providers.
  expect($$('.settings-section').map((s) => s.dataset.section)).toEqual(expect.arrayContaining(['model.favourites', 'canvas', 'providers']))
  expect(section().querySelector('h2')?.textContent ?? '').toContain('Image models')
  expect(rows()).toEqual(['GPT Image 2.6 Sunburst · OpenAI · the default', 'GPT Image 2.6 Flare · OpenAI', 'Nano Banana 3 · Google', 'Nano Banana Pro · Google'])
  expect(section().textContent).toContain('Recommended for the providers you\'re signed in to')
  expect(section().querySelector('.model-picker__button')!.textContent).toBe('Automatic: GPT Image 2.6 Sunburst')
  expect(section().textContent).toContain(`OpenRouter: ${NO_OPENROUTER}`)

  // GPT Image 2.6 Sunburst taken out: the list the user's, Flare the default.
  section().querySelector<HTMLButtonElement>('[aria-label="Remove GPT Image 2.6 Sunburst"]')!.click()
  await window.until(async () => JSON.stringify((await daemon!.call<ImagesState>('canvas.images', {})).models.map((m) => m.id)) === '["openai/gpt-image-2.6-flare","google/gemini-nano-banana-3","google/gemini-3-pro-image"]', 'the list kept')
  await window.until(() => rows()[0] === 'GPT Image 2.6 Flare · OpenAI · the default', 'the default after it')
  expect(section().textContent).not.toContain('Recommended for')

  // Added back from the menu of what's offered, searched: last.
  section().querySelector<HTMLButtonElement>('.favourites__add .model-picker__button')!.click()
  await window.until(() => $$('.model-picker__item').length > 5, 'the models offered')
  expect($$('.model-picker__heading').map((h) => h.textContent)).toEqual(['Image models', 'OpenAI', 'Google'])
  await window.type('.model-picker__popover input', 'gpt image 2.5 flare')
  await window.until(() => $$('.model-picker__item').length === 1, 'found')
  $$('.model-picker__item')[0]!.click()
  await window.until(() => rows().at(-1) === 'GPT Image 2.5 Flare · OpenAI', 'added')

  // Made the default.
  await daemon.call('settings.set', { key: MODEL_SETTING, value: 'openai/gpt-image-2.5-flare' })
  await window.until(() => section().querySelector('.model-picker__button')!.textContent === 'GPT Image 2.5 Flare', 'the default picked')
  expect(rows().at(-1)).toBe('GPT Image 2.5 Flare · OpenAI · the default')
  expect((await daemon.call<ImagesState>('canvas.images', {})).default).toBe('openai/gpt-image-2.5-flare')
})

it('adds any Replicate model by its owner/name, once Replicate is signed in; says when there is none', async () => {
  for (const name of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'REPLICATE_API_TOKEN']) vi.stubEnv(name, '')
  const real = globalThis.fetch
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!url.startsWith('https://api.replicate.com/')) return real(input, init)
    return url.endsWith('/models/someone/pixel-art') ? Response.json({ owner: 'someone', name: 'pixel-art' }) : Response.json({ detail: 'Not found.' }, { status: 404 })
  })
  daemon = await testDaemon({ extensions: [canvasExtension({ generate: async () => [] })], loginEnv: async () => ({ env: {} }) })
  await writeFile(join(daemon.dataDir, 'auth.json'), JSON.stringify({ 'canvas.replicate': { type: 'api_key', key: 'r8-key' } }))
  window = await mountUi({ window: true, machines: [daemon], extensions: [ui] })
  $('.app__settings')!.click()
  const tab = () => $$('.settings__nav [role="tab"]').find((b) => b.textContent === 'Models & Providers')
  await window.until(() => Boolean(tab()), "Settings, with the machine's pages")
  tab()!.click()
  const rows = () => [...$('[data-section="canvas"]')?.querySelectorAll('.favourite__name') ?? []].map((r) => r.textContent)
  await window.until(() => rows().length === 2 && Boolean($('.canvas-settings__replicate input')), 'Replicate\'s models, and its field')
  expect(rows()).toEqual(['FLUX 3.1 · Replicate · the default', 'Nano Banana 3 · Replicate'])
  // Its token's row in Providers, Canvas's own.
  expect($$('.provider').some((p) => p.textContent?.includes('Replicate') && p.textContent.includes('for Canvas'))).toBe(true)

  await window.type('.canvas-settings__replicate input', 'someone/gone')
  $('.canvas-settings__replicate button')!.click()
  await window.until(() => $('.canvas-settings__replicate .setting__error')?.textContent === 'Replicate has no model someone/gone.', 'why not')
  await window.type('.canvas-settings__replicate input', 'someone/pixel-art')
  $('.canvas-settings__replicate button')!.click()
  await window.until(() => rows().at(-1) === 'someone/pixel-art · Replicate', 'added')
  expect((await daemon.call<ImagesState>('canvas.images', {})).models.map((m) => m.id)).toEqual([
    'replicate/black-forest-labs/flux-3.1-image', 'replicate/google/nano-banana-3', 'replicate/someone/pixel-art',
  ])
})
