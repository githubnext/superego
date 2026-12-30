// Screenshots of the Superego agent where this machine's Model is another kind of agent's (run by
// `test/look.sh <dir> home-agent`; Antigravity, on its fake ACP server): Home with the agent's saved model gone (Model a
// native one, then Antigravity's), and once it's replaced there; Home, which starts Antigravity threads and offers a model to ask Superego on; that menu;
// Ask Superego once one's picked; and Settings → Models & Providers.
// Light and dark, into $SUPEREGO_SHOWCASE_OUT.
import { openApp } from './harness.mjs'

await openApp({ name: 'home-agent', timeout: 180_000, size: [1200, 760] }, async (t) => {
  const { until, call, run } = t
  // Offered once its menu has been read.
  await until(`window.superego.call('local', 'agent.models', {}).then((c) => Boolean(c.agents?.some((a) => a.kind === 'antigravity-agent' && !a.unavailable)))`, "Antigravity's models", 60_000)
  await until(`Boolean(document.querySelector('.psb-superego'))`, "the sidebar's Superego row")
  await run(`document.querySelector('.psb-superego').click()`)
  await until(`Boolean(document.querySelector('.superego-agent-modes'))`, "Home on the machine's own Model")
  await t.settled()
  await t.both('home-agent-gone-native')
  await call('settings.set', { key: 'agent.model', value: 'antigravity-agent/gemini-4-neon' })
  await until(`Boolean(document.querySelector('.superego-agent-vendor'))`, 'Home on Antigravity')
  await t.settled()
  await t.both('home-agent-gone')
  await t.click('.superego-agent-vendor .model-picker__chip')
  await until(`Boolean(document.querySelector('.model-picker__item'))`, 'the models')
  await run(`document.querySelector('.model-picker__item').click()`)
  await until(`window.superego.call('local', 'agent.models', {}).then((c) => c.superegoAgent === 'replay/replay')`, 'the model saved')
  if (process.env.LOOK_BEFORE) await new Promise((r) => setTimeout(r, 2_000))
  else await until(`Boolean(document.querySelector('.superego-agent-modes'))`, 'Ask Superego, its model replaced')
  await t.settled()
  await t.both('home-agent-replaced')
  await call('settings.set', { key: 'agent.superego', value: null })
  await until(`Boolean(document.querySelector('.superego-agent-vendor'))`, 'Home on Antigravity again')
  await t.settled()
  await t.both('home-agent-vendor')

  const settings = async (name) => {
    await t.click('.psb-settings')
    await until(`[...document.querySelectorAll('.settings__nav button')].some((b) => b.textContent.trim() === 'Models & Providers')`, 'Settings')
    await run(`[...document.querySelectorAll('.settings__nav button')].find((b) => b.textContent.trim() === 'Models & Providers').click()`)
    await until(`document.querySelector('.settings')?.textContent.includes('Quick model')`, 'the Model section')
    await t.both(name)
    await t.leaveSettings()
  }
  if (process.env.LOOK_BEFORE) return settings('home-agent-settings')

  await t.click('.superego-agent-vendor .model-picker__chip')
  await until(`Boolean(document.querySelector('.model-picker__heading'))`, 'the models')
  await t.both('home-agent-menu')
  await call('settings.set', { key: 'agent.superego', value: 'replay/replay' })
  await until(`Boolean(document.querySelector('.superego-agent-modes'))`, 'Ask Superego')
  await t.both('home-agent-ask')
  await settings('home-agent-settings')
})
