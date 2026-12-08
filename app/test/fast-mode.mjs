// Settings → Models & Providers' Model section with Fast mode on (run by `test/look.sh <dir> fast-mode`): with an
// OpenAI model, its Fast mode shown; with an Anthropic one, none. Light and dark, into $SUPEREGO_SHOWCASE_OUT as
// fast-openai- and fast-anthropic-<light|dark>.png.
import { openApp } from './harness.mjs'

await openApp({ name: 'fast-mode', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 760)
  await until(`!!document.querySelector('.app__empty')`, 'the window')
  const signIn = (provider, key) => run(`new Promise((done, fail) => {
    window.superego.call('local', 'auth.signIn', { provider: '${provider}', type: 'api_key', key: '${key}' }).then(() => setTimeout(done, 300), fail)
  })`)
  await signIn('openai', 'sk-look')
  await signIn('anthropic', 'sk-ant-look')
  // A model of each, as the Model setting offers them.
  const options = await run(`window.superego.call('local', 'settings.watch', {}).then(({ value }) =>
    value.sections.find((s) => s.id === 'model').settings.find((s) => s.key === 'agent.model').options.map((o) => o.value))`)
  const of = (provider) => options.find((v) => v.startsWith(`${provider}/`)) ?? t.fail(`no ${provider} model offered`)
  const set = (key, value) => run(`window.superego.call('local', 'settings.set', { key: '${key}', value: ${JSON.stringify(value)} })`)
  await set('agent.fast', true)
  await set('agent.model', of('openai'))

  await t.click('.app__settings')
  await until(`[...document.querySelectorAll('.settings__nav button')].some((b) => b.textContent.trim() === 'Models & Providers')`, 'Settings')
  await run(`[...document.querySelectorAll('.settings__nav button')].find((b) => b.textContent.trim() === 'Models & Providers').click()`)
  const top = `document.querySelector('[data-key="agent.model"]').scrollIntoView({ block: 'start' }); document.querySelector('.settings__content')?.scrollBy(0, -120)`
  await until(`!!document.querySelector('[data-key="agent.fast"]')`, 'Fast mode, with an OpenAI model')
  await t.both('fast-openai', top)

  await set('agent.model', of('anthropic'))
  await until(`!document.querySelector('[data-key="agent.fast"]')`, 'no Fast mode, with an Anthropic model')
  await t.both('fast-anthropic', top)
})
