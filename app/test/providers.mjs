// Screenshots of providers and models (run by test/look.sh <dir> providers): Settings → Models & Providers with some signed in,
// one added, an installed extension's own (Replicate, its key's field open), the rest searched, OpenAI's two (Codex's
// sign-in beside OpenAI's own), Canvas's image models and adding one; that extension asking
// for the OpenAI key at the sidebar's foot, the ask on its row in Settings → Extensions & MCP, then allowed there and on
// OpenAI's row; Settings → Models & Providers → Favourite models; ⌘N's model menu, its favourites first, one starred and one signed out.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp } from './harness.mjs'

// A Replicate-style extension, installed: its own provider, and OpenAI's key it asks for.
const replicate = join(process.env.SUPEREGO_HOME, 'user-extensions', 'replicate')
mkdirSync(replicate, { recursive: true })
writeFileSync(join(replicate, 'daemon.ts'), `import { defineAction, defineDaemonExtension, obj } from 'superego'
export default defineDaemonExtension({
  name: 'replicate', title: 'Replicate images', description: 'Images and video from models on Replicate.', api: '^5.75',
  providers: [{ id: 'replicate', name: 'Replicate', url: 'https://replicate.com/account/api-tokens', env: 'REPLICATE_API_TOKEN' }],
  providerKeys: ['openai'],
  setup(superego) {
    superego.action(defineAction({ id: 'replicate.prompt', title: 'Read the OpenAI key', params: obj({}), async run() {
      return superego.providerKey('openai').then(() => 'read', (error) => error.message)
    } }))
  },
})
`)

await openApp({ name: 'providers', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 760)
  await until(`!!document.querySelector('.app__empty')`, 'the window')
  const signIn = (provider, key) => run(`new Promise((done, fail) => {
    window.superego.call('local', 'auth.signIn', { provider: '${provider}', type: 'api_key', key: '${key}' }).then(() => setTimeout(done, 300), fail)
  })`)
  await signIn('openai', 'sk-look')
  await signIn('groq', 'gsk-look')
  await signIn('mistral', 'mistral-look')
  await signIn('google', 'gm-look')
  await signIn('canvas.replicate', 'r8-look')
  await run(`window.superego.call('local', 'providers.save', { name: 'Ollama', baseUrl: 'http://localhost:11434/v1', models: ['llama3.1:8b', 'qwen3:32b', 'gpt-oss:20b'] })`)
  await run(`window.superego.call('local', 'settings.set', { key: 'agent.favourites', value: ['openai/gpt-6.1-sol', 'ollama/qwen3:32b', 'mistral/mistral-large-latest', 'anthropic/claude-opus-5-5'] })`)

  await t.click('.app__settings')
  await until(`[...document.querySelectorAll('.settings__nav button')].some((b) => b.textContent.trim() === 'Models & Providers')`, 'Settings')
  await run(`[...document.querySelectorAll('.settings__nav button')].find((b) => b.textContent.trim() === 'Models & Providers').click()`)
  await until(`!!document.querySelector('.providers__find')`, 'Providers')
  const providers = `document.querySelector('.providers').closest('section, .settings-section')?.scrollIntoView() ?? document.querySelector('.providers').scrollIntoView()`
  await t.both('favourites', `document.querySelector('.favourites').scrollIntoView({ block: 'center' })`)
  // Canvas's image models, beside them: OpenAI's, Google's and Replicate's recommended (all signed in), the default
  // among them, and Replicate's field for any of its models.
  const images = `document.querySelector('[data-section="canvas"]')`
  await until(`${images}?.querySelectorAll('.favourite').length === 5 && !!${images}.querySelector('.canvas-settings__replicate')`, 'the image models')
  await t.both('image-models', `${images}.scrollIntoView({ block: 'center' })`)
  await t.click('[data-section="canvas"] .favourites__add .model-picker__button')
  await until(`document.querySelectorAll('.model-picker__item').length > 5`, 'the image models to add')
  await t.both('image-models-add')
  t.key('Escape', [])
  await t.both('providers', providers)
  await run(`(() => { const input = document.querySelector('.providers__find input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, 'goo'); input.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await until(`document.querySelectorAll('.provider.is-compact').length < 5`, 'searched')
  await t.both('providers-search', providers)
  // Codex's sign-in, beside OpenAI's: the ChatGPT plan, for its models and Canvas's images.
  await run(`(() => { const input = document.querySelector('.providers__find input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, 'openai'); input.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await until(`[...document.querySelectorAll('.provider')].some((row) => row.textContent.includes('Sign in with Codex'))`, "Codex's row")
  await t.both('providers-codex', providers)
  await run(`(() => { const input = document.querySelector('.providers__find input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  // The extension's provider, among the first, its key's field open.
  const replicateRow = `[...document.querySelectorAll('.provider')].find((row) => row.textContent.includes('for Replicate images'))`
  await until(`!!${replicateRow}`, "Replicate's row")
  await run(`[...${replicateRow}.querySelectorAll('.superego-button')].find((b) => b.textContent === 'API key…').click()`)
  await until(`!!${replicateRow}.querySelector('input[name="key"]')`, "Replicate's key field")
  await t.both('providers-extension', `${replicateRow}.scrollIntoView({ block: 'center' })`)
  t.key('Escape', [])

  // Its first read of the OpenAI key asks, at the sidebar's foot, and on its row in Settings → Extensions & MCP.
  void run(`window.superego.call('local', 'action.run', { id: 'replicate.prompt', params: {} }); 0`)
  await until(`!!document.querySelector('.key-ask-notice')`, 'the ask')
  const extensionRow = `document.querySelector('[data-extension="replicate"]')`
  await until(`!!${extensionRow}?.querySelector('.key-grant')`, "the ask on Replicate's row")
  await t.both('extension-key-ask', `${extensionRow}.scrollIntoView({ block: 'center' })`)
  await run(`[...${extensionRow}.querySelectorAll('.key-grant .superego-button')].find((b) => b.textContent === 'Allow').click()`)
  await until(`!document.querySelector('.key-ask-notice') && !!${extensionRow}.querySelector('.key-grant.is-granted')`, 'allowed')
  await t.both('extension-key-allowed', `${extensionRow}.scrollIntoView({ block: 'center' })`)
  const openaiRow = `[...document.querySelectorAll('.provider')].find((row) => row.querySelector('.key-grant'))`
  await t.both('providers-readers', `${openaiRow}.scrollIntoView({ block: 'center' })`)
  await t.click('.providers__find .superego-button')
  await until(`!!document.querySelector('.provider-form')`, 'the add form')
  await t.both('providers-add', providers)
  t.key('Escape', [])

  await t.leaveSettings()
  t.key('n')
  await until(`!!document.querySelector('.new-thread .model-picker__button:not(:disabled)')`, 'the new thread dialog')
  await t.click('.new-thread .model-picker__button')
  await until(`document.querySelectorAll('.model-picker__item').length > 10`, 'the model menu')
  await t.both('model-menu')
  await until(`document.activeElement?.getAttribute('aria-label') === 'Search Model'`, 'the search field focused')
  t.key('Down', [])
  await until(`document.querySelector('.model-picker__item[data-highlighted]')?.textContent.includes('GPT-6.1 Sol')`, 'GPT-6.1 Sol highlighted')
  t.key('d', ['mod'])
  // Unstarred, it keeps its place until the list opens again (the favourites as it opened), its star off.
  await until(`Boolean(document.querySelector('.model-picker__item[data-highlighted] .model-picker__star:not(.is-on)'))`, 'one unstarred with ⌘D')
  await t.both('model-menu-unstarred')
  console.log('providers: done')
})
