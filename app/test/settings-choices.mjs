// Settings' choices spelled out (run by `test/look.sh <dir> settings-choices`): Workspace's Panes and Group changes by
// intent as drawn cards, with one picked by a click; Remote & Access's Serve the app as radios; then a phone's width,
// Settings as its list, Workspace again. Light and dark, into $SUPEREGO_SHOWCASE_OUT as choices-workspace-,
// choices-web-, choices-phone-, choices-phone-panes- and choices-phone-web-<light|dark>.png.
import { openApp } from './harness.mjs'

await openApp({ name: 'settings-choices', timeout: 240_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1200, 900)
  await until(`Boolean(document.querySelector('.app__empty'))`, 'the window')
  const show = (key) => `document.querySelector('[data-key="${key}"]')?.scrollIntoView({ block: 'center' })`
  await t.click('.app__settings')
  await until(`Boolean(document.querySelector('.settings__nav'))`, 'Settings')
  await t.click('.settings__nav button', 'Workspace')
  await until(`Boolean(document.querySelector('[data-key="app.panes.layout"] [role="radio"]'))`, 'Workspace')
  // Cards picked by a click, as the user would.
  await run(`[...document.querySelectorAll('[data-key="diff.intents"] [role="radio"]')].find((r) => r.textContent.startsWith('Cards')).click()`)
  await until(`document.querySelector('[data-key="diff.intents"] [aria-checked="true"]')?.textContent.startsWith('Cards')`, 'Cards picked')
  await t.both('choices-workspace', show('diff.intents'))
  await t.both('choices-panes', show('app.panes.layout'))
  await t.click('.settings__nav button', 'Remote & Access')
  await until(`Boolean(document.querySelector('[data-key="web.access"] [role="radio"]'))`, 'Remote & Access')
  await t.both('choices-web', show('web.access'))
  // A phone's width (402 CSS px at 2×, a window can't be that narrow): Settings as its list.
  await t.resize(804, 1400)
  await t.zoom(2)
  await until(`Boolean(document.querySelector('.settings--list'))`, 'Settings as a list')
  if (!await run(`Boolean(document.querySelector('[data-key="web.access"]'))`)) await t.click('.settings__row', 'Remote & Access')
  await until(`Boolean(document.querySelector('[data-key="web.access"] [role="radio"]'))`, 'Remote & Access on a phone')
  await t.both('choices-phone-web', show('web.access'))
  await run(`document.querySelector('.superego-dialog__back')?.click()`)
  await until(`Boolean(document.querySelector('.settings__row'))`, 'Settings’ list')
  await t.click('.settings__row', 'Workspace')
  await until(`Boolean(document.querySelector('[data-key="diff.intents"] [role="radio"]'))`, 'Workspace on a phone')
  await t.both('choices-phone', show('diff.intents'))
  await t.both('choices-phone-panes', show('app.panes.layout'))
  // On no page does anything spill sideways.
  await run(`document.querySelector('.superego-dialog__back')?.click()`)
  await until(`Boolean(document.querySelector('.settings__row'))`, 'Settings’ list')
  const pages = await run(`[...document.querySelectorAll('.settings__row:not(.settings__row--picker)')].map((r) => r.textContent.trim())`)
  for (const page of pages) {
    await t.click('.settings__row', page)
    await until(`document.querySelector('.superego-dialog__back') && document.querySelector('.settings__content')?.childElementCount > 0`, `${page} on a phone`)
    await t.settled()
    const spill = await run(`(() => { const c = document.querySelector('.settings__content'); return c.scrollWidth - c.clientWidth })()`)
    if (spill > 0) t.fail(`on a phone, ${page} spills ${spill}px sideways`)
    await run(`document.querySelector('.superego-dialog__back').click()`)
    await until(`Boolean(document.querySelector('.settings__row'))`, 'Settings’ list')
  }
  console.log(`settings-choices: no spill on a phone in ${pages.join(', ')}`)
})
